import { configDefault, configNumber, configText } from "../config.js";

const CHARS_PER_TOKEN = 4;

const MAX_OVERLAP_SHARE = 1 / 4;

const chunkChars = () => Math.floor(configNumber("DOCGRAPH_CHUNK_TOKENS", { min: 1 }) * CHARS_PER_TOKEN);

function overlapChars(size) {
  const tokens = Number(configText("DOCGRAPH_CHUNK_OVERLAP"));
  const wanted = tokens >= 0 ? tokens : Number(configDefault("DOCGRAPH_CHUNK_OVERLAP"));
  return Math.floor(Math.min(wanted * CHARS_PER_TOKEN, size * MAX_OVERLAP_SHARE));
}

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

  const overlap = overlapChars(size);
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
