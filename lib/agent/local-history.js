import { CONTEXT_SUMMARY, RECALLED_IDS, TURN_CONTEXT } from "./user-turn.js";

const REMOVED_RESULT = "[Removed: a local model got this tool result, and it stays on this machine. Call the tool again if you need it.]";

function removeLocalData(message) {
  let removed = false;
  for (const key of [TURN_CONTEXT, CONTEXT_SUMMARY, RECALLED_IDS, "reasoning_content"]) {
    if (message[key] === undefined) continue;
    delete message[key];
    removed = true;
  }
  if (message.role === "tool" && typeof message.content === "string") {
    message.content = REMOVED_RESULT;
    return true;
  }
  if (!Array.isArray(message.content) || !message.content.some((block) => block?.type === "tool_result")) return removed;
  message.content = message.content.map((block) => block?.type === "tool_result" ? { ...block, content: REMOVED_RESULT } : block);
  return true;
}

export function createLocalHistory() {
  const safeForCloud = new WeakSet();
  let ranLocal = false;

  return {
    turnEnded(messages, wasLocal) {
      if (wasLocal) ranLocal = true;
      else for (const message of messages) safeForCloud.add(message);
    },
    removeForCloud(messages) {
      if (!ranLocal) return false;
      return messages.filter((message) => !safeForCloud.has(message)).map(removeLocalData).includes(true);
    },
  };
}
