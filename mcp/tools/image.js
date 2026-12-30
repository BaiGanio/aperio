// mcp/tools/image.js
// Image tools: read_image, preprocess_image, describe_image.
//
// read_image       — loads raw image for the agent to see.
// preprocess_image — normalizes any image to RGB PNG before VLM analysis.
// describe_image   — sends a (preprocessed) image to the local llama.cpp VLM
//                    and returns its text description.
//
// Requires: npm install sharp

import { z }                                    from "zod";
import { callDeadline } from "../call-context.js";
import { extname }                              from "path";
import { gatedRead, getActivePaths }            from "../../lib/routes/paths.js";
import logger                                   from "../../lib/helpers/logger.js";
import { textOut }                              from "./files/helpers.js";
import { preprocessImage }                     from "../../lib/handlers/attachments/workers/preprocessImage.js";
import { LLAMACPP_MAIN_ALIAS, LLAMACPP_VLM_ALIAS } from "../../lib/helpers/llamacppAliases.js";
import { modelCapabilitiesSync }               from "../../lib/providers/model-capabilities.js";
import { DEFAULT_LOCAL_MODEL as CURATED_LOCAL_MODEL } from "../../lib/providers/index.js";
import { fetchServerModels }                    from "../../lib/helpers/llamacpp/models.js";
import { LLAMACPP_BASE_URL, vlmTimeoutMs }      from "../../lib/helpers/llamacpp/constants.js";
import { chatCompletionText } from "../../lib/helpers/chatCompletion.js";
import { missingCloudVisionSettings, visionRoute } from "../../lib/helpers/visionRoute.js";

// ─── Constants ────────────────────────────────────────────────────────────────

const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp"]);

const MAX_BYTES = 20 * 1024 * 1024; // 20 MB — same limit as before

const LLAMACPP_VLM_MODEL = CURATED_LOCAL_MODEL; // always the curated default — never echoes back a blind LLAMACPP_MODEL
const mainModel = () => process.env.LLAMACPP_MODEL || "";
// A visual-analysis tool must return concise evidence, not consume the VLM's
// entire context when a model/template combination fails to emit EOS. This is
// a safety bound rather than a quality tuning knob: 512 tokens is ample for a
// grounded caption/OCR summary and keeps a runaway request finite.
const VLM_RESPONSE_TOKEN_LIMIT = 512;
const CLOUD_VISION_TOKEN_LIMIT = 4096;

export function resolveDescribeModel(vlmModel, configuredVlmModel = LLAMACPP_VLM_MODEL, configuredMainModel = mainModel(), mainAliasEligible = false) {
  return vlmModel === configuredVlmModel && mainAliasEligible && modelCapabilitiesSync(configuredMainModel).vision
    ? LLAMACPP_MAIN_ALIAS
    : (vlmModel === configuredVlmModel ? LLAMACPP_VLM_ALIAS : vlmModel);
}

/** Model identifier that actually receives the pixels (not its router alias). */
export function resolveDescribeModelId(vlmModel, configuredVlmModel = LLAMACPP_VLM_MODEL, configuredMainModel = mainModel(), mainAliasEligible = false) {
  return vlmModel === configuredVlmModel && mainAliasEligible && modelCapabilitiesSync(configuredMainModel).vision
    ? configuredMainModel
    : vlmModel;
}

/** Refuse obviously corrupt generations rather than presenting them as evidence. */
export function isDegenerateVlmOutput(text) {
  const compact = String(text || "").replace(/\s/g, "");
  if (compact.length < 32) return false;
  return new Set(compact).size <= 2;
}

export function isLlamaCppProvider() {
  return (process.env.AI_PROVIDER || "").toLowerCase() === "llamacpp";
}

async function livePresetVisionState(configuredMainModel = mainModel()) {
  const serverModels = await fetchServerModels();
  return {
    servesVlmAlias: !!serverModels?.includes(LLAMACPP_VLM_ALIAS),
    mainAliasEligible: !!serverModels?.includes(LLAMACPP_MAIN_ALIAS) && modelCapabilitiesSync(configuredMainModel).vision,
  };
}

