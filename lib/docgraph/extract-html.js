// lib/docgraph/extract-html.js
// HTML extractor. Splits on <h1>…<h6> into hierarchical sections, strips
// markup, decodes the common entities. No DOM dependency — regex over clean-ish
// HTML is enough for heading-based sectioning (the brief's Phase 3 plan; add
// cheerio only if this proves too blunt). Shared by extract-docx.js, which
// feeds it mammoth's HTML output.
//
// Returns the shared docgraph extractor shape: { title, sections, refs }.
// Offsets are not meaningful after tag-stripping, so sections carry text only.
import { createSectionTree } from './sectionTree.js';

function* elements(html, names) {
  const text = html.slice(0, html.lastIndexOf('>') + 1);
  const closing = new Map();
  for (const m of text.matchAll(new RegExp(`</(${names})>`, 'gi'))) {
    const name = m[1].toLowerCase();
    if (!closing.has(name)) closing.set(name, { tags: [], next: 0 });
    closing.get(name).tags.push({ start: m.index, end: m.index + m[0].length });
  }
  const opening = new RegExp(`<(${names})\\b[^>]*>`, 'gi');
  for (let m = opening.exec(text); m; m = opening.exec(text)) {
    const name = m[1].toLowerCase();
    const list = closing.get(name);
    if (!list) continue;
    while (list.next < list.tags.length && list.tags[list.next].start < opening.lastIndex) list.next++;
    const close = list.tags[list.next];
    if (!close) continue;
    yield { name, start: m.index, end: close.end, inner: text.slice(opening.lastIndex, close.start) };
    opening.lastIndex = close.end;
  }
}

const ENTITIES = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'",
  '&apos;': "'", '&nbsp;': ' ', '&mdash;': '—', '&ndash;': '–', '&hellip;': '…',
};

const MAX_CODE_POINT = 0x10ffff;

export function decodeEntities(s) {
  return s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|[a-z]+);/gi, (entity, dec, hex) => {
    if (!dec && !hex) return ENTITIES[entity.toLowerCase()] ?? entity;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code <= MAX_CODE_POINT ? String.fromCodePoint(code) : entity;
  });
}

export function dropScripts(html) {
  const kept = [];
  let from = 0;
  for (const { start, end } of elements(html, 'script|style')) {
    kept.push(html.slice(from, start));
    from = end;
  }
  return [...kept, html.slice(from)].join(' ');
}

function dropTags(s) {
  const lastEnd = s.lastIndexOf('>') + 1;
  return s.slice(0, lastEnd).replace(/<[^>]+>/g, ' ') + s.slice(lastEnd);
}

export const stripTags = (s) =>
  decodeEntities(dropTags(s)).replace(/[^\S\n]+/g, ' ').replace(/ ?\n[ \n]*/g, '\n').trim();

const baseName = (relPath) => relPath.split('/').pop().replace(/\.[^.]+$/, '');

export function parseHtml(html, relPath) {
  const cleaned = dropScripts(html);

  const heads = [...elements(cleaned, 'h[1-6]')].map(({ name, start, end, inner }) => (
    { level: Number(name[1]), heading: stripTags(inner), start, contentStart: end }
  ));

  const titleElement = elements(cleaned, 'title').next().value;
  const title = (titleElement && stripTags(titleElement.inner)) || heads[0]?.heading || baseName(relPath);

  const { sections, add: push } = createSectionTree();

  const firstAt = heads.length ? heads[0].start : cleaned.length;
  const preamble = stripTags(cleaned.slice(0, firstAt));
  if (preamble) push({ level: 0, heading: null, text: preamble, inHierarchy: false });

  for (let i = 0; i < heads.length; i++) {
    const end = i + 1 < heads.length ? heads[i + 1].start : cleaned.length;
    const body = stripTags(cleaned.slice(heads[i].contentStart, end));
    const text = body ? `${heads[i].heading}\n${body}` : heads[i].heading;
    push({ level: heads[i].level, heading: heads[i].heading, text });
  }

  return { title, sections, refs: [] };
}

export async function extract(input, relPath) {
  const html = Buffer.isBuffer(input) ? input.toString('utf8') : String(input);
  return parseHtml(html, relPath);
}
