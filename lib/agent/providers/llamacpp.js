import { LlamaCppStreamHandler } from "../../streaming/llamacppHandler.js";
import { ToolExecutor, extractTextToolCall, detectToolCallLeak, recoverToolName, looksLikeSystemPromptEcho, countTrailingRepeatedToolCalls, resolveTurnStepLimit, TOOL_REPEAT_LIMIT, TOOL_REPEAT_NUDGE, TURN_STEP_NUDGE } from "../../tools/executor.js";
import { estimateTotalTokens, trimByTokens, dropOrphanedToolResults, makeContextSignals, ctxPct, capToolResults } from "../../context/trim.js";
import logger from "../../helpers/logger.js";
import { bridgeImagesToVLM, isStandaloneVisionRequest } from "../../helpers/imageBridge.js";
import { modelCapabilitiesSync } from "../../providers/model-capabilities.js";
import { DEFAULT_LOCAL_MODEL } from "../../providers/index.js";
import { fetchServerModels } from "../../helpers/llamacpp/models.js";
import { LLAMACPP_MAIN_ALIAS, LLAMACPP_VLM_ALIAS } from "../../helpers/llamacppAliases.js";
import { startModelProgressWatcher } from "../../helpers/modelProgress.js";
import { zodToJsonSchema } from "../../providers/schema.js";
import { logToolCallFailure } from "../../tools/schemaCheck.js";
import { isExplicitWikiWriteIntent } from "../tool-profiles.js";
import { appendSessionLog } from "../../helpers/startLlamaCpp.js";
import { projectObservedInputTokens } from "../model-context-middleware.js";
import { estimateTokens as estimateTextTokens, headTailByTokens, CHARS_PER_TOKEN } from "../../memory/tokenCount.js";
import { createHash } from "node:crypto";

const MAX_HISTORY = 20;
const zeroUsage = () => ({ input_tokens: 0, output_tokens: 0, thinking_tokens: 0 });
const HEALTH_CHECK_TIMEOUT = parseInt(process.env.LLAMACPP_HEALTH_TIMEOUT_MS || "3000", 10);
const FETCH_TIMEOUT = parseInt(process.env.LLAMACPP_FETCH_TIMEOUT_MS || "300000", 10);
const REQUEST_HEADROOM_RATIO = 0.90;
// Off by default (logger.debug never surfaces — level is hardcoded 'info' in
// lib/helpers/logger.js). Opt-in diagnostic for the llamacpp-multiturn-latency
// investigation (tests/docint/harness/):
// hashes the exact system-prompt/tools bytes sent per request so a "same
// schema count, still cache_n=0" case (2026-08-13 T-L4.2 run) can be checked
// against whether the outgoing prompt was actually byte-identical, not just
// same-sized, request to request. Since round 6 it also emits `msgprint`, a
// per-message hash+length list — round 5 proved the divergence is in the
// message array, so the system/tools hashes alone can no longer localise it.
const LOG_CACHE_FINGERPRINT = process.env.APERIO_LOG_CACHE_FINGERPRINT === "on";

// LLAMACPP_THINKING (lib/config.js): "off" suppresses thinking on every request.
export function thinkingDisabledByConfig(env = process.env) {
  return String(env.LLAMACPP_THINKING ?? "").trim().toLowerCase() === "off";
}

const IMAGE_TOKEN_ESTIMATE = 1024;
const TOKENIZE_TIMEOUT_MS = 3000;
const ESTIMATE_SAFE_SHARE = 0.7;

function requestText(value) {
  let images = 0;
  const text = JSON.stringify(value).replace(/data:[^"]*;base64,[^"]*/g, () => {
    images++;
    return "<image>";
  });
  return { text, images };
}

function estimateRequestTokens(value) {
  const { text, images } = requestText(value);
  return estimateTextTokens(text) + images * IMAGE_TOKEN_ESTIMATE;
}