export async function isVisionEngineAvailable() {
  const { servesVlmAlias, mainAliasEligible } = await livePresetVisionState();
  return servesVlmAlias || mainAliasEligible;
}

export async function describeImageViaLlamaCpp(base64, prompt, model, mainAliasEligible) {
  const vlmModel = model || LLAMACPP_VLM_MODEL;
  const eligible = mainAliasEligible ?? (await livePresetVisionState()).mainAliasEligible;
  const targetModel = resolveDescribeModel(vlmModel, LLAMACPP_VLM_MODEL, mainModel(), eligible);
  const r = await postVisionRequest(`${LLAMACPP_BASE_URL}/v1`, {
    model: targetModel,
    prompt,
    base64,
    maxTokens: VLM_RESPONSE_TOKEN_LIMIT,
    extra: { chat_template_kwargs: { enable_thinking: false } },
  });
  return chatCompletionText(r, "llama.cpp");
}

export async function describeImageViaCloud(base64, prompt, route) {
  const r = await postVisionRequest(route.baseUrl, {
    apiKey: route.apiKey,
    model: route.model,
    prompt,
    base64,
    maxTokens: CLOUD_VISION_TOKEN_LIMIT,
  });
  return chatCompletionText(r, "vision provider");
}

function postVisionRequest(baseUrl, { apiKey = "", model, prompt, base64, maxTokens, extra = {} }) {
  return fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
    body: JSON.stringify({
      model,
      messages: [{
        role: "user",
        content: [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: `data:image/png;base64,${base64}` } },
        ],
      }],
      max_tokens: maxTokens,
      ...extra,
      stream: false,
    }),
    signal: callDeadline(vlmTimeoutMs()),
  });
}

function pickVisionCall(route, base64, prompt, model) {
  if (route.kind === "off") {
    return { error: "❌ describe_image: vision is off on this server (VISION_PROVIDER=off). No model can read images." };
  }
  if (route.kind === "cloud") {
    const missing = missingCloudVisionSettings(route);
    if (missing.length) return { error: `❌ describe_image: VISION_PROVIDER=cloud needs ${missing.join(" and ")}.` };
    return { actualModel: route.model, describe: () => describeImageViaCloud(base64, prompt, route) };
  }
  return { local: true, model: model || LLAMACPP_VLM_MODEL };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

export function detectMime(buffer) {
  const head = buffer.subarray(0, 12).toString("latin1");
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("GIF8")) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "image/webp";
  return null;
}

const tooLargeOut = (approxBytes) =>
  textOut(`❌ Image too large${approxBytes ? ` (~${Math.round(approxBytes / 1024 / 1024)}MB)` : ""}. Max 20MB.`);

function readFailure(file, filePath) {
  if (file.code === "E_NOT_ALLOWED") return textOut(`❌ File not in allowed read path: ${filePath}\nAllowed paths: ${getActivePaths().readPaths.join(", ")}`);
  if (file.code === "E_NOT_FOUND") return textOut(`❌ File not found: ${filePath}`);
  if (file.code === "E_TOO_LARGE") return tooLargeOut();
  return textOut(`❌ ${file.message}`);
}

async function loadFromPath(filePath) {
  const ext = extname(filePath).toLowerCase();
  if (!IMAGE_EXTENSIONS.has(ext)) return { error: textOut(`❌ Unsupported image format: ${ext}. Supported: jpg, png, gif, webp.`) };
  const file = await gatedRead(filePath, { encoding: null, maxBytes: MAX_BYTES });
  return file.ok ? { buffer: file.buffer, source: file.realPath } : { error: readFailure(file, filePath) };
}

function loadFromBase64(rawData) {
  const [, claimedMime, body] = rawData.match(/^data:([^;]+);base64,(.+)$/is) ?? [null, null, rawData];
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(body.slice(0, 64))) return { error: textOut("❌ 'data' does not look like valid base64.") };
  const approxBytes = Math.ceil(body.length * 0.75);
  if (approxBytes > MAX_BYTES) return { error: tooLargeOut(approxBytes) };
  return { buffer: Buffer.from(body, "base64"), claimedMime, source: "base64 data" };
}

