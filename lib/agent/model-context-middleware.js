import { ctxPct, estimateTotalTokens, makeContextSignals } from "../context/trim.js";
import { findLastUserMessage, messageText } from "./turn-budget.js";

export const MODEL_CONTEXT_MIDDLEWARE_NAMES = Object.freeze([
  "context-trimming",
  "memory-pointers",
  "skill-injection",
  "tool-profile-selection",
]);

export const TOOL_RESULT_OFFLOAD_MIDDLEWARE_NAME = "tool-result-offloading";

// Splices tailAppend content into a *clone* of a target message, never
// mutating the original message object or array — the original stays safe
// to persist to the conversation store untouched. Skips work entirely when
// there's nothing to append (the common case pre-WS-C).
//
// `targetMessage` identifies the message by reference (e.g. the turn's
// `lastUser`), so content re-attaches at the same logical position on every
// hop of a tool-calling turn — hop 2+'s array's last element is a tool
// result, not the turn's originating message, so defaulting to "the last
// element" would silently attach to the wrong place past hop 1. Falls back
// to the array's last element when no target is given, or when the given
// target isn't found in `messages` (e.g. it was trimmed out of the window).
export function appendTailToMessages(messages, tailAppend, targetMessage) {
  if (!Array.isArray(messages) || messages.length === 0) return messages;
  if (!Array.isArray(tailAppend) || tailAppend.length === 0) return messages;
  const text = tailAppend.join("\n\n");
  const found = targetMessage !== undefined ? messages.lastIndexOf(targetMessage) : -1;
  const targetIdx = found >= 0 ? found : messages.length - 1;
  const target = messages[targetIdx];
  const cloned = { ...target };
  if (typeof cloned.content === "string") {
    cloned.content = cloned.content ? `${cloned.content}\n\n${text}` : text;
  } else if (Array.isArray(cloned.content)) {
    const blocks = cloned.content.map(block => ({ ...block }));
    let lastTextIdx = -1;
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (blocks[i]?.type === "text") { lastTextIdx = i; break; }
    }
    if (lastTextIdx >= 0) {
      blocks[lastTextIdx].text = blocks[lastTextIdx].text ? `${blocks[lastTextIdx].text}\n\n${text}` : text;
    } else {
      blocks.push({ type: "text", text });
    }
    cloned.content = blocks;
  } else {
    cloned.content = text;
  }
  const result = [...messages];
  result[targetIdx] = cloned;
  return result;
}

export function projectObservedInputTokens({
  observedInputTokens = 0,
  previousMessageTokens = 0,
  currentMessageTokens = 0,
} = {}) {
  const observed = Math.max(0, Number(observedInputTokens) || 0);
  const previous = Math.max(0, Number(previousMessageTokens) || 0);
  const current = Math.max(0, Number(currentMessageTokens) || 0);
  return observed + Math.max(0, current - previous);
}

export function createModelContextMiddleware({
  emitter,
  getMemoryPointers,
  ensureTurn,
  logTurnOnce,
  getSkillPrompts,
  getSelectedTools,
  untrimmedMessages,
}) {
  const contextSignals = makeContextSignals();

  return [
    {
      name: MODEL_CONTEXT_MIDDLEWARE_NAMES[0],
      beforeModel(request) {
        const hwm = request.observedInputTokens > 0
          ? request.observedInputTokens
          : estimateTotalTokens(request.messages, request.tokenScale, { reasoning: request.countReasoning });
        const pct = ctxPct(hwm, request.contextWindow);
        contextSignals.emit(emitter, hwm, request.contextWindow);
        const lastUser = findLastUserMessage(request.messages, request.userTextRole);
        const isFirstHop = request.messages.length > 0 && request.messages.at(-1) === lastUser;
        return { update: { hwm, pct, userText: messageText(lastUser), isFirstHop, lastUser } };
      },
    },
    {
      name: MODEL_CONTEXT_MIDDLEWARE_NAMES[1],
      beforeModel(request) {
        const pointers = getMemoryPointers();
        if (!pointers.length) return undefined;
        return { update: { promptParts: [...request.promptParts, ...pointers] } };
      },
    },
    {
      name: MODEL_CONTEXT_MIDDLEWARE_NAMES[2],
      beforeModel(request) {
        const turn = ensureTurn(untrimmedMessages ?? request.messages, request.userText, request.messages);
        logTurnOnce(turn, request.tokenScale);
        const skillPrompts = getSkillPrompts(turn);
        return {
          update: {
            turn,
            promptParts: skillPrompts.length
              ? [...request.promptParts, ...skillPrompts]
              : request.promptParts,
            skillPromptParts: skillPrompts,
          },
        };
      },
    },
    {
      name: MODEL_CONTEXT_MIDDLEWARE_NAMES[3],
      selectTools(request) {
        const turn = request.turn ?? ensureTurn(untrimmedMessages ?? request.messages, request.userText, request.messages);
        logTurnOnce(turn, request.tokenScale);
        return { update: { turn, tools: getSelectedTools(turn) } };
      },
    },
  ];
}

