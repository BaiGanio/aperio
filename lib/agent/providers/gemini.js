import { randomUUID } from "node:crypto";
import { trimByTokens, estimateTotalTokens, dropOrphanedToolResults, makeContextSignals, ctxPct, capToolResults } from "../../context/trim.js";
import { redactMessages } from "../../helpers/redactSecrets.js";
import logger from "../../helpers/logger.js";
import { zodToJsonSchema } from "../../providers/schema.js";
import { emitEmptyResponseFallback, findPriorToolResult, reuseNote, resolveTurnStepLimit, TURN_STEP_NUDGE } from "../../tools/executor.js";

const MAX_HISTORY = 20;
const zeroUsage = () => ({ input_tokens: 0, output_tokens: 0, thinking_tokens: 0 });
// Official Gemini API sentinel (ai.google.dev/gemini-api/docs/thought-signatures):
// on a functionCall part that has no real signature — either a parallel call the
// model didn't sign (only the last of several often gets one), or tool_use history
// carried over from a pre-fix run or a different provider entirely — this literal
// string tells the API to skip signature validation for that part instead of 400ing
// with "Function call ... is missing a thought_signature". Real signatures always win.
const SKIP_THOUGHT_SIGNATURE = "skip_thought_signature_validator";

function contentToParts(content, toolNames = {}) {
  if (typeof content === "string") return [{ text: content }];
  if (!Array.isArray(content)) return [{ text: String(content) }];
  return content.flatMap(b => {
    if (b.type === "text" && b.text) return [{ text: b.text }];
    if (b.type === "tool_use") {
      return [{
        functionCall: { name: b.name, args: b.input },
        thoughtSignature: b.thoughtSignature || SKIP_THOUGHT_SIGNATURE,
      }];
    }
    if (b.type === "tool_result") {
      const toolName = toolNames[b.tool_use_id] || b.tool_use_id;
      if (Array.isArray(b.content)) {
        const textPart = b.content.find(c => c.type === "text")?.text ?? "";
        const imgParts = b.content.filter(c => c.type === "image").map(c => ({ inlineData: { mimeType: c.source.media_type, data: c.source.data } }));
        return [{ functionResponse: { name: toolName, response: { result: textPart || "Image provided" } } }, ...imgParts];
      }
      return [{ functionResponse: { name: toolName, response: { result: b.content } } }];
    }
    if (b.type === "image") return [{ inlineData: { mimeType: b.source.media_type, data: b.source.data } }];
    return [];
  });
}

function toGeminiHistory(messages) {
  const toolNames = {};
  for (const m of messages) {
    if (m.role === "assistant" && Array.isArray(m.content)) {
      for (const b of m.content) { if (b.type === "tool_use") toolNames[b.id] = b.name; }
    }
  }
  return messages.map(m => {
    const parts = contentToParts(m.content, toolNames);
    // The SDK's own types list "function" as a valid role for functionResponse
    // parts, but newer backends (confirmed on gemini-3.5-flash-lite) reject it
    // outright — "Role 'function' is not supported" — and expect the response
    // to travel under role "user" instead, same as a normal turn.
    const role = m.role === "assistant" ? "model" : "user";
    return { role, parts };
  });
}

