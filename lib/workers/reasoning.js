/**
 * lib/reasoning.js — Per-model reasoning extraction plugins
 *
 * Each adapter describes how a specific model family surfaces its internal
 * reasoning/thinking during a streaming response, and how to strip that
 * reasoning from the final answer text before it reaches the user.
 *
 * ─── Adding a new model ───────────────────────────────────────────────────────
 *
 *   1. Add an entry to REASONING_ADAPTERS below.
 *   2. Set `match` to a lowercase substring that appears in the model name.
 *   3. Implement the two methods:
 *
 *      processDelta(delta, state, emit)
 *        Called for every SSE delta object from the stream.
 *        • delta  — the raw choices[0].delta object
 *        • state  — a mutable object you can use to track in-flight state
 *                   (e.g. whether we're currently inside a reasoning block).
 *                   It is created fresh per request via createState().
 *        • emit   — function(eventObject) to push events to the caller.
 *        Returns { contentToken: string|null } where contentToken is the
 *        portion of the delta that belongs to the final answer (not reasoning).
 *
 *      stripReasoning(fullText)
 *        Called once on the complete accumulated text after the stream ends.
 *        Must return the answer text with all reasoning markup removed.
 *        For adapters that surface reasoning only through delta.reasoning
 *        (never embedded in content), this is usually a no-op: s => s.
 *
 *      createState()  [optional]
 *        Factory for the per-request mutable state object.
 *        Default: () => ({})
 *
 *   Also set `thinks: true` if the model produces reasoning output, `false`
 *   otherwise. This controls whether the loop streams tokens immediately or
 *   buffers them for tool-call detection.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 */

// ── Internal helper: inline tag splitter ─────────────────────────────────────
/**
 * Creates a streaming parser for models that embed reasoning inline in content
 * using open/close XML-style tags, e.g.:
 *
 *   <think>…reasoning…</think>actual answer
 *   <parameter name="thinking">…</parameter>actual answer
 *
 * Because tokens arrive in small chunks, a tag may be split across multiple
 * deltas. The splitter buffers speculatively and only emits once it is sure
 * whether a chunk is reasoning or content.
 *
 * @param {object} opts
 * @param {string}   opts.openTag         - Full opening tag string, e.g. '<think>'
 * @param {string}   opts.closeTag        - Full closing tag string, e.g. '</think>'
 * @param {function} opts.onReasoningStart - () => void
 * @param {function} opts.onReasoningToken - (text: string) => void
 * @param {function} opts.onReasoningDone  - () => void
 * @returns {{ feed(chunk: string): string }}  Object with a feed() method.
 *   feed() accepts each raw chunk and returns the content portion (may be '').
 */
function makeTagSplitter({ openTag, closeTag, startResolved = false, onReasoningStart, onReasoningToken, onReasoningDone }) {
  let inReasoning    = false;
  // Until the lead of the stream is "resolved" we don't yet know whether it is a
  // (headless) reasoning block or the answer, so we hold it instead of emitting.
  // A headless block happens when the chat template pre-fills the opening
  // <think>, so the model's content begins *inside* reasoning and only emits the
  // closing </think>. Callers that already know the content is the answer
  // (reasoning arrived via a native field, or thinking was suppressed) pass
  // startResolved:true to stream immediately.
  let resolved       = startResolved;
  let speculativeBuf = ""; // chunks buffered while we might be inside a tag
  const window       = Math.max(openTag.length, closeTag.length) - 1;

  return {
    /** Feed a raw content chunk. Returns the answer-only portion. */
    feed(chunk) {
      speculativeBuf += chunk;
      let contentOut = "";

      while (speculativeBuf.length > 0) {
        if (inReasoning) {
          // Look for the closing tag
          const closeIdx = speculativeBuf.indexOf(closeTag);
          if (closeIdx === -1) {
            // Might still be mid-close-tag; keep a trailing window in buffer
            const safe = speculativeBuf.length - closeTag.length;
            if (safe > 0) {
              onReasoningToken(speculativeBuf.slice(0, safe));
              speculativeBuf = speculativeBuf.slice(safe);
            }
            break;
          }
          // Emit everything before the closing tag as reasoning
          if (closeIdx > 0) onReasoningToken(speculativeBuf.slice(0, closeIdx));
          onReasoningDone();
          inReasoning    = false;
          resolved       = true;
          speculativeBuf = speculativeBuf.slice(closeIdx + closeTag.length);
          continue;
        }

        const openIdx  = speculativeBuf.indexOf(openTag);
        const closeIdx = speculativeBuf.indexOf(closeTag);

        // Headless reasoning: a closing tag with no preceding opening tag — the
        // template ate the <think>. Everything up to it is reasoning, not answer.
        if (closeIdx !== -1 && (openIdx === -1 || closeIdx < openIdx)) {
          onReasoningStart();
          if (closeIdx > 0) onReasoningToken(speculativeBuf.slice(0, closeIdx));
          onReasoningDone();
          resolved       = true;
          speculativeBuf = speculativeBuf.slice(closeIdx + closeTag.length);
          continue;
        }

        // Normal inline block: emit any answer text before the opening tag.
        if (openIdx !== -1) {
          if (openIdx > 0) contentOut += speculativeBuf.slice(0, openIdx);
          onReasoningStart();
          inReasoning    = true;
          speculativeBuf = speculativeBuf.slice(openIdx + openTag.length);
          continue;
        }

        // Neither tag present yet.
        if (!resolved) {
          // The lead could still be a headless block whose </think> hasn't
          // arrived — hold everything until a tag resolves it or the stream ends.
          break;
        }
        // Resolved as answer: stream it, holding only a partial-tag window.
        const safe = speculativeBuf.length - window;
        if (safe > 0) {
          contentOut    += speculativeBuf.slice(0, safe);
          speculativeBuf = speculativeBuf.slice(safe);
        }
        break;
      }

      return contentOut;
    },

    /** Flush any remaining speculative buffer (call after stream ends). */
    flush() {
      const remaining = speculativeBuf;
      speculativeBuf  = "";
      if (inReasoning) {
        // Unclosed reasoning block — treat remainder as reasoning
        if (remaining) onReasoningToken(remaining);
        onReasoningDone();
        inReasoning = false;
        return "";
      }
      // Unresolved lead that never produced a </think> was the answer all along.
      return remaining;
    },
  };
}

