const CHARS_PER_TOKEN = 4;

const chunkChars = () => Number(process.env.DOCGRAPH_CHUNK_TOKENS || 512) * CHARS_PER_TOKEN;
const overlapChars = () => Number(process.env.DOCGRAPH_CHUNK_OVERLAP || 64) * CHARS_PER_TOKEN;

export const estimateTokens = (text) => Math.ceil(text.length / CHARS_PER_TOKEN);

function softBreak(text, minEnd, hardEnd) {
  const window = text.slice(minEnd, hardEnd);
  const candidates = [window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), window.lastIndexOf('. '), window.lastIndexOf(' ')];
  for (const rel of candidates) {
    if (rel > 0) return minEnd + rel + 1;
  }
  return hardEnd;
}

export function chunkText(text) {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const size = chunkChars();
  if (trimmed.length <= size) {
    return [{ text: trimmed, token_count: estimateTokens(trimmed) }];
  }

  const overlap = overlapChars();
  const chunks = [];
  let start = 0;
  while (start < trimmed.length) {
    const hardEnd = Math.min(start + size, trimmed.length);
    const end = hardEnd === trimmed.length
      ? hardEnd
      : softBreak(trimmed, start + Math.floor(size / 2), hardEnd);
    const slice = trimmed.slice(start, end).trim();
    if (slice) chunks.push({ text: slice, token_count: estimateTokens(slice) });
    if (end >= trimmed.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}
