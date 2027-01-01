// lib/handlers/wiki/regenerate.js
// Stale-article self-heal. Picks a dedicated, env-configured "refresh provider"
// (see WIKI_REFRESH_PROVIDER in .env.example) and rewrites a stale article in one
// non-tool-use LLM call. Falls back gracefully if not configured.
//
// Why not auto-pick the cheapest provider? Because if the user is on a cloud model
// by choice, silently firing up the local engine is hostile. The refresh provider
// must be opt-in via env, just like ROUNDTABLE_AGENTS.

import { configOn } from "../../../lib/config.js";
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenerativeAI } from "@google/generative-ai";
import logger from "../../helpers/logger.js";
import { ensureLlamaCpp, getLoadedModels } from "../../helpers/startLlamaCpp.js";
import { LLAMACPP_MAIN_ALIAS } from "../../helpers/llamacppAliases.js";
import { backgroundSlotFields } from "../../helpers/llamacpp/constants.js";
import { runWhenChatIdle } from "../../helpers/llamacpp/chatActivity.js";
import { resolveProvider, isLocalProvider } from "../../providers/index.js";
import { redactSecrets } from "../../helpers/redactSecrets.js";
import { getArticle, hasPrivateSource } from "./wikiQueries.js";
import { wikiWriteHandler } from "./wikiHandlers.js";
import { isVectorSearchable } from "../../helpers/vecMeta.js";
import { chatCompletionText } from "../../helpers/chatCompletion.js";

const SUPPORTED = new Set(["llamacpp", "deepseek", "anthropic", "gemini"]);

// Parse "WIKI_REFRESH_PROVIDER=llamacpp:Qwen/Qwen2.5-3B-Instruct-GGUF:Q4_K_M"
// into { name, model } — or null if unset/malformed.
export function parseRefreshProvider(raw) {
  if (!raw || !raw.trim()) return null;
  const [name, ...rest] = raw.trim().split(":");
  const model = rest.join(":").trim();
  if (!name || !model) {
    logger.warn(`[wiki/refresh] WIKI_REFRESH_PROVIDER="${raw}" — expected "provider:model"`);
    return null;
  }
  if (!SUPPORTED.has(name.toLowerCase())) {
    logger.warn(`[wiki/refresh] unsupported refresh provider "${name}" — must be one of ${[...SUPPORTED].join(", ")}`);
    return null;
  }
  return { name: name.toLowerCase(), model };
}

export function refreshRequestModel(model, mainProvider = resolveProvider({ name: "llamacpp" })) {
  return model === mainProvider?.model
    ? (mainProvider.requestModel || LLAMACPP_MAIN_ALIAS)
    : model;
}

export async function checkLlamaCppModelServed(model, requestModel = model) {
  const payload = await getLoadedModels();
  if (!payload) return null;
  const served = new Set();
  for (const entry of payload.data ?? []) {
    if (entry?.id) served.add(entry.id);
    for (const alias of entry?.aliases ?? []) served.add(alias);
  }
  if (served.has(requestModel)) return null;
  const loaded = [...served].join(", ") || "none";
  return `model not served: ${model}; loaded: ${loaded}. Restart Aperio to pick up the preset.`;
}

async function openAiChat({ url, label, headers, model, system, user, maxTokens, extraBody = {}, signal = null }) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({
      model,
      ...extraBody,
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
      stream: false,
      max_tokens: maxTokens,
    }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
  });
  return chatCompletionText(r, label);
}