export async function runGeminiLoop(messages, emitter, opts = {}, getAbort = () => null, setAbort = () => {}, ctx) {
  const { provider, callTool, getSystemPrompt, getGeminiTools, prepareModelContext, state } = ctx;
  let tokenHWM = 0;
  let streamUsage = zeroUsage();
  const ctxSignals = makeContextSignals();
  const thinkingBudget = parseInt(process.env.GEMINI_THINKING_BUDGET ?? "0", 10) || 0;
  if (thinkingBudget > 0 && state) state.thinks = true;
  let cancelled = false;
  let forceAnswerOnly = false;
  let toolSteps = 0;
  const turnStepLimit = resolveTurnStepLimit();
  while (true) {
    tokenHWM = Math.max(tokenHWM, streamUsage.input_tokens);
    streamUsage = zeroUsage();
    if (cancelled || getAbort()?.signal?.aborted) { emitter.send({ type: "stream_end", text: "", usage: streamUsage }); return ""; }
    const controller = new AbortController();
    controller.signal.addEventListener("abort", () => { cancelled = true; });
    setAbort(controller);
    let trimmed, systemPrompt, geminiTools;
    if (prepareModelContext) {
      const prepared = await prepareModelContext({
        messages,
        observedInputTokens: tokenHWM,
        lang: opts.lang,
        extraSystem: opts.extraSystem,
        providerLabel: "gemini",
        userTextRole: "any",
      });
      trimmed = prepared.messages;
      systemPrompt = prepared.systemPrompt;
      geminiTools = [{
        functionDeclarations: prepared.tools.map(tool => ({
          name: tool.name,
          description: tool.description,
          parameters: zodToJsonSchema(tool.inputSchema, { forGemini: true }),
        })),
      }];
    } else {
      const capped = capToolResults(messages, provider.contextWindow);
      const hwm = tokenHWM > 0 ? tokenHWM : estimateTotalTokens(capped);
      const pct = ctxPct(hwm, provider.contextWindow);
      ctxSignals.emit(emitter, hwm, provider.contextWindow);
      const { messages: raw, dropped } = trimByTokens(capped, hwm, provider.contextWindow);
      if (dropped > 0) { logger.info(`[agent] gemini context trimmed: dropped ${dropped} messages at ${pct}% pressure`); emitter.send({ type: "context_trimmed", dropped, pct }); }
      const safe = dropped === 0 && raw.length > MAX_HISTORY ? [raw[0], ...raw.slice(-(MAX_HISTORY - 1))] : raw;
      trimmed = dropOrphanedToolResults(safe);
      const lastTextMsg = [...trimmed].reverse().find(m =>
        typeof m.content === "string" || (Array.isArray(m.content) && m.content.some(b => b.type === "text"))
      );
      const lastUserText = typeof lastTextMsg?.content === "string" ? lastTextMsg.content : lastTextMsg?.content?.find?.(b => b.type === "text")?.text ?? "";
      systemPrompt = getSystemPrompt(lastUserText, opts.lang, opts.extraSystem, trimmed);
      geminiTools = getGeminiTools(lastUserText, trimmed);
    }
    if (cancelled) { emitter.send({ type: "stream_end", text: "", usage: streamUsage }); return ""; }
    const lastMsg = trimmed[trimmed.length - 1];

    const history = toGeminiHistory(redactMessages(trimmed.slice(0, -1)));
    const redactedLast = redactMessages([lastMsg])[0];
    const currentParts = contentToParts(redactedLast?.content ?? "", buildToolNameMap(trimmed));

    const geminiModel = provider.client.getGenerativeModel({
      model: provider.model,
      systemInstruction: forceAnswerOnly ? `${systemPrompt}\n\n${TURN_STEP_NUDGE}` : systemPrompt,
      generationConfig: thinkingBudget > 0 ? { thinkingConfig: { thinkingBudget, includeThoughts: true } } : {},
      ...(opts.noTools || forceAnswerOnly ? {} : { tools: geminiTools }),
    });

    const allContents = [...history, { role: "user", parts: currentParts }];

    let result;
    try {
      result = await geminiModel.generateContentStream({ contents: allContents }, { signal: controller.signal });
    } catch (e) {
      if (controller.signal.aborted) { emitter.send({ type: "stream_end", text: "", usage: streamUsage }); return ""; }
      const msg = e.message ?? String(e);
      logger.error(`[gemini] generateContentStream failed: ${msg}`, { model: provider.model });
      emitter.send({ type: "stream_start" }); emitter.send({ type: "token", text: "⚠️ Gemini error: " + msg }); emitter.send({ type: "stream_end", text: msg, usage: streamUsage });
      return msg;
    }

    try { result.response?.catch?.(() => {}); } catch { /* accessing .response itself threw; nothing to prime */ }

    emitter.send({ type: "stream_start" });
    let fullText = "";
    let reasoningOpen = false;
    const rawFunctionCallSignatures = [];
    try {
      for await (const chunk of result.stream) {
        const parts = chunk.candidates?.[0]?.content?.parts ?? [];
        for (const p of parts) {
          if (p.thought) {
            if (!reasoningOpen) { reasoningOpen = true; emitter.send({ type: "reasoning_start" }); }
            if (p.text) emitter.send({ type: "reasoning_token", text: p.text });
            continue;
          }
          if (reasoningOpen) { emitter.send({ type: "reasoning_done" }); reasoningOpen = false; }
          if (p.functionCall) rawFunctionCallSignatures.push(p.thoughtSignature);
          if (p.text) { fullText += p.text; emitter.send({ type: "token", text: p.text }); }
        }
      }
      if (reasoningOpen) { emitter.send({ type: "reasoning_done" }); reasoningOpen = false; }
    } catch (e) {
      if (controller.signal.aborted) { emitter.send({ type: "stream_end", text: "", usage: streamUsage }); return ""; }
      const msg = e.message ?? String(e);
      logger.error(`[gemini] stream read failed: ${msg}`, { model: provider.model });
      emitter.send({ type: "token", text: "⚠️ Gemini error: " + msg }); emitter.send({ type: "stream_end", text: fullText || msg, usage: streamUsage });
      return msg;
    }

    let response;
    try { response = await result.response; } catch (e) {
      if (controller.signal.aborted) { emitter.send({ type: "stream_end", text: "", usage: streamUsage }); return ""; }
      const msg = e.message ?? String(e);
      logger.error(`[gemini] result.response failed: ${msg}`, { model: provider.model });
      emitter.send({ type: "stream_end", text: fullText || msg, usage: streamUsage }); return msg;
    }

    const thinkTok = response.usageMetadata?.thoughtsTokenCount ?? 0;
    streamUsage = {
      input_tokens: response.usageMetadata?.promptTokenCount ?? 0,
      output_tokens: (response.usageMetadata?.candidatesTokenCount ?? 0) + thinkTok,
      thinking_tokens: thinkTok,
    };

    const functionCalls = response.functionCalls() ?? [];
    if (functionCalls.length > 0) {
      emitter.send({ type: "stream_end", text: fullText, usage: streamUsage });
      const callIds = functionCalls.map(fc => `${fc.name}_${randomUUID()}`);
      const cachedByIdx = functionCalls.map(fc => findPriorToolResult(messages, fc.name, fc.args));
      messages.push({
        role: "assistant",
        content: functionCalls.map((fc, i) => ({
          type: "tool_use", id: callIds[i], name: fc.name, input: fc.args,
          ...(rawFunctionCallSignatures[i] ? { thoughtSignature: rawFunctionCallSignatures[i] } : {}),
        })),
      });
      const toolResults = [];
      for (let i = 0; i < functionCalls.length; i++) {
        const fc = functionCalls[i];
        emitter.send({ type: "tool", name: fc.name });
        const cached = cachedByIdx[i];
        let toolResult;
        if (cached != null) {
          logger.warn(`[gemini] duplicate tool call "${fc.name}" (identical args, same turn) — reusing prior result, not re-executing`);
          toolResult = reuseNote(fc.name, cached);
        } else {
          toolResult = await callTool(fc.name, fc.args);
        }
        toolResults.push({ type: "tool_result", tool_use_id: callIds[i], content: toolResult });
      }
      messages.push({ role: "user", content: toolResults });
      if (emitter._confirmPending) { delete emitter._confirmPending; return ""; }
      if (cancelled) { emitter.send({ type: "stream_end", text: "", usage: streamUsage }); return ""; }
      toolSteps++;
      if (!forceAnswerOnly && turnStepLimit > 0 && toolSteps >= turnStepLimit) {
        logger.warn(`[gemini] turn step cap: model="${provider.model}" made ${toolSteps} tool-calling passes in one turn (limit ${turnStepLimit}) — forcing a tool-free answer`);
        emitter.send({ type: "tool_step_limit", steps: toolSteps, limit: turnStepLimit, model: provider.model });
        forceAnswerOnly = true;
      }
      continue;
    }

    if (!fullText.trim()) return emitEmptyResponseFallback(emitter, messages, streamUsage);

    emitter.send({ type: "stream_end", text: fullText, usage: streamUsage });
    messages.push({ role: "assistant", content: fullText });
    return fullText;
  }
}

function buildToolNameMap(messages) {
  const map = {};
  for (const m of messages) {
    if (m.role === "assistant" && Array.isArray(m.content)) {
      for (const b of m.content) { if (b.type === "tool_use") map[b.id] = b.name; }
    }
  }
  return map;
}
