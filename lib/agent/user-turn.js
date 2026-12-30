import { estimateTokens, headTailByTokens } from "../memory/tokenCount.js";
import { splitRecallBlocks } from "./search-scopes.js";

export const TURN_CONTEXT = Symbol("aperio.turn_context");
export const CONTEXT_SUMMARY = Symbol("aperio.context_summary");
export const RECALLED_IDS = Symbol("aperio.recalled_ids");
export const RECALL_HEADER = "Memories that may help (a preview, not everything stored):";
const CLIP_MARK = "…";
const PART_GAP = "\n\n";

export function withTrailingNudge(openaiMessages, nudges) {
  const text = nudges.filter(Boolean).join(PART_GAP);
  return text ? [...openaiMessages, { role: "user", content: text }] : openaiMessages;
}

export function attachTurnContext(message, parts, recalledIds = []) {
  const text = parts.filter(Boolean).join(PART_GAP);
  if (!message || !text || message[TURN_CONTEXT] !== undefined) return false;
  message[TURN_CONTEXT] = text;
  if (recalledIds.length) message[RECALLED_IDS] = [...recalledIds];
  return true;
}

export function appendTurnContext(message, parts, messages = []) {
  const current = message?.[TURN_CONTEXT] ?? "";
  const seen = messages.filter(m => m !== message).map(m => m?.[TURN_CONTEXT]).filter(Boolean).join(PART_GAP);
  const fresh = [...new Set(parts)].filter(part => part && !current.includes(part) && !seen.includes(part));
  if (!message || !fresh.length) return false;
  message[TURN_CONTEXT] = [current, ...fresh].filter(Boolean).join(PART_GAP);
  return true;
}

function prefixContent(content, prefix) {
  if (typeof content === "string") return content ? `${prefix}${PART_GAP}${content}` : prefix;
  if (!Array.isArray(content)) return prefix;
  const first = content.findIndex(block => block?.type === "text");
  if (first < 0) return [{ type: "text", text: prefix }, ...content];
  return content.map((block, i) => i === first ? { ...block, text: prefixContent(block.text ?? "", prefix) } : block);
}

export function withTurnContext(message) {
  const prefix = message?.[TURN_CONTEXT];
  if (!prefix) return message;
  const rendered = { ...message, content: prefixContent(message.content, prefix) };
  delete rendered[TURN_CONTEXT];
  return rendered;
}

export function renderTurnContext(messages) {
  return messages.some(message => message?.[TURN_CONTEXT]) ? messages.map(withTurnContext) : messages;
}

export function appendRecall(message, { block, ids }) {
  if (appendTurnContext(message, [block])) message[RECALLED_IDS] = [...(message[RECALLED_IDS] ?? []), ...ids];
}

export function recalledIdsIn(messages) {
  return new Set(messages.flatMap(message => message?.[RECALLED_IDS] ?? []));
}

export const recallBlockId = text => text.match(/^ID:\s*(\S+)\s*$/m)?.[1] ?? null;

export function buildRecallBlock(raw, { seenIds = new Set(), tokenBudget, maxRows = Infinity }) {
  const rows = splitRecallBlocks(raw)
    .map(text => ({ text: text.trim(), id: recallBlockId(text) }))
    .filter(row => row.id && !seenIds.has(row.id));
  let block = RECALL_HEADER;
  const ids = [];
  for (const row of rows) {
    if (ids.length >= maxRows) break;
    const next = `${block}${PART_GAP}${row.text}`;
    if (estimateTokens(next) <= tokenBudget) {
      block = next;
      ids.push(row.id);
    } else if (ids.length === 0) {
      const room = tokenBudget - estimateTokens(`${block}${PART_GAP}${CLIP_MARK}`);
      if (room <= 0) return null;
      block = `${block}${PART_GAP}${headTailByTokens(row.text, room, 0).head}${CLIP_MARK}`;
      ids.push(row.id);
    }
  }
  return ids.length ? { block, ids } : null;
}
