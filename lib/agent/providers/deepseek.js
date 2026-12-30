import { LlamaCppStreamHandler } from "../../streaming/llamacppHandler.js";
import { redactMessages } from "../../helpers/redactSecrets.js";
import logger from "../../helpers/logger.js";
import { zodToJsonSchema } from "../../providers/schema.js";
import { bridgeImagesToVLM } from "../../helpers/imageBridge.js";
import { ensureVisionEngine } from "../../helpers/startLlamaCpp.js";
import { visionRoute } from "../../helpers/visionRoute.js";
import { estimateTokens } from "../../memory/tokenCount.js";
import { withTrailingNudge } from "../user-turn.js";
import { adoptThinking, createTurn } from "./turn-kit.js";
import { postChatStream, toOpenAIMessages } from "./openai-chat.js";

const fetchTimeoutMs = () => parseInt(process.env.DEEPSEEK_FETCH_TIMEOUT_MS || "300000", 10);
// DeepSeek caps inline images at 32 MiB of decoded image data. Aperio's image
// attachment handler has already normalized uploads to PNG by this point.
const IMAGE_MAX_B64 = Math.ceil(32 * 1024 * 1024 / 3) * 4;

function makeDeepSeekRequest(provider, tools, openaiMessages, noTools, signal, thinkingMode = null) {
  return postChatStream({
    url: `${provider.baseURL}/chat/completions`,
    headers: { Authorization: `Bearer ${provider.apiKey}` },
    body: { model: provider.model, messages: openaiMessages, stream_options: { include_usage: true }, ...(thinkingMode ? { thinking_mode: thinkingMode } : {}), ...(noTools ? {} : { tools }), stream: true },
    signal,
    timeoutMs: fetchTimeoutMs(),
  });
}

function stripImages(openaiMessages) {
  return openaiMessages.map(m => {
    if (!Array.isArray(m.content)) return m;
    const textOnly = m.content.filter(b => b.type !== "image_url" && b.type !== "image");
    return { ...m, content: textOnly.length === 1 && textOnly[0]?.type === "text" ? textOnly[0].text : (textOnly.length ? textOnly : m.content[0]?.text ?? "") };
  });
}

function isImageError(body) {
  try {
    const msg = String(JSON.parse(body)?.error?.message ?? "").toLowerCase();
    return msg.includes("image_url") ||
      (msg.includes("unknown variant") && msg.includes("image")) ||
      msg.includes("does not support image");
  } catch { return false; }
}

const MESSAGE_RULES = { label: "deepseek", toolImages: "describe", userImagesOnly: true, maxImageB64: IMAGE_MAX_B64, reasoningOnToolCalls: true };

