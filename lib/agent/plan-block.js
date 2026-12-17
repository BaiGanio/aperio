import { matchBrace } from "../tools/matchBrace.js";

export const PLAN_MARKER = "APERIO_PLAN:";

export const PLAN_FOLLOW_NUDGE =
  "Your plan is recorded. Now call the first tool of your plan with real arguments. Do not write the plan again.";

const MARKER_AT_LINE_START = /(^|\n)[ \t]*APERIO_PLAN:/;

export function findPlanBlock(text) {
  if (typeof text !== "string") return null;
  const found = MARKER_AT_LINE_START.exec(text);
  if (!found) return null;
  const start = found.index + found[1].length;
  const afterMarker = found.index + found[0].length;
  const open = text.indexOf("{", afterMarker);
  const lineEnd = text.indexOf("\n", afterMarker);
  if (open < 0 || text.slice(afterMarker, open).trim()) {
    return { start, end: lineEnd < 0 ? null : lineEnd + 1, json: null };
  }
  const close = matchBrace(text, open);
  return close < 0 ? { start, end: null, json: null } : { start, end: close, json: text.slice(open, close) };
}

export function stripPlanBlocks(text) {
  if (typeof text !== "string" || !text.includes(PLAN_MARKER)) return text;
  let out = text;
  for (let block = findPlanBlock(out); block; block = findPlanBlock(out)) {
    const tail = block.end === null ? "" : out.slice(block.end).replace(/^[ \t]*\n*/, "");
    out = out.slice(0, block.start) + tail;
  }
  return out.replace(/^\n+/, "");
}