async function loadImage({ filePath, rawData }) {
  if (!filePath && !rawData) return { error: textOut("❌ Provide either 'path' or 'data'.") };
  const image = filePath ? await loadFromPath(filePath) : loadFromBase64(rawData);
  if (image.error) return image;
  const mimeType = detectMime(image.buffer);
  return mimeType ? { ...image, mimeType } : { error: textOut("❌ This is not a real JPEG, PNG, GIF or WebP image.") };
}

async function preprocessToPng({ filePath, rawData, size, background }) {
  const image = await loadImage({ filePath, rawData });
  if (image.error) return image;
  const png = await preprocessImage(image.buffer, { size, background });
  return { base64: png.toString("base64"), source: image.source };
}

export async function readImageHandler({ path: filePath, data: rawData, mime_type, prompt }) {
  const image = await loadImage({ filePath, rawData });
  if (image.error) return image.error;
  const mimeType = mime_type ?? image.claimedMime ?? image.mimeType;
  logger.warn(`🖼️ read_image: ${image.source} (${Math.round(image.buffer.length / 1024)}KB, ${mimeType})`);

  const content = [];
  if (prompt) content.push({ type: "text", text: prompt });
  content.push({ type: "image", data: image.buffer.toString("base64"), mimeType });
  return { content };
}

export async function preprocessImageHandler({
  path: filePath,
  data: rawData,
  background = "white",
  size       = 896,
}) {
  try {
    const { base64, source, error } = await preprocessToPng({ filePath, rawData, size, background });
    if (error) return error;
    logger.warn(`🔧 preprocess_image: ${source} → RGB ${size}×${size} PNG`);
    return {
      content: [
        {
          type: "text",
          text: `✅ Preprocessed to RGB PNG ${size}×${size} (background: ${background}). Ready for analysis.`,
        },
        {
          type:     "image",
          data:     base64,
          mimeType: "image/png",
        },
      ],
    };
  } catch (err) {
    logger.error("❌ preprocess_image error:", err);
    return textOut(`❌ preprocess_image failed: ${err.message}`);
  }
}

export async function describeImageHandler({
  path: filePath,
  data: rawData,
  prompt,
  model,
}) {
  let base64;
  try {
    const prepared = await preprocessToPng({ filePath, rawData, size: 896, background: "white" });
    if (prepared.error) return prepared.error;
    base64 = prepared.base64;
    logger.info(`🖼️  describe_image: ${prepared.source} → RGB 896×896 PNG`);
  } catch (err) {
    logger.error("❌ describe_image preprocessing error:", err);
    return textOut(`❌ Image preprocessing failed: ${err.message}`);
  }

  const vlmPrompt = prompt || "Describe this image in detail.";
  let call = pickVisionCall(visionRoute(), base64, vlmPrompt, model);
  if (call.error) return textOut(call.error);
  if (call.local) {
    const localModel = call.model;
    const { servesVlmAlias, mainAliasEligible } = await livePresetVisionState();
    if (!servesVlmAlias && !mainAliasEligible) {
      return textOut(`❌ describe_image: the local vision engine (${LLAMACPP_BASE_URL}) is not currently serving a vision-capable model.`);
    }
    call = {
      actualModel: resolveDescribeModelId(localModel, LLAMACPP_VLM_MODEL, mainModel(), mainAliasEligible),
      describe: () => describeImageViaLlamaCpp(base64, vlmPrompt, localModel, mainAliasEligible),
    };
  }
  const { actualModel } = call;
  try {
    logger.info(`🤖 describe_image → ${actualModel} (${Math.round(base64.length * 0.75 / 1024)}KB image)`);
    const description = await call.describe();
    if (!description.trim()) {
      throw new Error(`VLM "${actualModel}" returned no visual evidence.`);
    }
    if (isDegenerateVlmOutput(description)) {
      throw new Error(`VLM "${actualModel}" returned degenerate output; refusing to treat it as visual evidence.`);
    }
    const preview = description.length > 300 ? description.slice(0, 300) + "…" : description;
    logger.info(`[VLM] ${actualModel} raw output:\n${preview}`);
    return { content: [{ type: "text", text: description }] };
  } catch (err) {
    logger.error("❌ describe_image VLM error:", err);
    return { content: [{ type: "text", text: `❌ VLM call failed: ${err.message}` }] };
  }
}