export async function runDeepSeekLoop(messages, emitter, opts = {}, getAbort = () => null, setAbort = () => {}, ctx) {
  const { provider, callTool, getSystemPrompt, getOpenAiTools, prepareModelContext, observeInputTokens, reasoningAdapter, state } = ctx;

  if (!provider.vision) {
    const hasImage = messages.some(m =>
      m.role === "user" && Array.isArray(m.content) &&
      m.content.some(b => b.type === "image" && b.source?.data)
    );
    const route = visionRoute();
    if (hasImage && route.kind === "off") {
      emitter.send({ type: "token", text: "> ⚠️ **Vision not available** — vision is off on this server (VISION_PROVIDER=off). Responding based on the text only.\n\n" });
    }
    if (hasImage && route.kind === "local") {
      try {
        await ensureVisionEngine(emitter);
      } catch (err) {
        logger.warn(`[deepseek] local vision engine failed to start: ${err.message}`);
        emitter.send({ type: "token", text: `> ⚠️ **Vision not available** — the local vision model could not start (${err.message}). Responding based on the text description only.\n\n` });
      }
    }
    await bridgeImagesToVLM(messages, callTool, emitter);
  }

  const turn = createTurn({ emitter, getAbort, setAbort, provider, label: "deepseek" });
  while (true) {
    if (!turn.beginPass()) return turn.endEmpty();
    let trimmed, systemPrompt, deepseekTools;
    if (prepareModelContext) {
      const prepared = await prepareModelContext({
        messages,
        observedInputTokens: turn.tokenHWM,
        lang: opts.lang,
        extraSystem: opts.extraSystem,
        providerLabel: "deepseek",
      });
      trimmed = prepared.messages;
      systemPrompt = prepared.systemPrompt;
      deepseekTools = prepared.tools.map(tool => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: zodToJsonSchema(tool.inputSchema),
        },
      }));
    } else {
      ({ messages: trimmed, systemPrompt, tools: deepseekTools } = await turn.prepareFallback(messages, { opts, getSystemPrompt, getTools: getOpenAiTools }));
    }
    if (turn.cancelled) return turn.endEmpty();
    const openaiMessages = withTrailingNudge(toOpenAIMessages(redactMessages(trimmed), systemPrompt, provider.vision, MESSAGE_RULES), [turn.forceAnswerOnly ? turn.answerOnlyNudge : ""]);
    if (provider.vision) logger.info(`[deepseek][diag] outgoing roles: ${openaiMessages.map((m, i) => `${i}:${m.role}${Array.isArray(m.content) && m.content.some(b => b.type === "image_url") ? "[img]" : ""}`).join(" ")}`);
    let response;
    const thinkingMode = /deepseek-v4/i.test(provider.model) ? (state.thinks ? "thinking" : "non-thinking") : null;
    try { response = await makeDeepSeekRequest(provider, deepseekTools, openaiMessages, state.noTools || opts.noTools || turn.forceAnswerOnly, turn.controller.signal, thinkingMode); }
    catch (e) { return turn.requestFailed(e, { timeoutMs: fetchTimeoutMs() }); }
    if (!response.ok) {
      const err = await response.text();
      if (isImageError(err)) {
        logger.warn(`[agent] DeepSeek rejected image content (model=${provider.model}) — retrying text-only. Raw error: ${err.slice(0, 500)}`);
        emitter.send({ type: "stream_start" });
        emitter.send({ type: "token", text: `> ⚠️ **Vision not available** — \`${provider.model}\` does not accept image content via this API. Responding based on the text description only.\n\n` });
        try { response = await makeDeepSeekRequest(provider, deepseekTools, stripImages(openaiMessages), state.noTools || opts.noTools || turn.forceAnswerOnly, turn.controller.signal, thinkingMode); }
        catch (e2) { return turn.requestFailed(e2, { what: "image-retry", timeoutMs: fetchTimeoutMs(), started: true }); }
        if (!response.ok) {
          const err2 = await response.text();
          logger.error(`[deepseek] API error on image-retry (${response.status}): ${err2.slice(0, 200)}`);
          return turn.emitError(err2, { prefix: "⚠️ DeepSeek error: ", started: true });
        }
      } else {
        logger.error(`[deepseek] API error (${response.status}): ${err.slice(0, 200)}`);
        return turn.emitError(err, { prefix: "⚠️ DeepSeek error: " });
      }
    }
    const streamHandler = new LlamaCppStreamHandler(response, emitter, reasoningAdapter, callTool, provider, false, 0);
    const { reply, ended } = await turn.readStream(streamHandler, { vendor: "DeepSeek" });
    if (!reply) return ended;
    const { cleanText, toolCalls, reasoningContent } = reply;
    if (!(state.noTools || opts.noTools || turn.forceAnswerOnly)) observeInputTokens?.(turn.usage.input_tokens);
    if (turn.usage.thinking_tokens === 0 && reasoningContent) turn.usage.thinking_tokens = Math.max(1, estimateTokens(reasoningContent));
    if (streamHandler.detectedThinking) adoptThinking({ state, provider, emitter });
    const done = await turn.finishOpenAIPass({ callTool, messages, toolNames: deepseekTools.map(t => t.function?.name).filter(Boolean), thinks: state.thinks, cleanText, toolCalls, streamHandler, reasoningContent });
    if (done !== null) return done;
    continue;
  }
}