export async function measureRequestTokens(baseURL, value, { model, signal, fetchImpl = fetch, timeoutMs = TOKENIZE_TIMEOUT_MS } = {}) {
  const { text, images } = requestText(value);
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const res = await fetchImpl(`${baseURL}/tokenize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: text, ...(model ? { model } : {}) }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data?.tokens) ? data.tokens.length + images * IMAGE_TOKEN_ESTIMATE : null;
  } catch {
    return null;
  }
}

export function calibratedRequestEstimator(measuredTokens, value) {
  const { text, images } = requestText(value);
  const textEstimate = estimateTextTokens(text);
  const textMeasured = (measuredTokens ?? 0) - images * IMAGE_TOKEN_ESTIMATE;
  if (!measuredTokens || textEstimate <= 0 || textMeasured <= 0) return estimateRequestTokens;
  const ratio = textMeasured / textEstimate;
  return (v) => {
    const part = requestText(v);
    return Math.ceil(estimateTextTokens(part.text) * ratio) + part.images * IMAGE_TOKEN_ESTIMATE;
  };
}

export function fitToolsToContext(messages, tools, contextWindow, {
  estimateTokens = estimateRequestTokens,
  headroomRatio = REQUEST_HEADROOM_RATIO,
  minimumTools = 2,
} = {}) {
  if (!Number.isFinite(contextWindow) || contextWindow <= 0 || !tools?.length) {
    return { tools, estimatedTokens: estimateTokens({ messages, tools: tools ?? [] }), removed: 0 };
  }
  const budget = Math.floor(contextWindow * headroomRatio);
  const fitted = [...tools];
  const floor = Math.min(Math.max(0, minimumTools), fitted.length);
  let estimatedTokens = estimateTokens({ messages, tools: fitted });
  while (fitted.length > floor && estimatedTokens > budget) {
    fitted.pop();
    estimatedTokens = estimateTokens({ messages, tools: fitted });
  }
  return { tools: fitted, estimatedTokens, removed: tools.length - fitted.length };
}

export function compactSystemPromptToContext(messages, tools, contextWindow, {
  estimateTokens = estimateRequestTokens,
  headroomRatio = REQUEST_HEADROOM_RATIO,
  minimumSystemTokens = 256,
} = {}) {
  const estimatedTokens = estimateTokens({ messages, tools: tools ?? [] });
  const budget = Math.floor(contextWindow * headroomRatio);
  const systemIndex = messages.findIndex(message =>
    message?.role === "system" && typeof message.content === "string"
  );
  if (estimatedTokens <= budget || systemIndex < 0) {
    return { messages, estimatedTokens, removedTokens: 0 };
  }

  const withoutSystem = messages.map((message, index) =>
    index === systemIndex ? { ...message, content: "" } : message
  );
  const nonSystemTokens = estimateTokens({ messages: withoutSystem, tools: tools ?? [] });
  const allowance = Math.max(minimumSystemTokens, budget - nonSystemTokens - 128);
  const original = messages[systemIndex].content;
  const originalTokens = estimateTextTokens(original);
  if (originalTokens <= allowance) {
    return { messages, estimatedTokens, removedTokens: 0 };
  }

  const marker = "\n\n… [system prompt compacted to fit this local context window] …\n\n";
  const contentBudget = Math.max(32, allowance - estimateTextTokens(marker));
  const headCount = Math.ceil(contentBudget * 0.72);
  const tailCount = Math.max(0, contentBudget - headCount);
  const { head, tail } = headTailByTokens(original, headCount, tailCount);
  const fittedMessages = messages.map((message, index) =>
    index === systemIndex ? { ...message, content: head + marker + tail } : message
  );
  return {
    messages: fittedMessages,
    estimatedTokens: estimateTokens({ messages: fittedMessages, tools: tools ?? [] }),
    removedTokens: originalTokens - contentBudget,
  };
}

// Preflight probe of /health. Returns true when healthy, otherwise the
// user-facing failure message (already emitted). Unlike Ollama's /api/tags,
// llama-server's router mode answers /health almost instantly even before a
// model is loaded (Phase 0 spike: cold start → green in 0.5s, models load
// lazily on the first /v1/chat/completions request) — so a slow *health* probe
// really does mean the engine is down or the machine is under heavy load, not
// "still loading a model". We still retry once with a longer timeout before
// giving up, to ride out a transient blip rather than a genuine outage.
async function checkLlamaCppHealth(provider, emitter, setAbort) {
  if (provider.name !== "llamacpp") return true;
  const timeouts = [HEALTH_CHECK_TIMEOUT, HEALTH_CHECK_TIMEOUT * 3];
  let lastErr = null;
  for (const timeout of timeouts) {
    try {
      const c = new AbortController(); setAbort(c);
      const h = await fetch(`${provider.llamacppBaseURL}/health`, { signal: AbortSignal.any([c.signal, AbortSignal.timeout(timeout)]) });
      if (!h.ok) throw new Error(`HTTP ${h.status}`);
      return true;
    } catch (e) { lastErr = e; }
  }
  const timedOut = lastErr?.name === "TimeoutError";
  const msg = timedOut
    ? `The local llama.cpp engine is up but slow to respond. Wait a few seconds and try again, or raise LLAMACPP_HEALTH_TIMEOUT_MS (currently ${HEALTH_CHECK_TIMEOUT}ms).`
    : `The local llama.cpp engine is not running. Aperio starts and manages it automatically — try restarting the app. If the problem persists, check the logs under var/logs.`;
  logger.warn(`[llamacpp] health probe failed (${lastErr?.name || "unknown"}): ${timedOut ? "treating as slow" : "treating as down"}`);
  emitter.send({ type: "stream_start" }); emitter.send({ type: "token", text: "⚠️ " + msg }); emitter.send({ type: "stream_end", text: msg, usage: zeroUsage() });
  return msg;
}

// Per-request prompt fingerprint for the KV-reuse investigation. Deliberately
// lives inside makeLlamaCppRequest rather than at a call site: T-G2.3 round 5
// saw a request reach the server with no fingerprint line at all, which left
// the slot in a state nothing in the logs accounted for. Every request path
// (normal, retry, warm-up) funnels through here, so none can be missed.
//
// `msgprint` is the round-6 addition. Round 5 established that reuse stops at
// `sysBytes+toolsBytes` on a collapsed request — i.e. somewhere in the message
// array — but could not name the message. Hashing each outgoing message with
// its byte length identifies both the message that changed and whether it grew,
// shrank, or moved index. Hashes and lengths only: no message content is
// logged, so this stays safe to switch on against a real conversation.
let requestSeq = 0;
function logRequestFingerprint(llamacppTools, openaiMessages, noTools) {
  const seq = ++requestSeq;
  const sysMsg = openaiMessages[0]?.role === "system" ? String(openaiMessages[0].content ?? "") : "";
  // Hashed over llamacppTools regardless of noTools so the values stay
  // comparable with the run history already recorded against them; `noTools`
  // is logged separately because it omits the tools block from the wire body
  // (see the request body below) and so changes the rendered prefix.
  const toolsJson = JSON.stringify(llamacppTools ?? []);
  const sysHash = createHash("sha1").update(sysMsg).digest("hex").slice(0, 12);
  const toolsHash = createHash("sha1").update(toolsJson).digest("hex").slice(0, 12);
  logger.info(`[llamacpp] fingerprint req=${seq} noTools=${noTools ? 1 : 0} sysBytes=${sysMsg.length} sysHash=${sysHash} toolsBytes=${toolsJson.length} toolsHash=${toolsHash} toolCount=${(llamacppTools ?? []).length} msgCount=${openaiMessages.length}`);
  const parts = openaiMessages.map((message, index) => {
    const body = JSON.stringify(message) ?? "";
    const hash = createHash("sha1").update(body).digest("hex").slice(0, 8);
    return `${index}:${message?.role ?? "?"}:${hash}:${body.length}`;
  });
  logger.info(`[llamacpp] msgprint req=${seq} ${parts.join(" ")}`);
}

export function requestPrefixHash(body) {
  const first = body?.messages?.[0];
  const system = first?.role === "system" ? String(first.content ?? "") : "";
  return createHash("sha1").update(JSON.stringify(body?.tools ?? [])).update("\n").update(system).digest("hex");
}

async function makeLlamaCppRequest(provider, llamacppTools, openaiMessages, noTools, suppressThinking, setAbort, maxTokens) {
  if (LOG_CACHE_FINGERPRINT) logRequestFingerprint(llamacppTools, openaiMessages, noTools);
  const controller = new AbortController(); setAbort(controller);
  const timeoutController = new AbortController(); const timeoutId = setTimeout(() => timeoutController.abort(), FETCH_TIMEOUT);
  try {
    const response = await fetch(`${provider.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}) },
      // Thinking suppression per the Phase 0 spike: llama-server (Qwen/Gemma chat
      // templates alike) ignores reasoning_effort — the general OpenAI-compatible
      // mechanism is the per-request chat_template_kwargs.enable_thinking flag.
      body: JSON.stringify({ model: provider.requestModel || provider.model, messages: openaiMessages, stream_options: { include_usage: true }, ...(noTools ? {} : { tools: llamacppTools }), ...(suppressThinking ? { chat_template_kwargs: { enable_thinking: false } } : {}), ...(maxTokens ? { max_tokens: maxTokens } : {}), stream: true }),
      signal: AbortSignal.any([controller.signal, timeoutController.signal]),
    });
    clearTimeout(timeoutId); return response;
  } catch (e) { clearTimeout(timeoutId); if (timeoutController.signal.aborted) e.isTimeout = true; throw e; }
}

