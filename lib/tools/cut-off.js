export const CUT_CALL_LIMIT = 2;

export const CUT_CALL_NUDGE =
  "Your tool calls were cut off more than once in this reply because you ran out of room. " +
  "No tools are available for this reply. Tell the user what you finished and what is not done, " +
  "and suggest a smaller next step — do not describe or attempt another tool call.";

const WINDOW_FULL_NOTE = "⚠️ The answer was cut off because the context window is full. Start a new chat or summarize this one.";
const LENGTH_LIMIT_NOTE = "⚠️ The answer reached the model's length limit. Write 'continue' to get the rest.";

export function cutOffNote(usage, contextWindow) {
  const used = usage.input_tokens + usage.output_tokens;
  return contextWindow > 0 && used >= contextWindow ? WINDOW_FULL_NOTE : LENGTH_LIMIT_NOTE;
}

export function isCompleteArgs(raw) {
  try {
    const value = JSON.parse(raw);
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

export function isTextCallCut(text, call) {
  if (call.invalidArgs) return true;
  if (/<function\s*=/i.test(text)) return !/<\/function>/i.test(text);
  if (/\[tool_call\]\(/.test(text)) return !call.trailing || /\[[a-zA-Z_][\w-]*\]/.test(call.trailing);
  return false;
}

export function endTextStream(emitter, { text, usage, note = null }) {
  if (note) emitter.send({ type: "token", text: `\n\n${note}` });
  emitter.send({ type: "stream_end", text: note && text ? `${text}\n\n${note}` : text, usage });
}