async function complete({ name, model }, { system, user, maxTokens = 2048, requestModel }) {
  if (name === "llamacpp") {
    const base = process.env.LLAMACPP_BASE_URL || "http://127.0.0.1:8080";
    requestModel ??= refreshRequestModel(model);
    return runWhenChatIdle(signal => openAiChat({ url: `${base}/v1/chat/completions`, label: "llama.cpp", headers: {}, model: requestModel, system, user, maxTokens, extraBody: backgroundSlotFields("llamacpp"), signal }));
  }
  if (name === "deepseek") {
    if (!process.env.DEEPSEEK_API_KEY) throw new Error("DEEPSEEK_API_KEY missing");
    return openAiChat({
      url: "https://api.deepseek.com/v1/chat/completions",
      label: "deepseek",
      headers: { "Authorization": `Bearer ${process.env.DEEPSEEK_API_KEY}` },
      model, system, user, maxTokens,
    });
  }
  if (name === "anthropic") {
    if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY missing");
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    const msg = await client.messages.create({
      model,
      system,
      max_tokens: maxTokens,
      messages: [{ role: "user", content: user }],
    });
    return msg.content?.find(b => b.type === "text")?.text ?? "";
  }
  if (name === "gemini") {
    if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY missing");
    const genai = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
    const m = genai.getGenerativeModel({ model, systemInstruction: system });
    const result = await m.generateContent(user);
    return result.response?.text?.() ?? "";
  }
  throw new Error(`unknown provider: ${name}`);
}

const REWRITE_SYSTEM = `You are rewriting a stale wiki article using a fresh set of source memories.

RULES (non-negotiable):
- Output ONLY the markdown body. No preamble, no commentary, no code fences around the whole thing.
- Cite every factual claim with an inline marker of the form [[mem:<uuid>]] using one of the provided memory ids.
- Do NOT invent facts that aren't in the provided memories.
- Keep the structure tight — short sections, no filler.
- Preserve [[other-slug]] sibling links from the prior body where they still make sense.`;

export function buildUserPrompt(article, memories) {
  const memBlock = memories.length
    ? memories.map(m => `- id: ${m.id}\n  title: ${m.title}\n  content: ${m.content}`).join("\n\n")
    : "(no memories matched — keep the article minimal and flag the gap.)";
  return [
    `# Article to refresh`,
    `Slug:  ${article.slug}`,
    `Title: ${article.title}`,
    article.summary ? `Summary: ${article.summary}` : null,
    ``,
    `## Prior body (now stale)`,
    article.body_md,
    ``,
    `## Available source memories`,
    memBlock,
    ``,
    `Rewrite the body. Cite every claim as [[mem:<uuid>]] using the ids above.`,
  ].filter(Boolean).join("\n");
}

// Extract every [[mem:uuid]] marker, dedupe.
export function extractCitedMemoryIds(body) {
  const ids = new Set();
  const re = /\[\[mem:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]\]/gi;
  let m; while ((m = re.exec(body))) ids.add(m[1].toLowerCase());
  return [...ids];
}