// Prompt-cache warm-up: fires a minimal, invisible chat-completion carrying
// the real system prompt so llama-server prefills and caches it before the
// user's first real message
// arrives — max_tokens: 1 keeps generation cost near zero, only the prefill
// (the expensive part) matters. Caller must gate this on the model already
// being loaded (see modelProgress.isModelLoaded); this function does not
// check that itself. Never throws — a failed/aborted warm-up is a no-op, not
// a user-facing error.
export async function warmLlamaCppCache(provider, systemPrompt, getAbort, setAbort) {
  try {
    const openaiMessages = toOpenAIMessages([{ role: "user", content: "" }], systemPrompt, false);
    const response = await makeLlamaCppRequest(provider, [], openaiMessages, true, true, setAbort, 1);
    if (getAbort()?.signal?.aborted) return;
    await response.text(); // drain the tiny stream; content is discarded
  } catch (err) {
    if (err.name !== "AbortError") logger.warn(`[llamacpp] cache warm-up failed: ${err.message}`);
  }
}

async function readRouterModelContext(provider) {
  try {
    const r = await fetch(`${provider.llamacppBaseURL}/models`, { signal: AbortSignal.timeout(2000) });
    if (!r.ok) return null;
    const data = await r.json();
    const model = (data?.data ?? []).find(m => m.id === provider.model || m.aliases?.includes?.(provider.model));
    const served = Number(model?.meta?.n_ctx);
    if (!Number.isFinite(served) || served <= 0) return null;
    return Math.max(1, Math.min(Math.floor(served * 0.92), served - 512));
  } catch { return null; }
}

export function estimateThinkingTokens(outputTokens, reasoningLen, answerLen) {
  if (outputTokens > 0 && reasoningLen + answerLen > 0)
    return Math.round(outputTokens * reasoningLen / (reasoningLen + answerLen));
  return Math.max(1, Math.ceil(reasoningLen / CHARS_PER_TOKEN));
}

