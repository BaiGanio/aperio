function partialTagLength(text, tags) {
  let keep = 0;
  for (const tag of tags) {
    for (let size = Math.min(tag.length - 1, text.length); size > keep; size--) {
      if (text.endsWith(tag.slice(0, size))) {
        keep = size;
        break;
      }
    }
  }
  return keep;
}

function makeTagSplitter({ openTag, closeTag, startResolved = false, onReasoningStart, onReasoningToken, onReasoningDone }) {
  let inReasoning = false;
  let resolved = startResolved;
  let speculativeBuf = "";

  return {
    feed(chunk) {
      speculativeBuf += chunk;
      let contentOut = "";

      while (speculativeBuf.length > 0) {
        if (inReasoning) {
          const closeIdx = speculativeBuf.indexOf(closeTag);
          if (closeIdx === -1) {
            const safe = speculativeBuf.length - partialTagLength(speculativeBuf, [closeTag]);
            if (safe > 0) {
              onReasoningToken(speculativeBuf.slice(0, safe));
              speculativeBuf = speculativeBuf.slice(safe);
            }
            break;
          }
          if (closeIdx > 0) onReasoningToken(speculativeBuf.slice(0, closeIdx));
          onReasoningDone();
          inReasoning = false;
          resolved = true;
          speculativeBuf = speculativeBuf.slice(closeIdx + closeTag.length);
          continue;
        }

        const openIdx = speculativeBuf.indexOf(openTag);
        const closeIdx = speculativeBuf.indexOf(closeTag);

        if (closeIdx !== -1 && (openIdx === -1 || closeIdx < openIdx)) {
          onReasoningStart();
          if (closeIdx > 0) onReasoningToken(speculativeBuf.slice(0, closeIdx));
          onReasoningDone();
          resolved = true;
          speculativeBuf = speculativeBuf.slice(closeIdx + closeTag.length);
          continue;
        }

        if (openIdx !== -1) {
          if (openIdx > 0) contentOut += speculativeBuf.slice(0, openIdx);
          onReasoningStart();
          inReasoning = true;
          speculativeBuf = speculativeBuf.slice(openIdx + openTag.length);
          continue;
        }

        if (!resolved) break;
        const safe = speculativeBuf.length - partialTagLength(speculativeBuf, [openTag, closeTag]);
        if (safe > 0) {
          contentOut += speculativeBuf.slice(0, safe);
          speculativeBuf = speculativeBuf.slice(safe);
        }
        break;
      }

      return contentOut;
    },

    flush() {
      const remaining = speculativeBuf;
      speculativeBuf = "";
      if (inReasoning) {
        if (remaining) onReasoningToken(remaining);
        onReasoningDone();
        inReasoning = false;
        return "";
      }
      return remaining;
    },
  };
}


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

function makeThinkAdapter(match, { thinks = () => true, inlineThink = () => false, noTools = false, readThinking = anyThinking } = {}) {
  return {
    match,
    get thinks() { return thinks(); },
    noTools,

    createState(suppressThinking = false) {
      return { sentReasoningStart: false, splitter: null, sawNativeReasoning: false, suppressed: !!suppressThinking, inline: inlineThink() };
    },

    processDelta(delta, state, emit) {
      const thinking = readThinking(delta);
      if (thinking) state.sawNativeReasoning = true;
      emitThinking(thinking, state, emit);
      if (!delta.content) return { contentToken: null };
      closeThinking(state, emit);
      if (!state.inline) return { contentToken: delta.content };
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

export const REASONING_ADAPTERS = [
  makeThinkAdapter("deepseek-v4-flash", { readThinking: reasoningContentOnly }),
  makeThinkAdapter("deepseek-v4-pro", { readThinking: reasoningContentOnly }),
  makeThinkAdapter("deepseek-reasoner", { noTools: true, readThinking: reasoningContentOnly }),
  makeThinkAdapter("deepseek-r1", { noTools: true }),
];

export function resolveReasoningAdapter(modelName, getCaps = () => ({})) {
  const lower = modelName.toLowerCase();
  return REASONING_ADAPTERS.find(a => lower.includes(a.match)) ?? makeThinkAdapter("template", {
    thinks: () => getCaps().thinks === true,
    inlineThink: () => getCaps().inlineThink === true,
  });
}
