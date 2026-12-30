import { validateOutputSafe } from "../../helpers/validateOutput.js";
import { redactMessages } from "../../helpers/redactSecrets.js";
import logger from "../../helpers/logger.js";
import { estimateTokens } from "../../memory/tokenCount.js";
import { emitEmptyResponseFallback, findPriorToolResult, refuseCutCall } from "../../tools/executor.js";
import { endTextStream, isCompleteArgs } from "../../tools/cut-off.js";
import { createTurn } from "./turn-kit.js";

const zeroCacheUsage = () => ({
  input_tokens: 0, output_tokens: 0, thinking_tokens: 0,
  cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
});

// #290 — prompt-cache breakpoints. Anthropic renders a request as
// tools → system → messages and caches by exact-prefix match, so:
//   • a breakpoint on the system block caches the tool schemas *and* the
//     system prompt together (tools sit in front of it);
//   • a second one on the most recent markable message block extends the
//     cached span over the conversation so far.
// Two of the four breakpoints a request may carry. The reliable win is the
// tool-use loop below — tools, system prompt and the growing history are
// re-sent on every iteration of the same turn and that prefix is byte-identical
// each time. Across turns it also hits whenever the turn resolves the same
// skills/tools (the tool list renders first, so a different tool set
// invalidates everything behind it no matter where the breakpoints are).
const CACHE_BREAKPOINT = { type: "ephemeral" };
// Block types Anthropic accepts `cache_control` on. Deliberately excludes
// thinking/redacted_thinking — the last block is a user turn in practice, and
// a marker on a block the API doesn't allow it on is a 400 for the whole turn.
const CACHEABLE_BLOCKS = new Set(["text", "image", "tool_use", "tool_result", "document"]);

function withSystemBreakpoint(systemPrompt) {
  if (typeof systemPrompt !== "string" || !systemPrompt.trim()) return systemPrompt;
  return [{ type: "text", text: systemPrompt, cache_control: CACHE_BREAKPOINT }];
}

// How far back to look for a message that can carry the breakpoint. The last
// message is a tool_result turn (block array — markable) throughout the
// tool-use loop; in a plain chat it's the user's new line, which arrives as a
// bare string, so we fall back to the assistant turn behind it and let that
// one line trail outside the cached span.
const BREAKPOINT_LOOKBACK = 2;

// Copy-on-write: the marked message is a fresh object so the persistent
// `messages` history never grows a cache_control field.
//
// Only ever *adds* a `cache_control` key — never reshapes content. Converting a
// string content to a text block to hold the marker would make that message's
// wire shape differ between the request that marks it and the next one (where
// the marker has moved on), and only Anthropic can say whether the two
// normalize to the same cached bytes. `cache_control` itself is a marker rather
// than content, so a moving breakpoint over unchanged blocks is the documented
// multi-turn pattern and keeps earlier entries readable.
function withMessageBreakpoint(msgs) {
  const floor = Math.max(0, msgs.length - BREAKPOINT_LOOKBACK);
  for (let m = msgs.length - 1; m >= floor; m--) {
    const msg = msgs[m];
    if (!Array.isArray(msg?.content) || msg.content.length === 0) continue;
    const i = msg.content.length - 1;
    if (!CACHEABLE_BLOCKS.has(msg.content[i]?.type)) continue;
    const content = [...msg.content];
    content[i] = { ...content[i], cache_control: CACHE_BREAKPOINT };
    return [...msgs.slice(0, m), { ...msg, content }, ...msgs.slice(m + 1)];
  }
  return msgs;
}

const CUT_STOP_REASONS = new Set(["max_tokens", "model_context_window_exceeded"]);

function addNoteToLastToolResult(messages, note) {
  const result = messages.at(-1).content.at(-1);
  result.content = Array.isArray(result.content)
    ? [...result.content, { type: "text", text: note }]
    : `${result.content}\n\n${note}`;
}