export async function regenerateArticle(ctx, slug) {
  const t0 = Date.now();
  const log = (level, msg, extra = {}) => logger[level](`[wiki/refresh] ${msg}`, { slug, ...extra });

  const cfg = parseRefreshProvider(process.env.WIKI_REFRESH_PROVIDER);
  if (!cfg) {
    log("warn", "WIKI_REFRESH_PROVIDER not set — refresh disabled");
    return { ok: false, reason: "refresh provider not configured (set WIKI_REFRESH_PROVIDER)" };
  }

  log("info", `starting regen via ${cfg.name}:${cfg.model}`);

  const isLocal = isLocalProvider(cfg.name);
  let article;
  let blockedForCloud;
  try {
    article = await getArticle(ctx.store, slug);
    blockedForCloud = !isLocal && await hasPrivateSource(ctx.store, article?.sources?.map(({ id }) => id));
  } catch (err) {
    log("error", `load article failed: ${err.message}`, { stack: err.stack });
    return { ok: false, reason: `load failed: ${err.message}` };
  }
  if (!article) return { ok: false, reason: `article "${slug}" not found` };

  if (blockedForCloud) {
    log("warn", "article uses private memories — not sent to a cloud provider");
    return { ok: false, reason: "article uses private memories; set WIKI_REFRESH_PROVIDER to a llamacpp model to refresh it" };
  }

  if (cfg.name === "llamacpp" && configOn("WIKI_REFRESH_AUTOSTART_LLAMACPP")) {
    try { await ensureLlamaCpp(); }
    catch (err) {
      log("error", `ensureLlamaCpp failed: ${err.message}`, { stack: err.stack });
      return { ok: false, reason: `llama.cpp auto-start failed: ${err.message}` };
    }
  }

  if (cfg.name === "llamacpp") {
    const requestModel = refreshRequestModel(cfg.model);
    const availabilityError = await checkLlamaCppModelServed(cfg.model, requestModel);
    if (availabilityError) {
      log("error", availabilityError, { provider: cfg.name, model: cfg.model });
      return { ok: false, reason: availabilityError };
    }
  }

  const recallQuery = [article.title, article.summary].filter(Boolean).join(". ");
  let memories;
  try {
    const queryEmbedding = await isVectorSearchable(ctx.store, "memories")
      ? await ctx.generateEmbedding(recallQuery)
      : null;
    memories = await ctx.store.recall({
      query: recallQuery,
      queryEmbedding,
      limit: 12,
      mode: queryEmbedding ? "auto" : "fulltext",
      maxTier: isLocal ? 3 : 1,
    });
    log("info", `recall returned ${memories.length} memories`);
  } catch (err) {
    log("error", `recall failed: ${err.message}`, { stack: err.stack });
    return { ok: false, reason: `recall failed: ${err.message}` };
  }

  if (!memories.length) {
    log("warn", "no memories matched — leaving article stale");
    return { ok: false, reason: "no source memories matched the article topic" };
  }

  let body_md;
  try {
    const prompt = buildUserPrompt(article, memories);
    body_md = await complete(cfg, {
      system: REWRITE_SYSTEM,
      user:   isLocal ? prompt : redactSecrets(prompt),
      maxTokens: 2048,
      requestModel: cfg.name === "llamacpp"
        ? refreshRequestModel(cfg.model)
        : undefined,
    });
    if (!body_md || !body_md.trim()) throw new Error("provider returned empty body");
    log("info", `completion ok (${body_md.length} chars)`);
  } catch (err) {
    log("error", `LLM completion failed: ${err.message}`, { provider: cfg.name, model: cfg.model, stack: err.stack });
    return { ok: false, reason: `LLM completion failed: ${err.message}` };
  }

  const citedIds = extractCitedMemoryIds(body_md);
  const validIds = new Set(memories.map(m => m.id));
  const grounded = citedIds.filter(id => validIds.has(id));
  if (!grounded.length) {
    log("warn", `regenerated body cites no valid memories — discarding`, {
      citedCount: citedIds.length, validRecallCount: memories.length,
    });
    return { ok: false, reason: "regenerated body had no valid [[mem:uuid]] citations" };
  }
  if (grounded.length < citedIds.length) {
    log("warn", `${citedIds.length - grounded.length} citation(s) referenced ids not in recall set — keeping the rest`);
  }

  const live = new Set((await ctx.store.getLiveByIds(grounded)).map(({ id }) => String(id).toLowerCase()));
  if (!grounded.every(id => live.has(id))) {
    log("warn", "a cited memory changed during the refresh — leaving article stale");
    return { ok: false, reason: "a source memory changed during the refresh" };
  }

  try {
    const result = await wikiWriteHandler(ctx, {
      slug:               article.slug,
      title:              article.title,
      summary:            article.summary,
      body_md,
      tags:               article.tags,
      source_memory_ids:  grounded,
      expected_revision:  article.revision,
    });
    const text = result?.content?.[0]?.text ?? "";
    if (text.startsWith("❌")) {
      log("warn", `refresh not saved: ${text}`);
      return { ok: false, reason: text.replace(/^❌\s*/, "") };
    }
    log("info", `regen complete in ${Date.now() - t0}ms — ${text}`);
    return { ok: true, citations: grounded.length, ms: Date.now() - t0 };
  } catch (err) {
    log("error", `wiki_write failed during refresh: ${err.message}`, { stack: err.stack });
    return { ok: false, reason: `write failed: ${err.message}` };
  }
}
