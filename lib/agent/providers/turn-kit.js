import logger from "../../helpers/logger.js";
import { thinkingControl } from "../../providers/thinking-control.js";
import { PLAN_FOLLOW_NUDGE } from "../plan-block.js";
import { prepareProviderRequest } from "../turn-budget.js";
import {
  ToolExecutor,
  consumeConfirmPending,
  countTrailingRepeatedToolCalls,
  reuseNote,
  resolveTurnStepLimit,
  zeroUsage,
  TOOL_REPEAT_LIMIT,
  TOOL_REPEAT_NUDGE,
  TURN_STEP_NUDGE,
} from "../../tools/executor.js";
import { CUT_CALL_LIMIT, CUT_CALL_NUDGE, cutOffNote } from "../../tools/cut-off.js";

export function adoptThinking({ state, provider, emitter }) {
  if (state.thinks) return;
  state.thinks = true;
  logger.info(`[agent] thinking detected for model="${provider.model}"`);
  emitter.send({ type: "provider", name: provider.name, model: provider.model, thinks: true, thinking: thinkingControl(provider, true) });
}

const NOT_RUN = "❌ Not run: the user stopped this turn.";

export function createTurn({ emitter, getAbort, setAbort, provider, label, makeUsage = zeroUsage }) {
  const stepLimit = resolveTurnStepLimit();
  const turn = {
    tokenHWM: 0,
    usage: makeUsage(),
    cancelled: false,
    controller: null,
    forceAnswerOnly: false,
    answerOnlyNudge: TOOL_REPEAT_NUDGE,
    planNudge: "",
    planFollowed: false,
    toolSteps: 0,
    cutCalls: 0,

    beginPass() {
      turn.tokenHWM = Math.max(turn.tokenHWM, turn.usage.input_tokens);
      turn.usage = makeUsage();
      if (turn.cancelled || getAbort()?.signal?.aborted) return false;
      const controller = new AbortController();
      controller.signal.addEventListener("abort", () => { turn.cancelled = true; });
      setAbort(controller);
      turn.controller = controller;
      return true;
    },

    endEmpty() {
      emitter.send({ type: "stream_end", text: "", usage: turn.usage });
      return "";
    },

    emitError(message, { prefix = "⚠️ ", started = false, endText = message } = {}) {
      if (!started) emitter.send({ type: "stream_start" });
      emitter.send({ type: "token", text: prefix + message });
      emitter.send({ type: "stream_end", text: endText, usage: turn.usage, failed: true });
      return message;
    },

    requestFailed(e, { what = "request", timeoutMs, started = false, logError = (msg) => logger.error(msg, { model: provider.model }) } = {}) {
      if (e.name === "AbortError" && !e.isTimeout) return turn.endEmpty();
      const message = e.isTimeout ? "Request timeout" : e.message;
      if (e.isTimeout) logger.warn(`[${label}] ${what} timed out after ${timeoutMs / 1000}s`, { model: provider.model });
      else logError(`[${label}] ${what} failed: ${message}`);
      return turn.emitError(message, { started });
    },

    prepareFallback(messages, { opts, getSystemPrompt, getTools, ...extra }) {
      return prepareProviderRequest(messages, {
        provider, emitter, logger, label, ...extra,
        build: (userText, history) => ({
          systemPrompt: getSystemPrompt(userText, opts.lang, opts.extraSystem, history),
          tools: getTools(userText, history),
        }),
      });
    },

    cutNote(cutOff) {
      return cutOff ? cutOffNote(turn.usage, provider.contextWindow) : null;
    },

    unlessStopped(callTool) {
      return async (name, input) => turn.cancelled ? NOT_RUN : callTool(name, input);
    },

    async readStream(streamHandler, { vendor, logError = (msg) => logger.error(msg) }) {
      let reply = null;
      try {
        reply = await streamHandler.process();
      } catch (e) {
        if (!turn.cancelled) throw e;
      }
      turn.usage = streamHandler.streamUsage;
      if (turn.cancelled) return { ended: turn.endEmpty() };
      if (!streamHandler.streamError) return { reply };
      logError(`[${label}] ${vendor} streamed error: ${streamHandler.streamError}`);
      return { ended: turn.emitError(streamHandler.streamError, { prefix: `⚠️ ${vendor} error: `, started: true }) };
    },

    async runToolCalls(calls, callTool, { announce = false } = {}) {
      const results = [];
      const runTool = turn.unlessStopped(callTool);
      for (const { id, name, input, cached, refusal } of calls) {
        if (announce) emitter.send({ type: "tool", name });
        let content;
        if (refusal) {
          content = refusal;
        } else if (cached != null) {
          logger.warn(`[${label}] duplicate tool call "${name}" (identical args, same turn) — reusing prior result, not re-executing`);
          content = reuseNote(name, cached);
        } else {
          content = await runTool(name, input);
        }
        results.push({ type: "tool_result", tool_use_id: id, content });
      }
      return results;
    },

    async finishOpenAIPass({ callTool, messages, toolNames, thinks, cleanText, toolCalls, streamHandler, reasoningContent }) {
      const executor = new ToolExecutor(turn.unlessStopped(callTool), emitter, messages, toolNames, turn.forceAnswerOnly);
      executor.streamUsage = turn.usage;
      executor.allowPlanOnly = !turn.planFollowed;
      executor.cutNote = turn.cutNote(streamHandler.cutOff);
      const reply = thinks
        ? await executor.executeThinkingResponse(cleanText, toolCalls, streamHandler, true, reasoningContent)
        : await executor.executeNonThinkingResponse(cleanText, toolCalls, streamHandler, reasoningContent);
      if (executor.planOnly) {
        turn.planFollowed = true;
        turn.planNudge = PLAN_FOLLOW_NUDGE;
      }
      if (reply !== null) return reply;
      return turn.afterToolPass(messages, { cutCall: executor.cutCall });
    },

    afterToolPass(messages, { cutCall = false } = {}) {
      if (consumeConfirmPending(emitter)) return "";
      if (turn.cancelled) return turn.endEmpty();
      if (cutCall && ++turn.cutCalls >= CUT_CALL_LIMIT && !turn.forceAnswerOnly) {
        logger.warn(`[${label}] model="${provider.model}" had ${turn.cutCalls} cut-off tool calls in one turn — forcing a tool-free answer`);
        turn.forceAnswerOnly = true;
        turn.answerOnlyNudge = CUT_CALL_NUDGE;
      }
      if (!turn.forceAnswerOnly) {
        const repeats = countTrailingRepeatedToolCalls(messages);
        if (repeats >= TOOL_REPEAT_LIMIT) {
          logger.warn(`[${label}] tool-repeat breaker: model="${provider.model}" issued the same tool call ${repeats}× in a row — forcing a tool-free answer for this turn`);
          emitter.send({ type: "tool_repeat_break", repeats, model: provider.model });
          turn.forceAnswerOnly = true;
          turn.answerOnlyNudge = TOOL_REPEAT_NUDGE;
        }
      }
      turn.toolSteps++;
      if (!turn.forceAnswerOnly && stepLimit > 0 && turn.toolSteps >= stepLimit) {
        logger.warn(`[${label}] turn step cap: model="${provider.model}" made ${turn.toolSteps} tool-calling passes in one turn (limit ${stepLimit}) — forcing a tool-free answer`);
        emitter.send({ type: "tool_step_limit", steps: turn.toolSteps, limit: stepLimit, model: provider.model });
        turn.forceAnswerOnly = true;
        turn.answerOnlyNudge = TURN_STEP_NUDGE;
      }
      return null;
    },
  };
  return turn;
}