function blockText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter(block => block?.type === "text").map(block => block.text ?? "").join("\n");
}

function toolResultFailed(content) {
  const text = blockText(content).trim();
  // Tool handlers use a leading ❌ as the failure contract. Do not classify
  // arbitrary words in a successful payload (for example, an article titled
  // "Nimbus Error Recovery") as a failed call and accidentally repeat a
  // mutation that already succeeded.
  return !text || /^❌/u.test(text);
}

export function getToolLoopGuidance(messages = []) {
  const resultMessage = messages.at(-1);
  const results = Array.isArray(resultMessage?.content)
    ? resultMessage.content.filter(block => block?.type === "tool_result")
    : [];
  if (!results.length) return "";

  const toolNames = new Map();
  for (const message of messages.slice(0, -1)) {
    if (!Array.isArray(message?.content)) continue;
    for (const block of message.content) {
      if (block?.type === "tool_use" && block.tool_use_id !== "") {
        toolNames.set(block.id, block.name);
      }
    }
  }
  const observations = results.map(result => ({
    name: toolNames.get(result.tool_use_id),
    failed: toolResultFailed(result.content),
  }));
  const wikiWrite = observations.find(item => item.name === "wiki_write");
  if (wikiWrite) {
    if (wikiWrite.failed) {
      return "The immediately preceding `wiki_write` failed. Retry it once with concise, strictly valid JSON, preserving the requested article content and all source-memory provenance. Do not restart recall or the wider workflow.";
    }
    return "The immediately preceding `wiki_write` completed successfully. Do not call `wiki_write` again. Continue only any verification the user explicitly requested; otherwise give a concise user-visible confirmation now.";
  }

  const recalled = observations.some(item => item.name === "recall" && !item.failed);
  if (!recalled) return "";
  const lastUser = [...messages].reverse().find(message => {
    if (message?.role !== "user") return false;
    if (typeof message.content === "string") return true;
    return Array.isArray(message.content) && message.content.some(block => block?.type === "text");
  });
  const userText = blockText(lastUser?.content);
  if (!isExplicitWikiWriteIntent(userText)) return "";
  return "Recall succeeded for the user's explicitly authorized wiki write. Call `wiki_write` now, not `propose_wiki`. Keep the synthesis concise enough for one tool call, emit strictly valid JSON, and preserve the relevant claims and source_memory_ids provenance.";
}

function toOpenAIMessages(messages, systemPrompt, vision) {
  return [{ role: "system", content: systemPrompt }, ...messages.flatMap(m => {
    if (Array.isArray(m.content) && m.content[0]?.type === "tool_result") {
      const out = [];
      for (const tr of m.content) {
        const text = Array.isArray(tr.content) ? tr.content.filter(b => b.type === "text").map(b => b.text).join("") : (typeof tr.content === "string" ? tr.content : "");
        const imgs = vision === false ? [] : (Array.isArray(tr.content) ? tr.content.filter(b => b.type === "image") : []);
        out.push({ role: "tool", tool_call_id: tr.tool_use_id, content: text || (imgs.length ? "[image attached]" : "No result") });
        if (imgs.length) out.push({ role: "user", content: imgs.map(b => ({ type: "image_url", image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } })) });
      }
      return out;
    }
    if (Array.isArray(m.content)) {
      const text = m.content.filter(b => b.type === "text").map(b => b.text).join("");
      const images = vision === false ? [] : m.content.filter(b => b.type === "image").map(b => ({ type: "image_url", image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } }));
      // Some OpenAI-compatible vendors (e.g. Together, Groq forks) reject
      // assistant messages with `content: null`, raising `invalid message
      // content type: <nil>`. The official spec allows null when tool_calls
      // are present, but to stay portable across vendors we always emit a
      // string (empty if the turn was tool-only).
      const content = images.length > 0 ? [{ type: "text", text: text || "" }, ...images] : (text || "");
      const tcs = m.content.filter(b => b.type === "tool_use").map(b => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input) } }));
      return [{ role: m.role, content, ...(tcs.length ? { tool_calls: tcs } : {}), ...(m.reasoning_content ? { reasoning_content: m.reasoning_content } : {}) }];
    }
    return [{ role: m.role, content: m.content ?? "", ...(m.reasoning_content ? { reasoning_content: m.reasoning_content } : {}) }];
  })];
}