// ── Adapter registry ──────────────────────────────────────────────────────────
/**
 * Each entry:
 *   match        {string}   Lowercase substring matched against the model name.
 *   thinks       {boolean}  Whether this model produces reasoning/thinking output.
 *                           When true: content tokens are streamed immediately and
 *                           post-stream tool-call interception is used.
 *                           When false: tokens are buffered to detect tool-call JSON.
 *   noTools      {boolean}  Whether the model cannot use structured tool calls.
 *   createState  {function} Returns a fresh per-request state object.
 *   processDelta {function} (delta, state, emit) => { contentToken }
 *   stripReasoning {function} (fullText) => string
 */

const anyThinking = (delta) => delta.reasoning || delta.reasoning_content;
const reasoningContentOnly = (delta) => delta.reasoning_content;

function emitThinking(thinking, state, emit) {
  if (!thinking) return;
  if (!state.sentReasoningStart) {
    state.sentReasoningStart = true;
    emit({ type: "reasoning_start" });
  }
  emit({ type: "reasoning_token", text: thinking });
}

function closeThinking(state, emit) {
  if (!state.sentReasoningStart) return;
  emit({ type: "reasoning_done" });
  state.sentReasoningStart = false;
}

const keepText = (fullText) => fullText;

function makeInlineThinkAdapter(match) {
  return {
    match,
    thinks: true,
    noTools: false,

    createState(suppressThinking = false) {
      return { sentReasoningStart: false, splitter: null, sawNativeReasoning: false, suppressed: !!suppressThinking };
    },

    processDelta(delta, state, emit) {
      const thinking = anyThinking(delta);
      if (thinking) state.sawNativeReasoning = true;
      emitThinking(thinking, state, emit);
      if (!delta.content) return { contentToken: null };
      closeThinking(state, emit);
      if (!state.splitter) {
        state.splitter = makeTagSplitter({
          openTag: "<think>",
          closeTag: "</think>",
          startResolved: state.sawNativeReasoning || state.suppressed,
          onReasoningStart: ()  => emit({ type: "reasoning_start" }),
          onReasoningToken: (t) => emit({ type: "reasoning_token", text: t }),
          onReasoningDone:  ()  => emit({ type: "reasoning_done" }),
        });
      }
      const contentToken = state.splitter.feed(delta.content);
      return { contentToken: contentToken || null };
    },

    flushState(state) {
      return state.splitter ? state.splitter.flush() : "";
    },

    stripReasoning: keepText,
  };
}

function makeNativeReasoningAdapter(match, { noTools = false, readThinking = anyThinking } = {}) {
  return {
    match,
    thinks: true,
    noTools,

    createState() {
      return { sentReasoningStart: false };
    },

    processDelta(delta, state, emit) {
      emitThinking(readThinking(delta), state, emit);
      if (!delta.content) return { contentToken: null };
      closeThinking(state, emit);
      return { contentToken: delta.content };
    },

    stripReasoning: keepText,
  };
}

function makeContentOnlyAdapter(match) {
  return {
    match,
    thinks: false,
    noTools: false,
    createState() { return {}; },
    processDelta(delta) { return { contentToken: delta.content ?? null }; },
    stripReasoning: keepText,
  };
}

export const REASONING_ADAPTERS = [
  makeInlineThinkAdapter("qwen3"),
  makeInlineThinkAdapter("ornith"),
  makeNativeReasoningAdapter("deepseek-v4-flash", { readThinking: reasoningContentOnly }),
  makeNativeReasoningAdapter("deepseek-v4-pro", { readThinking: reasoningContentOnly }),
  makeNativeReasoningAdapter("deepseek-reasoner", { noTools: true, readThinking: reasoningContentOnly }),
  makeNativeReasoningAdapter("deepseek-r1", { noTools: true }),
  makeNativeReasoningAdapter("gemma"),
  makeContentOnlyAdapter("llama"),
];

export function resolveReasoningAdapter(modelName) {
  const lower = modelName.toLowerCase();
  return REASONING_ADAPTERS.find(a => lower.includes(a.match)) ?? makeContentOnlyAdapter("__noop__");
}