// ─── MCP registration ─────────────────────────────────────────────────────────

export function register(server, _ctx) {

  // ── read_image ──────────────────────────────────────────────────────────────
  server.registerTool(
    "read_image",
    {
      description:
        "Load an image so the AI can see and analyse it. " +
        "Provide either a local file path OR pre-encoded base64 data (from the UI uploader). " +
        "Supported formats: JPEG, PNG, GIF, WebP. " +
        "Note: images attached by the user in the chat are already visible inline — only call this tool to load additional images from disk.",
      inputSchema: z.object({
        path: z.string().optional().describe(
          "Absolute (or ~-prefixed) path to a local image file."
        ),
        data: z.string().optional().describe(
          "Base64-encoded image data. Optionally prefix with data-URI header, e.g. 'data:image/png;base64,<data>'."
        ),
        mime_type: z.enum(["image/jpeg", "image/png", "image/gif", "image/webp"]).optional().describe(
          "Force a specific MIME type. Auto-detected when omitted."
        ),
        prompt: z.string().optional().describe(
          "Optional question or instruction about the image."
        ),
      }).refine(d => d.path || d.data, {
        message: "Provide either 'path' (local file) or 'data' (base64 string).",
      }),
    },
    readImageHandler
  );

  // ── preprocess_image ────────────────────────────────────────────────────────
  server.registerTool(
    "preprocess_image",
    {
      description:
        "Normalise an image before vision analysis. " +
        "Strips alpha channels, fills transparency with a solid background, converts to RGB, " +
        "and resizes to a square with letterboxing (default 896×896). " +
        "Returns a normalised PNG the model can reliably analyse. " +
        "Use this when working with: RGBA/transparent PNGs, WebP with alpha, " +
        "GIFs, CMYK images, or any image where colours or transparency may cause issues.",
      inputSchema: z.object({
        path: z.string().optional().describe(
          "Absolute (or ~-prefixed) path to a local image file."
        ),
        data: z.string().optional().describe(
          "Base64-encoded image data (raw or data-URI format)."
        ),
        background: z.enum(["white", "dark"]).optional().default("white").describe(
          "Background fill for transparent areas and padding. " +
          "'white' for documents/light UI screenshots (default). " +
          "'dark' for dark-theme UI screenshots."
        ),
        size: z.number().int().min(224).max(2048).optional().default(896).describe(
          "Target square size in pixels (default 896 — standard for most VLMs). " +
          "Use 512 for faster processing, 1024 for high-detail images."
        ),
      }).refine(d => d.path || d.data, {
        message: "Provide either 'path' (local file) or 'data' (base64 string).",
      }),
    },
    preprocessImageHandler
  );

  // ── describe_image ──────────────────────────────────────────────────────────
  server.registerTool(
    "describe_image",
    {
      description:
        "Send an image to the configured vision model (VLM) and get back " +
        "a text description. " +
        "The image is automatically preprocessed to 896×896 RGB PNG before being sent. " +
        "Provide either a local file path OR base64 data. " +
        "Use this when you need to understand what's in an image — text, objects, layout, " +
        "diagrams, screenshots, handwriting, etc.\n\n" +
        "Aperio manages the vision model, so there is no per-call start/stop step. " +
        "It runs on the local llama.cpp vision model, so the image does not leave the machine.",
      inputSchema: z.object({
        path: z.string().optional().describe(
          "Absolute (or ~-prefixed) path to a local image file."
        ),
        data: z.string().optional().describe(
          "Base64-encoded image data. Optionally prefix with data-URI header, e.g. 'data:image/png;base64,<data>'."
        ),
        prompt: z.string().optional().describe(
          "Question or instruction about the image. Default: 'Describe this image in detail.'"
        ),
        model: z.string().optional().describe(
          `VLM model name. Default: the local vision model (currently "${LLAMACPP_VLM_MODEL}").`
        ),
      }).refine(d => d.path || d.data, {
        message: "Provide either 'path' (local file) or 'data' (base64 string).",
      }),
    },
    describeImageHandler
  );
}
