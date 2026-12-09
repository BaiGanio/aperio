const SNIPPET_CHARS = 320;
const LEAD_CHARS = 24;

export function snippetOf(text, terms = []) {
  const clean = String(text).replace(/\s+/g, ' ').trim();
  if (clean.length <= SNIPPET_CHARS) return clean;
  const lower = clean.toLowerCase();
  let at = -1;
  for (const t of terms) {
    const i = lower.indexOf(t);
    if (i !== -1 && (at === -1 || i < at)) at = i;
  }
  if (at === -1) return clean.slice(0, SNIPPET_CHARS).trimEnd() + '…';
  const start = Math.max(0, at - LEAD_CHARS);
  const end = Math.min(clean.length, start + SNIPPET_CHARS);
  return (start > 0 ? '…' : '') + clean.slice(start, end).trim() + (end < clean.length ? '…' : '');
}