export async function runAnthropicLoop(messages, emitter, opts = {}, getAbort = () => null, setAbort = () => {}, ctx) {
  const { provider, callTool, getSystemPrompt, getAnthropicTools, prepareModelContext, observeInputTokens, state } = ctx;
  const thinkingBudget = parseInt(process.env.ANTHROPIC_THINKING_BUDGET ?? "0", 10) || 0;
  if (thinkingBudget > 0 && state) state.thinks = true;
  const turn = createTurn({ emitter, getAbort, setAbort, provider, label: "anthropic", makeUsage: zeroCacheUsage });
  while (true) {
    if (!turn.beginPass()) return turn.endEmpty();
    let trimmed, systemPrompt, tools;
    if (prepareModelContext) {
      const prepared = await prepareModelContext({
        messages,
        observedInputTokens: turn.tokenHWM,
        lang: opts.lang,
        extraSystem: opts.extraSystem,
        providerLabel: "anthropic",
      });
      trimmed = prepared.messages;
      systemPrompt = prepared.systemPrompt;
      tools = prepared.tools.map(tool => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema,
      }));
    } else {
      ({ messages: trimmed, systemPrompt, tools } = await turn.prepareFallback(messages, { opts, getSystemPrompt, getTools: getAnthropicTools }));
    }
    if (turn.cancelled) return turn.endEmpty();
    let fullText = "", toolUses = [], currentToolUse = null, currentThinkingBlock = null, inputJson = "", lastToolJson = "", stopReason = null, contentBlocks = [];
    let realThinkingTokens = null;
    let uncachedInput = 0, cacheRead = 0, cacheCreated = 0;
    const applyPromptUsage = (u = {}) => {
      if (u.input_tokens != null) uncachedInput = u.input_tokens;
      if (u.cache_read_input_tokens != null) cacheRead = u.cache_read_input_tokens;
      if (u.cache_creation_input_tokens != null) cacheCreated = u.cache_creation_input_tokens;
      turn.usage.input_tokens = uncachedInput + cacheRead + cacheCreated;
      turn.usage.cache_read_input_tokens = cacheRead;
      turn.usage.cache_creation_input_tokens = cacheCreated;
    };
    let stream;
    try {
      const maxTokens = thinkingBudget > 0 ? thinkingBudget + 8192 : 8192;
      stream = provider.client.messages.stream({
        model: provider.model, max_tokens: maxTokens,
        system: withSystemBreakpoint(systemPrompt), ...(tools ? { tools } : {}),
        ...((turn.forceAnswerOnly || opts.noTools) && tools?.length ? { tool_choice: { type: "none" } } : {}),
        messages: withMessageBreakpoint(redactMessages(trimmed)),
        ...(thinkingBudget > 0 ? { thinking: { type: "enabled", budget_tokens: thinkingBudget } } : {}),
      }, { signal: turn.controller.signal });
    } catch (e) {
      if (turn.controller.signal.aborted) return turn.endEmpty();
      const errorMsg = e.message ?? String(e);
      logger.error("[anthropic] failed to open stream:", e);
      return turn.emitError(errorMsg);
    }
    emitter.send({ type: "stream_start" });
    try {
      for await (const event of stream) {
        if (event.type === "content_block_start") {
          if (event.content_block.type === "text") contentBlocks.push({ type: "text", text: "" });
          else if (event.content_block.type === "thinking") {
            currentThinkingBlock = { type: "thinking", thinking: "", signature: "" };
            contentBlocks.push(currentThinkingBlock);
            emitter.send({ type: "reasoning_start" });
          }
          else if (event.content_block.type === "redacted_thinking") {
            currentThinkingBlock = { type: "redacted_thinking", data: event.content_block.data };
            contentBlocks.push(currentThinkingBlock);
            emitter.send({ type: "reasoning_start" });
          }
          else if (event.content_block.type === "tool_use") {
            currentToolUse = { type: "tool_use", id: event.content_block.id, name: event.content_block.name, input: {} };
            inputJson = ""; contentBlocks.push(currentToolUse); emitter.send({ type: "tool", name: event.content_block.name });
          }
        }
        if (event.type === "content_block_delta") {
          if (event.delta.type === "text_delta") { fullText += event.delta.text; emitter.send({ type: "token", text: event.delta.text }); const last = contentBlocks[contentBlocks.length - 1]; if (last?.type === "text") last.text += event.delta.text; }
          else if (event.delta.type === "input_json_delta") inputJson += event.delta.partial_json;
          else if (event.delta.type === "thinking_delta") {
            if (currentThinkingBlock?.type === "thinking") currentThinkingBlock.thinking += event.delta.thinking;
            if (event.delta.thinking) emitter.send({ type: "reasoning_token", text: event.delta.thinking });
          }
          else if (event.delta.type === "signature_delta") {
            if (currentThinkingBlock?.type === "thinking") currentThinkingBlock.signature += event.delta.signature;
          }
        }
        if (event.type === "content_block_stop") {
          if (currentToolUse) { try { currentToolUse.input = JSON.parse(inputJson || "{}"); } catch {} toolUses.push(currentToolUse); lastToolJson = inputJson; currentToolUse = null; inputJson = ""; }
          else if (currentThinkingBlock) { emitter.send({ type: "reasoning_done" }); currentThinkingBlock = null; }
        }
        if (event.type === "message_start") {
          turn.usage.output_tokens = event.message.usage.output_tokens ?? 0;
          applyPromptUsage(event.message.usage);
          if (event.message.usage.output_tokens_details) realThinkingTokens = event.message.usage.output_tokens_details.thinking_tokens ?? 0;
        }
        if (event.type === "message_delta") {
          stopReason = event.delta.stop_reason;
          if (event.usage) {
            turn.usage.output_tokens = event.usage.output_tokens ?? turn.usage.output_tokens;
            applyPromptUsage(event.usage);
            if (event.usage.output_tokens_details) realThinkingTokens = event.usage.output_tokens_details.thinking_tokens ?? 0;
          }
        }
      }
    } catch (e) {
      if (turn.controller.signal.aborted) return turn.endEmpty();
      const errorMsg = e.message ?? String(e);
      logger.error("[anthropic] stream error:", e);
      return turn.emitError(errorMsg, { started: true });
    }
    const cutOff = CUT_STOP_REASONS.has(stopReason);
    if (cutOff && currentToolUse) { toolUses.push(currentToolUse); lastToolJson = inputJson; }
    if (cacheRead > 0 || cacheCreated > 0) {
      logger.info(`[anthropic] cache: read=${cacheRead} created=${cacheCreated} uncached=${uncachedInput}`);
    }
    if (!turn.forceAnswerOnly) observeInputTokens?.(turn.usage.input_tokens);
    const validatedText = validateOutputSafe(fullText, "anthropic");
    turn.usage.thinking_tokens = realThinkingTokens != null
      ? realThinkingTokens
      : Math.max(0, turn.usage.output_tokens - estimateTokens(validatedText));
    const textBlock = contentBlocks.find(b => b.type === "text");
    if (textBlock) textBlock.text = validatedText;

    if (opts.noTools || turn.forceAnswerOnly) {
      toolUses = [];
      contentBlocks = contentBlocks.filter(block => block.type !== "tool_use");
    }
    if ((stopReason === "tool_use" || cutOff) && toolUses.length > 0) {
      const cutTool = cutOff && !isCompleteArgs(lastToolJson) ? toolUses.at(-1) : null;
      const refused = cutTool && refuseCutCall(cutTool.name, lastToolJson);
      if (cutTool) cutTool.input = refused.input;
      emitter.send({ type: "stream_end", text: validatedText, usage: turn.usage });
      const calls = toolUses.map(tool => ({ id: tool.id, name: tool.name, input: tool.input, ...(tool === cutTool ? { refusal: refused.refusal } : { cached: findPriorToolResult(messages, tool.name, tool.input) }) }));
      messages.push({ role: "assistant", content: contentBlocks });
      messages.push({ role: "user", content: await turn.runToolCalls(calls, callTool) });
      const stop = turn.afterToolPass(messages, { cutCall: !!cutTool });
      if (stop !== null) return stop;
      if (turn.forceAnswerOnly) addNoteToLastToolResult(messages, turn.answerOnlyNudge);
      continue;
    }

    const note = turn.cutNote(cutOff);
    if (!validatedText.trim()) return emitEmptyResponseFallback(emitter, messages, turn.usage, note ? { text: note } : {});

    endTextStream(emitter, { text: validatedText, usage: turn.usage, note });
    messages.push({ role: "assistant", content: contentBlocks });
    return validatedText;
  }
}