export async function runLlamaCppLoop(messages, emitter, opts = {}, getAbort = () => null, setAbort = () => {}, ctx) {
  const { provider, callTool, getSystemPrompt, getOpenAiTools, prepareModelContext, reasoningAdapter, state } = ctx;
  const logProviderError = (message) => {
    logger.error(message);
    appendSessionLog(opts.llamaLogSessionId, message);
  };

  const mainCaps = modelCapabilitiesSync(provider.model);
  if (!mainCaps.tools && !state.noTools) {
    state.noTools = true;
    logger.info(`[agent] model "${provider.model}" has no tool-calling chat template — suppressing tools`);
  }
  const lastUserBeforeBridge = [...messages].reverse().find(m => m.role === "user");
  const lastUserTextBeforeBridge = typeof lastUserBeforeBridge?.content === "string"
    ? lastUserBeforeBridge.content
    : lastUserBeforeBridge?.content?.filter?.(b => b.type === "text").map(b => b.text || "").join("\n") ?? "";
  const hasRawUserImage = messages.some(m =>
    m.role === "user" && Array.isArray(m.content) &&
    m.content.some(b => b.type === "image" && b.source?.data)
  );

  let mainHasVision = mainCaps.vision;
  if (hasRawUserImage && !mainHasVision) {
    const serverModels = await fetchServerModels();
    if (serverModels?.includes(LLAMACPP_MAIN_ALIAS) && !serverModels?.includes(LLAMACPP_VLM_ALIAS)) {
      mainHasVision = true;
    }
  }

  if (hasRawUserImage && !mainHasVision) {
    const standalone = isStandaloneVisionRequest(lastUserTextBeforeBridge, { hasImage: true });
    const bridge = await bridgeImagesToVLM(messages, callTool, emitter, {
      userPrompt: lastUserTextBeforeBridge,
      emitOutput: false,
    });

    if (standalone && bridge.described > 0 && bridge.displayText) {
      const answer = bridge.displayText;
      emitter.send({ type: "stream_start" });
      emitter.send({ type: "token", text: answer });
      emitter.send({ type: "stream_end", text: answer, usage: zeroUsage() });
      messages.push({ role: "assistant", content: [{ type: "text", text: answer }] });
      logger.info(`[agent] standalone visual request answered directly by ${DEFAULT_LOCAL_MODEL}`);
      return answer;
    }
  }

  let tokenHWM = 0;
  let previousMessageTokens = 0;
  let streamUsage = zeroUsage();
  const ctxSignals = makeContextSignals();
  let cachedLlamaCppTools = null;
  let cachedToolKey = null;

  let emptyRetries = 0;
  let leakRetries = 0;
  let echoRetries = 0;
  let forceSuppressThinking = false;
  let retryNudge = null;
  let forceAnswerOnly = false;
  let answerOnlyNudge = TOOL_REPEAT_NUDGE;
  let toolSteps = 0;
  const turnStepLimit = resolveTurnStepLimit();
  const emitLeakFallback = () => {
    const fallback = "*(I tried to use one of my tools but couldn't issue the call correctly. Please try again or rephrase your request.)*";
    emitter.send({ type: "stream_start" });
    emitter.send({ type: "token", text: fallback });
    emitter.send({ type: "stream_end", text: fallback, usage: streamUsage });
    messages.push({ role: "assistant", content: [{ type: "text", text: fallback }] });
    return fallback;
  };
  let cancelled = false;
  while (true) {
    tokenHWM = Math.max(tokenHWM, streamUsage.input_tokens);
    streamUsage = zeroUsage();
    if (cancelled || getAbort()?.signal?.aborted) { emitter.send({ type: "stream_end", text: "", usage: streamUsage }); return ""; }
    const controller = new AbortController();
    controller.signal.addEventListener("abort", () => { cancelled = true; });
    setAbort(controller);
    let trimmed, systemPrompt, systemPromptNoSkills, llamacppTools;
    if (prepareModelContext) {
      const currentMessageTokens = estimateTotalTokens(messages);
      const projectedInputTokens = projectObservedInputTokens({
        observedInputTokens: tokenHWM,
        previousMessageTokens,
        currentMessageTokens,
      });
      previousMessageTokens = currentMessageTokens;
      const prepared = await prepareModelContext({
        messages,
        observedInputTokens: projectedInputTokens,
        lang: opts.lang,
        extraSystem: opts.extraSystem,
        providerLabel: "",
      });
      trimmed = prepared.messages;
      systemPrompt = prepared.systemPrompt;
      systemPromptNoSkills = prepared.systemPromptNoSkills ?? null;
      const toolKey = prepared.tools.map(t => t.name).sort().join(",");
      if (cachedToolKey === toolKey) {
        llamacppTools = cachedLlamaCppTools;
      } else {
        llamacppTools = prepared.tools.map(tool => ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters: zodToJsonSchema(tool.inputSchema),
          },
        }));
        cachedLlamaCppTools = llamacppTools;
        cachedToolKey = toolKey;
      }
    } else {
      const capped = capToolResults(messages, provider.contextWindow);
      const hwm = tokenHWM > 0 ? tokenHWM : estimateTotalTokens(capped);
      const pct = ctxPct(hwm, provider.contextWindow);
      ctxSignals.emit(emitter, hwm, provider.contextWindow);
      const { messages: rawMessages, dropped } = trimByTokens(capped, hwm, provider.contextWindow);
      const safeRaw = dropped === 0 && rawMessages.length > MAX_HISTORY ? [rawMessages[0], ...rawMessages.slice(-(MAX_HISTORY - 1))] : rawMessages;
      if (dropped > 0) { logger.info(`[agent] context trimmed: dropped ${dropped} messages at ${pct}% pressure`); emitter.send({ type: "context_trimmed", dropped, pct }); }
      trimmed = dropOrphanedToolResults(safeRaw);
      const lastUserMsg = [...trimmed].reverse().find(m =>
        m.role === "user" && (typeof m.content === "string" || (Array.isArray(m.content) && m.content.some(b => b.type === "text")))
      );
      const lastUserText = typeof lastUserMsg?.content === "string" ? lastUserMsg.content : lastUserMsg?.content?.find?.(b => b.type === "text")?.text ?? "";
      systemPrompt = getSystemPrompt(lastUserText, opts.lang, opts.extraSystem, trimmed);
      llamacppTools = getOpenAiTools(lastUserText, trimmed);
    }
    if (cancelled) { emitter.send({ type: "stream_end", text: "", usage: streamUsage }); return ""; }
    const toolLoopGuidance = getToolLoopGuidance(messages);
    const appendNudges = (prompt) => {
      if (retryNudge) prompt += "\n\n" + retryNudge;
      if (toolLoopGuidance) prompt += "\n\n" + toolLoopGuidance;
      if (forceAnswerOnly) prompt += "\n\n" + answerOnlyNudge;
      return prompt;
    };
    systemPrompt = appendNudges(systemPrompt);
    let openaiMessages = toOpenAIMessages(trimmed, systemPrompt, provider.vision);
    const requestBudget = Math.floor(provider.contextWindow * REQUEST_HEADROOM_RATIO);
    const fullRequest = { messages: openaiMessages, tools: llamacppTools };
    const nearBudget = estimateRequestTokens(fullRequest) > requestBudget * ESTIMATE_SAFE_SHARE;
    const measuredTokens = provider.name === "llamacpp" && nearBudget
      ? await measureRequestTokens(provider.llamacppBaseURL, fullRequest, { model: provider.requestModel, signal: controller.signal })
      : null;
    const estimateTokens = calibratedRequestEstimator(measuredTokens, fullRequest);
    let fitted = fitToolsToContext(openaiMessages, llamacppTools, provider.contextWindow, { estimateTokens });
    if (fitted.removed > 0) {
      logger.info(
        `[tools] request preflight capped schemas ${llamacppTools.length}→${fitted.tools.length} ` +
        `(${fitted.estimatedTokens}/${requestBudget} estimated tokens)`,
      );
    }
    if (fitted.estimatedTokens > requestBudget && systemPromptNoSkills) {
      openaiMessages = toOpenAIMessages(trimmed, appendNudges(systemPromptNoSkills), provider.vision);
      const refitted = fitToolsToContext(openaiMessages, llamacppTools, provider.contextWindow, { estimateTokens });
      logger.info(
        `[tools] request preflight over budget: dropped skill prompts ` +
        `(${fitted.estimatedTokens}→${refitted.estimatedTokens} estimated tokens)`,
      );
      fitted = refitted;
    }
    llamacppTools = fitted.tools;
    if (fitted.estimatedTokens > requestBudget) {
      const toolFree = fitToolsToContext(
        openaiMessages,
        llamacppTools,
        provider.contextWindow,
        { minimumTools: 0, estimateTokens },
      );
      llamacppTools = toolFree.tools;
      fitted = toolFree;
    }
    if (fitted.estimatedTokens > requestBudget) {
      const compacted = compactSystemPromptToContext(
        openaiMessages,
        llamacppTools,
        provider.contextWindow,
        { estimateTokens },
      );
      if (compacted.removedTokens > 0) {
        logger.warn(
          `[llamacpp] request preflight compacted the system prompt by ${compacted.removedTokens} tokens ` +
          `(${fitted.estimatedTokens}→${compacted.estimatedTokens}, budget ${requestBudget})`,
        );
        openaiMessages = compacted.messages;
        fitted = { ...fitted, estimatedTokens: compacted.estimatedTokens };
      }
    }
    if (fitted.estimatedTokens > requestBudget) {
      logger.warn(
        `[llamacpp] request remains over budget after all fallbacks ` +
        `(${fitted.estimatedTokens}/${requestBudget} estimated tokens, context ${provider.contextWindow})`,
      );
    }
    if (!state.llamacppEverConnected) {
      const health = await checkLlamaCppHealth(provider, emitter, setAbort);
      if (health !== true) return health;
    }
    const noTools = state.noTools || opts.noTools || forceAnswerOnly;
    const suppressThinking = forceSuppressThinking || opts.suppressThinking === true || thinkingDisabledByConfig();
    const stopModelWatch = provider.name === "llamacpp"
      ? startModelProgressWatcher({ model: provider.model, routerModelId: provider.requestModel || provider.model, emitter, routerBaseURL: provider.llamacppBaseURL })
      : null;
    let response;
    try { response = await makeLlamaCppRequest(provider, llamacppTools, openaiMessages, noTools, suppressThinking, setAbort); }
    catch (e) {
      if (e.name === "AbortError") { emitter.send({ type: "stream_end", text: "", usage: streamUsage }); return ""; }
      const errorMsg = e.isTimeout ? "Request timeout" : e.message;
      if (e.isTimeout) logger.warn(`[llamacpp] request timed out after ${FETCH_TIMEOUT / 1000}s`, { model: provider.model });
      else logProviderError(`[llamacpp] request failed: ${errorMsg}`);
      emitter.send({ type: "stream_start" }); emitter.send({ type: "token", text: "⚠️ " + errorMsg }); emitter.send({ type: "stream_end", text: errorMsg, usage: streamUsage }); return errorMsg;
    }
    finally { stopModelWatch?.(); }
    if (!response.ok) {
      let err = await response.text();
      if (response.status === 400 && provider.requestModel && provider.requestModel !== provider.model && err.includes(`model '${provider.requestModel}' not found`)) {
        logger.warn(`[llamacpp] router does not know alias "${provider.requestModel}" — retrying with model id "${provider.model}"`);
        try {
          response = await makeLlamaCppRequest({ ...provider, requestModel: provider.model }, llamacppTools, openaiMessages, noTools, suppressThinking, setAbort);
          if (response.ok) {
            state.llamacppEverConnected = true;
            const actualContext = await readRouterModelContext(provider);
            if (actualContext && actualContext !== provider.contextWindow) {
              logger.warn(`[llamacpp] raw-model router window differs from Aperio preset: ${provider.contextWindow} → ${actualContext}; adopting router value for this session`);
              provider.contextWindow = actualContext;
              emitter.send({ type: "provider", name: provider.name, model: provider.model, thinks: state.thinks, contextWindow: actualContext });
            }
          } else {
            err = await response.text();
          }
        } catch (e) {
          const errorMsg = e.isTimeout ? "Request timeout" : e.message;
          logProviderError(`[llamacpp] raw-model fallback failed: ${errorMsg}`);
          emitter.send({ type: "stream_start" }); emitter.send({ type: "token", text: "⚠️ " + errorMsg }); emitter.send({ type: "stream_end", text: errorMsg, usage: streamUsage }); return errorMsg;
        }
      }
      if (response.ok) {
      } else {
      const label = provider.name === "llamacpp" ? "llama.cpp" : provider.name === "gemini" ? "Gemini" : provider.name === "deepseek" ? "DeepSeek" : provider.name;
      logProviderError(`[llamacpp] ${label} API error (${response.status}): ${err.slice(0, 200)}`);
      let errMsg = err;
      try { const parsed = JSON.parse(err); errMsg = parsed?.error?.message ?? parsed?.message ?? err; } catch {}
      emitter.send({ type: "stream_start" }); emitter.send({ type: "token", text: `⚠️ ${label} error: ` + errMsg }); emitter.send({ type: "stream_end", text: errMsg, usage: streamUsage }); return errMsg;
      }
    }
    state.llamacppEverConnected = true;
    const streamHandler = new LlamaCppStreamHandler(response, emitter, reasoningAdapter, callTool, provider, suppressThinking);
    const { cleanText, toolCalls, reasoningContent } = await streamHandler.process();
    streamUsage = streamHandler.streamUsage;
    if (streamHandler.streamError) {
      const label = provider.name === "llamacpp" ? "llama.cpp" : provider.name === "gemini" ? "Gemini" : provider.name === "deepseek" ? "DeepSeek" : provider.name;
      logProviderError(`[llamacpp] ${label} streamed error: ${streamHandler.streamError}`);
      emitter.send({ type: "token", text: `⚠️ ${label} error: ${streamHandler.streamError}` });
      emitter.send({ type: "stream_end", text: streamHandler.streamError, usage: streamUsage });
      return streamHandler.streamError;
    }
    if (streamUsage.thinking_tokens === 0 && reasoningContent)
      streamUsage.thinking_tokens = estimateThinkingTokens(streamUsage.output_tokens, reasoningContent.length, cleanText.length);
    if (streamHandler.timings) {
      streamUsage.timings = streamHandler.timings;
      state.lastTimings = streamHandler.timings;
      logger.debug(`[llamacpp] timings model="${provider.model}" prompt_tps=${streamHandler.timings.prompt_per_second ?? "?"} gen_tps=${streamHandler.timings.predicted_per_second ?? "?"}`);
    }
    if (streamHandler.detectedThinking && !state.thinks) { state.thinks = true; logger.info(`[agent] thinking auto-detected for model="${provider.model}"`); }
    const knownToolNames = llamacppTools.map(t => t.function?.name).filter(Boolean);
    let corruptToolCall = false;
    const corruptNames = [];
    if (toolCalls.length) {
      for (const tc of toolCalls) {
        const recovered = recoverToolName(tc.name, knownToolNames);
        if (recovered && recovered !== tc.name) {
          logger.warn(`[agent] recovered corrupted tool name for model="${provider.model}": "${tc.name.slice(0, 120).replace(/\s+/g, " ")}" → "${recovered}"`);
          tc.name = recovered;
        } else if (!recovered) {
          corruptToolCall = true;
          corruptNames.push(String(tc.name ?? "").slice(0, 200).replace(/\s+/g, " "));
        }
      }
    }
    if (corruptToolCall) {
      emitter.send({ type: "retract" });
      if (leakRetries < 1) {
        leakRetries++;
        retryNudge = "Your previous reply issued a tool call whose name was wrapped in extra markup (for example \"<|channel>…<|tool_call>call:db_schema\"), so it matched no tool. Call the tool again using ONLY its plain name (e.g. \"db_schema\") with a normal JSON arguments object — no channel tags, no \"call:\" prefix.";
        logger.warn(`[agent] corrupted tool name from model="${provider.model}" — retrying with nudge: [${corruptNames.map(n => `"${n}"`).join(", ")}]`);
        logToolCallFailure({ model: provider.model, kind: "corrupt_name", persisted: false, detail: corruptNames.join(" | ") });
        continue;
      }
      logger.error(`[agent] corrupted tool name persisted after retry from model="${provider.model}": [${corruptNames.map(n => `"${n}"`).join(", ")}]`);
      logToolCallFailure({ model: provider.model, kind: "corrupt_name", persisted: true, detail: corruptNames.join(" | ") });
      return emitLeakFallback();
    }
    if (!cleanText.trim() && toolCalls.length === 0 && emptyRetries < 1) {
      emptyRetries++;
      forceSuppressThinking = true;
      retryNudge = "Your previous attempt ended without any answer or tool call. Respond now: either give the final answer directly, or call the appropriate tool. If the previous tool result reports a file validation or syntax failure, repair the existing file with edit_file using a targeted replacement, then run syntax_check before continuing. Do not claim success until the check passes. Do not think further.";
      if (streamHandler.thinkingTimedOut)
        logger.info(`[agent] runaway reasoning from model="${provider.model}" — cut off after thinking timeout, retrying with thinking suppressed`);
      else
        logger.info(`[agent] empty completion from model="${provider.model}" — retrying with thinking suppressed`);
      continue;
    }
    if (toolCalls.length === 0 && cleanText.trim() &&
        detectToolCallLeak(cleanText, knownToolNames) &&
        !extractTextToolCall(cleanText, messages, knownToolNames)) {
      emitter.send({ type: "retract" });
      if (leakRetries < 1) {
        leakRetries++;
        forceSuppressThinking = true;
        retryNudge = "Your previous reply printed a tool call as plain text (for example \"<execute_tool>\" or \"call(recall, …)\"). Writing that text does NOT run the tool and the user sees nothing happen. To use a tool you must issue a real tool/function call. Either issue the proper tool call now, or answer directly — do not write a fake tool call.";
        logger.warn(`[agent] tool-call leakage from model="${provider.model}" — retrying with thinking suppressed: ${cleanText.slice(0, 120).replace(/\s+/g, " ")}`);
        logToolCallFailure({ model: provider.model, kind: "leak", persisted: false, detail: cleanText });
        continue;
      }
      logger.error(`[agent] tool-call leakage persisted after retry from model="${provider.model}": ${cleanText.slice(0, 200).replace(/\s+/g, " ")}`);
      logToolCallFailure({ model: provider.model, kind: "leak", persisted: true, detail: cleanText });
      return emitLeakFallback();
    }
    if (toolCalls.length === 0 && cleanText.trim() && looksLikeSystemPromptEcho(cleanText, systemPrompt)) {
      emitter.send({ type: "retract" });
      if (echoRetries < 1) {
        echoRetries++;
        forceSuppressThinking = true;
        retryNudge = "Your previous reply repeated your own system instructions instead of answering. Do not describe, quote, or restate your instructions or persona — answer the user's actual question now, or issue the appropriate tool call.";
        logger.warn(`[agent] system-prompt echo from model="${provider.model}" — retrying with thinking suppressed`);
        logToolCallFailure({ model: provider.model, kind: "echo", persisted: false });
        continue;
      }
      logger.error(`[agent] system-prompt echo persisted after retry from model="${provider.model}"`);
      logToolCallFailure({ model: provider.model, kind: "echo", persisted: true });
      return emitLeakFallback();
    }
    const toolExecutor = new ToolExecutor(callTool, emitter, messages, knownToolNames, forceAnswerOnly);
    toolExecutor.streamUsage = streamUsage;
    if (state.thinks) { const r = await toolExecutor.executeThinkingResponse(cleanText, toolCalls, streamHandler, true, reasoningContent); if (r !== null) return r; }
    else { const r = await toolExecutor.executeNonThinkingResponse(cleanText, toolCalls, streamHandler, reasoningContent); if (r !== null) return r; }
    if (cancelled) { emitter.send({ type: "stream_end", text: "", usage: streamUsage }); return ""; }
    if (!forceAnswerOnly) {
      const repeats = countTrailingRepeatedToolCalls(messages);
      if (repeats >= TOOL_REPEAT_LIMIT) {
        logger.warn(`[agent] tool-repeat breaker: model="${provider.model}" issued the same tool call ${repeats}× in a row — forcing a tool-free answer for this turn`);
        emitter.send({ type: "tool_repeat_break", repeats, model: provider.model });
        forceAnswerOnly = true;
        answerOnlyNudge = TOOL_REPEAT_NUDGE;
      }
    }
    toolSteps++;
    if (!forceAnswerOnly && turnStepLimit > 0 && toolSteps >= turnStepLimit) {
      logger.warn(`[agent] turn step cap: model="${provider.model}" made ${toolSteps} tool-calling passes in one turn (limit ${turnStepLimit}) — forcing a tool-free answer`);
      emitter.send({ type: "tool_step_limit", steps: toolSteps, limit: turnStepLimit, model: provider.model });
      forceAnswerOnly = true;
      answerOnlyNudge = TURN_STEP_NUDGE;
    }
    continue;
  }
}