export function createToolResultOffloadMiddleware({
  offloadToolResult,
  artifactContext,
  artifactIds,
  emitter,
  logger,
  // Optional: invalidates the docgraph doc_batch session dedup cache
  // (lib/docgraph/retrieval.js's sessionReadFacts, committed inside the MCP
  // child process the instant doc_batch returns — see docgraphHandlers.js's
  // `commitSessionFacts`). That commit happens BEFORE this middleware ever
  // sees the result, so when the result is large enough to be offloaded here,
  // the model only ever receives the head/tail preview text (finalizeToolResult
  // in tool-hooks.js returns THIS function's `result`, not the raw tool
  // output) while the cache already claims the full document was "already
  // read" — a later doc_batch for the same document (a new turn, once
  // read_artifact's turn-scoped exposure has expired) would then return only
  // the dedup pointer, permanently withholding content the model never
  // actually saw (round 14, P1; same root cause as rounds 7/9's
  // onModelContextShed, but offload is an entirely separate shedding path
  // context-trimming's hook was never wired to). Fires on ANY offloaded tool,
  // not just doc_batch — conservative by design, matching round 7's "a trim
  // clears the whole session's cache" precedent: the pointer is only an
  // optimization, so an unrelated tool's offload costs one harmless extra
  // re-read rather than risking a missed invalidation. Awaited so the MCP
  // round trip completes before the offloaded (preview) result is used by any
  // later hop in this turn.
  clearDocSessionCache = null,
  docSessionId = null,
}) {
  return {
    name: TOOL_RESULT_OFFLOAD_MIDDLEWARE_NAME,
    async afterTool(request) {
      if (!offloadToolResult || !artifactContext) return undefined;
      try {
        const offloaded = offloadToolResult(request.result, {
          ...artifactContext,
          toolName: request.name,
        });
        if (offloaded.artifacts.length && clearDocSessionCache && docSessionId) {
          try {
            await clearDocSessionCache(docSessionId);
          } catch (err) {
            logger.warn(`[tool-result-offload] doc-session cache clear failed: ${err.message}`);
          }
        }
        for (const artifact of offloaded.artifacts) {
          artifactIds.add(artifact.id);
          logger.info(
            `[tool-result-offload] tool=${request.name} artifact=${artifact.id} ` +
            `scope=${artifact.scope} bytes=${artifact.byteCount} tokens=${artifact.originalTokenCount}`,
          );
          emitter.send({
            type: "tool_result_offloaded",
            name: request.name,
            artifactId: artifact.id,
            scope: artifact.scope,
            byteCount: artifact.byteCount,
            tokenCount: artifact.originalTokenCount,
          });
        }
        // Envelope pointer for the tool_result event (agent-harness-epic WS3):
        // same {id, tokenCount, byteCount} the tool_result_offloaded event and
        // the model-facing preview text carry, just structured for the UI/harness
        // instead of requiring either be parsed. First artifact only — a single
        // string result never produces more than one.
        const [artifact] = offloaded.artifacts;
        return {
          update: {
            result: offloaded.result,
            ...(artifact ? { artifact: { id: artifact.id, tokenCount: artifact.originalTokenCount, byteCount: artifact.byteCount } } : {}),
          },
        };
      } catch (error) {
        // Context pressure is preferable to silently losing the result.
        logger.warn(`[callToolHooked] result offload failed for ${request.name}: ${error.message}`);
        return undefined;
      }
    },
  };
}
