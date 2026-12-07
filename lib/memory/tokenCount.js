export const CHARS_PER_TOKEN = 3;

export function estimateTokens(text) {
  return Math.ceil(String(text ?? "").length / CHARS_PER_TOKEN);
}

function cutOutsidePair(text, index) {
  const code = text.charCodeAt(index);
  return code >= 0xdc00 && code <= 0xdfff ? index + 1 : index;
}

export function headTailByTokens(text, headTokens, tailTokens) {
  const total = estimateTokens(text);
  if (total <= headTokens + tailTokens) return { head: text, tail: "", omitted: 0 };
  const headEnd = cutOutsidePair(text, headTokens * CHARS_PER_TOKEN);
  const tailStart = cutOutsidePair(text, text.length - tailTokens * CHARS_PER_TOKEN);
  return {
    head: text.slice(0, headEnd),
    tail: tailTokens > 0 ? text.slice(tailStart) : "",
    omitted: total - headTokens - tailTokens,
  };
}
