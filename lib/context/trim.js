import { estimateTokens, headTailByTokens } from "../memory/tokenCount.js";
import { TURN_CONTEXT } from "../agent/user-turn.js";
import { SYNTHETIC_USER } from "../agent/tool-profiles.js";

const TOOL_RESULT_SEEN = Symbol("aperio.tool_result_seen");
const PART_GAP = "\n\n";

export function ctxPct(hwm, contextWindow) {
  return Math.round((hwm / contextWindow) * 100);
}

export class BudgetError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "BudgetError";
    this.code = code;
  }
}

function toolResultText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map(b => (b?.type === "text" ? b.text || "" : "")).join("");
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  let text = "";
  for (const b of content) {
    if (typeof b === "string") text += b;
    else if (b?.type === "text") text += b.text || "";
    else if (b?.type === "tool_result") text += toolResultText(b.content);
    else if (b?.type === "tool_use") text += JSON.stringify(b.input || {});
  }
  return text;
}

export function estimateMsgTokens(msg, scale = 1, { reasoning = false } = {}) {
  let text = [msg?.[TURN_CONTEXT], contentText(msg?.content), reasoning && msg?.reasoning_content].filter(Boolean).join(PART_GAP);
  if (msg?.tool_calls?.length) text += JSON.stringify(msg.tool_calls);
  return Math.max(1, estimateTokens(text, scale));
}

export function estimateTotalTokens(msgs, scale = 1, opts = {}) {
  return msgs.reduce((s, m) => s + estimateMsgTokens(m, scale, opts), 0);
}

function isImageBlock(block) {
  return block?.type === "image" || block?.type === "image_url" ||
    (block?.type === "tool_result" && Array.isArray(block.content) && block.content.some(isImageBlock));
}

export function hasImageContent(msgs) {
  return msgs.some(m => Array.isArray(m?.content) && m.content.some(isImageBlock));
}

function isToolResultMsg(msg) {
  if (msg.role === "tool") return true;
  return msg.role === "user" && Array.isArray(msg.content) &&
    msg.content.length > 0 && msg.content.every(b => b.type === "tool_result");
}

export function isTurnStart(msg) {
  return msg?.role === "user" && !msg[SYNTHETIC_USER] && !isToolResultMsg(msg);
}

export function planBudget({ contextWindow, prefixTokens, outputReserve, toolResultPct, trimAtPct }) {
  const usable = Math.max(contextWindow - prefixTokens - outputReserve, outputReserve);
  const trimAt = Math.min(Math.ceil((contextWindow * trimAtPct) / 100) - prefixTokens, usable);
  return { usable, trimAt, toolResultMax: Math.floor((usable * toolResultPct) / 100) };
}

export function capToolResult(text, maxTokens, scale = 1) {
  const total = estimateTokens(text, scale);
  if (total <= maxTokens) return text;
  const markFor = omitted => `${PART_GAP}… [${omitted} tokens truncated to fit context — showing head + tail] …${PART_GAP}`;
  const room = Math.max(0, maxTokens - estimateTokens(markFor(total), scale));
  const headTokens = Math.floor(room / 3);
  const { head, tail, omitted } = headTailByTokens(text, headTokens, room - headTokens, scale);
  return `${head}${markFor(omitted)}${tail}`;
}

export function capStoredToolResults(messages, maxTokens, scale = 1) {
  let capped = 0;
  for (const msg of messages) {
    if (!Array.isArray(msg?.content)) continue;
    for (const block of msg.content) {
      if (block?.type !== "tool_result" || block[TOOL_RESULT_SEEN]) continue;
      block[TOOL_RESULT_SEEN] = true;
      if (typeof block.content !== "string") continue;
      const next = capToolResult(block.content, maxTokens, scale);
      if (next !== block.content) { block.content = next; capped++; }
    }
  }
  return capped;
}

export function fitHistory(history, { usable, trimAt, trimToPct, scale = 1, reasoning = false }) {
  let total = estimateTotalTokens(history, scale, { reasoning });
  if (total < trimAt) return { history, dropped: 0, trimmed: false };

  const current = Math.max(0, history.findLastIndex(isTurnStart));
  let cut = 0;
  for (let i = 0; i < current && total * 100 > usable * trimToPct; ) {
    let next = i + 1;
    while (next < current && !isTurnStart(history[next])) next++;
    for (let j = i; j < next; j++) total -= estimateMsgTokens(history[j], scale, { reasoning });
    cut = i = next;
  }
  if (total > usable) {
    throw new BudgetError("context_full",
      `This message is too long for the context window (about ${total} tokens, ${usable} available). Please send a shorter one or start a new chat.`);
  }
  return { history: cut ? history.slice(cut) : history, dropped: cut, trimmed: cut > 0 };
}
