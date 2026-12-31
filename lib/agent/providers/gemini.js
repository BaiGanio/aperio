import { randomUUID } from "node:crypto";
import { redactMessages } from "../../helpers/redactSecrets.js";
import logger from "../../helpers/logger.js";
import { zodToJsonSchema } from "../../providers/schema.js";
import { emitEmptyResponseFallback, findPriorToolResult, refuseCutCall } from "../../tools/executor.js";
import { endTextStream } from "../../tools/cut-off.js";
import { createTurn } from "./turn-kit.js";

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

const BLOCKED_FINISH_REASONS = new Set(["SAFETY", "RECITATION", "LANGUAGE", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII"]);

function blockedReason(chunk) {
  const finishReason = chunk.candidates?.[0]?.finishReason;
  return BLOCKED_FINISH_REASONS.has(finishReason) ? finishReason : chunk.promptFeedback?.blockReason ?? null;
}

export async function runGeminiLoop(messages, emitter, opts = {}, getAbort = () => null, setAbort = () => {}, ctx) {
  const { provider, callTool, getSystemPrompt, getGeminiTools, prepareModelContext, observeInputTokens, state } = ctx;
  const thinkingBudget = parseInt(process.env.GEMINI_THINKING_BUDGET ?? "0", 10) || 0;
  if (thinkingBudget > 0 && state) state.thinks = true;
  const turn = createTurn({ emitter, getAbort, setAbort, provider, label: "gemini" });
  while (true) {
    if (!turn.beginPass()) return turn.endEmpty();
    let trimmed, systemPrompt, geminiTools;
    if (prepareModelContext) {
      const prepared = await prepareModelContext({
        messages,
        observedInputTokens: turn.tokenHWM,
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
      ({ messages: trimmed, systemPrompt, tools: geminiTools } = await turn.prepareFallback(messages, { opts, getSystemPrompt, getTools: getGeminiTools, userTextRole: "any" }));
    }
    if (turn.cancelled) return turn.endEmpty();
    const lastMsg = trimmed[trimmed.length - 1];

    const history = toGeminiHistory(redactMessages(trimmed.slice(0, -1)));
    const redactedLast = redactMessages([lastMsg])[0];
    const currentParts = contentToParts(redactedLast?.content ?? "", buildToolNameMap(trimmed));

    const geminiModel = provider.client.getGenerativeModel({
      model: provider.model,
      systemInstruction: turn.forceAnswerOnly ? `${systemPrompt}\n\n${turn.answerOnlyNudge}` : systemPrompt,
      generationConfig: thinkingBudget > 0 ? { thinkingConfig: { thinkingBudget, includeThoughts: true } } : {},
      ...(opts.noTools || turn.forceAnswerOnly ? {} : { tools: geminiTools }),
    });

    const allContents = [...history, { role: "user", parts: currentParts }];

    let result;
    try {
      result = await geminiModel.generateContentStream({ contents: allContents }, { signal: turn.controller.signal });
    } catch (e) {
      if (turn.controller.signal.aborted) return turn.endEmpty();
      const msg = e.message ?? String(e);
      logger.error(`[gemini] generateContentStream failed: ${msg}`, { model: provider.model });
      return turn.emitError(msg, { prefix: "⚠️ Gemini error: " });
    }

    try { result.response?.catch?.(() => {}); } catch { }

    emitter.send({ type: "stream_start" });
    let fullText = "";
    let reasoningOpen = false;
    let cutOff = false;
    let blocked = null;
    const rawFunctionCallSignatures = [];
    try {
      for await (const chunk of result.stream) {
        if (chunk.candidates?.[0]?.finishReason === "MAX_TOKENS") cutOff = true;
        blocked = blockedReason(chunk) ?? blocked;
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
      if (turn.controller.signal.aborted) return turn.endEmpty();
      const msg = e.message ?? String(e);
      logger.error(`[gemini] stream read failed: ${msg}`, { model: provider.model });
      return turn.emitError(msg, { prefix: "⚠️ Gemini error: ", started: true, endText: fullText || msg });
    }

    if (blocked) {
      const msg = `Gemini stopped this answer. Reason: ${blocked}`;
      logger.warn(`[gemini] answer blocked: ${blocked}`, { model: provider.model });
      const gap = fullText ? "\n\n" : "";
      return turn.emitError(msg, { prefix: `${gap}⚠️ `, started: true, endText: `${fullText}${gap}⚠️ ${msg}` });
    }

    let response, functionCalls;
    try {
      response = await result.response;
      functionCalls = opts.noTools || turn.forceAnswerOnly ? [] : response.functionCalls() ?? [];
    } catch (e) {
      if (turn.controller.signal.aborted) return turn.endEmpty();
      const msg = e.message ?? String(e);
      logger.error(`[gemini] result.response failed: ${msg}`, { model: provider.model });
      emitter.send({ type: "stream_end", text: fullText || msg, usage: turn.usage, failed: true }); return msg;
    }

    const thinkTok = response.usageMetadata?.thoughtsTokenCount ?? 0;
    turn.usage = {
      input_tokens: response.usageMetadata?.promptTokenCount ?? 0,
      output_tokens: (response.usageMetadata?.candidatesTokenCount ?? 0) + thinkTok,
      thinking_tokens: thinkTok,
    };
    if (!(opts.noTools || turn.forceAnswerOnly)) observeInputTokens?.(turn.usage.input_tokens);

    if (functionCalls.length > 0) {
      const cutCall = cutOff && !Object.keys(functionCalls.at(-1).args ?? {}).length;
      const refused = cutCall ? refuseCutCall(functionCalls.at(-1).name, "") : null;
      emitter.send({ type: "stream_end", text: fullText, usage: turn.usage });
      const callIds = functionCalls.map(fc => `${fc.name}_${randomUUID()}`);
      const calls = functionCalls.map((fc, i) => refused && i === functionCalls.length - 1
        ? { id: callIds[i], name: fc.name, ...refused }
        : { id: callIds[i], name: fc.name, input: fc.args, cached: findPriorToolResult(messages, fc.name, fc.args) });
      messages.push({
        role: "assistant",
        content: functionCalls.map((fc, i) => ({
          type: "tool_use", id: callIds[i], name: fc.name, input: calls[i].input,
          ...(rawFunctionCallSignatures[i] ? { thoughtSignature: rawFunctionCallSignatures[i] } : {}),
        })),
      });
      messages.push({ role: "user", content: await turn.runToolCalls(calls, callTool, { announce: true }) });
      const stop = turn.afterToolPass(messages, { cutCall });
      if (stop !== null) return stop;
      continue;
    }

    const note = turn.cutNote(cutOff);
    if (!fullText.trim()) return emitEmptyResponseFallback(emitter, messages, turn.usage, note ? { text: note } : {});

    endTextStream(emitter, { text: fullText, usage: turn.usage, note });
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
