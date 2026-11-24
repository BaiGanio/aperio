// @ts-check
// public/lib/markdown-parse.js - markdown text -> block tree (spec S3.3 §2.1).
// No DOM and no HTML: raw markup in an answer is only ever text. The DOM side is
// markdown-dom.js; the streaming split is markdown-stream.js.
//
// Subset: paragraphs (a newline is a line break), # - ### headings (deeper ones
// render as ###), fenced code, lists (nested by indent), blockquote, tables, rules;
// inline bold, italic, code, http(s) links. Images stay text. Fence pairing is
// ported from v1 scanFences (public/scripts/markdown.js, archive/v1-final): an
// info-string line never closes a block, and inside a markdown/md block a fence
// with an info string opens a nested pair, so the inner pair stays content.

/**
 * @typedef {{ type: 'text', text: string } | { type: 'code', text: string } | { type: 'break' }
 *   | { type: 'strong' | 'em', children: Inline[] } | { type: 'link', href: string, children: Inline[] }} Inline
 * @typedef {{ inline: Inline[], children: Block[] }} ListItem
 * @typedef {{ end: number } & ({ type: 'paragraph', inline: Inline[] } | { type: 'heading', level: number, inline: Inline[] }
 *   | { type: 'code', lang: string, text: string, closed: boolean } | { type: 'list', ordered: boolean, start: number, items: ListItem[] }
 *   | { type: 'quote', blocks: Block[] } | { type: 'table', header: Inline[][], align: (string | null)[], rows: Inline[][][] }
 *   | { type: 'rule' })} Block
 */

const MAX_DEPTH = 8;
const FENCE = /^ {0,3}(`{3,})[ \t]*(.*?)[ \t]*$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t#]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
const DELIM = /^ *\|? *:?-+:? *(\| *:?-+:? *)*\|? *$/;
const BLANK = /^[ \t]*$/;
const ESCAPABLE = '\\`*_{}[]()#+-.!|>~<';

/** @param {string} line */
function matchFence(line) {
  const m = FENCE.exec(line.replace(/\r$/, ''));
  if (!m || m[2].includes('`')) return null;
  return { ticks: m[1].length, info: m[2] };
}

/** @param {string[]} lines @param {number} i */
const isTableStart = (lines, i) => lines[i].includes('|') && i + 1 < lines.length && lines[i + 1].includes('-') && DELIM.test(lines[i + 1]);

/**
 * @param {string[]} lines @param {number} i
 * @returns {boolean} does line i start a block other than a paragraph?
 */
function startsBlock(lines, i) {
  const l = lines[i];
  return Boolean(matchFence(l)) || HEADING.test(l) || RULE.test(l) || QUOTE.test(l) || ITEM.test(l) || isTableStart(lines, i);
}

/**
 * Text -> blocks. Each block's `end` is where the next block starts (blank lines
 * belong to the block before them); the last block ends at text.length.
 * @param {string} text
 * @param {number} [depth]
 * @returns {Block[]}
 */
export function parseBlocks(text, depth = 0) {
  const src = String(text);
  const lines = src.split('\n');
  /** @type {number[]} */
  const offsets = [];
  let at = 0;
  for (const l of lines) { offsets.push(at); at += l.length + 1; }
  /** @type {Array<{ block: any, line: number }>} */
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (BLANK.test(line)) { i++; continue; }
    const start = i;
    let block;
    const fence = matchFence(line);
    if (fence) {
      const lang = fence.info.split(/\s+/)[0] || '';
      const container = /^(?:markdown|md)$/i.test(lang);
      let nest = 1;
      let close = -1;
      for (let j = i + 1; j < lines.length; j++) {
        const f = matchFence(lines[j]);
        if (!f) continue;
        if (!f.info && f.ticks >= fence.ticks) {
          if (--nest === 0) { close = j; break; }
        } else if (container && f.info) {
          nest++;
        }
      }
      const endLine = close === -1 ? lines.length : close;
      block = { type: 'code', lang, text: lines.slice(i + 1, endLine).join('\n'), closed: close !== -1 };
      i = endLine + 1;
    } else if (HEADING.test(line)) {
      const m = /** @type {RegExpExecArray} */ (HEADING.exec(line));
      block = { type: 'heading', level: Math.min(m[1].length, 3), inline: parseInline(m[2]) };
      i++;
    } else if (RULE.test(line)) {
      block = { type: 'rule' };
      i++;
    } else if (QUOTE.test(line)) {
      const inner = [];
      while (i < lines.length && QUOTE.test(lines[i])) inner.push(lines[i++].replace(QUOTE, ''));
      const body = inner.join('\n');
      block = { type: 'quote', blocks: depth < MAX_DEPTH ? parseBlocks(body, depth + 1).map(stripEnd) : [{ type: 'paragraph', inline: [{ type: 'text', text: body }] }] };
    } else if (ITEM.test(line)) {
      [block, i] = parseList(lines, i, depth);
    } else if (isTableStart(lines, i)) {
      const header = splitRow(line);
      const align = splitRow(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : null));
      i += 2;
      const rows = [];
      while (i < lines.length && !BLANK.test(lines[i]) && lines[i].includes('|')) {
        const cells = splitRow(lines[i++]);
        rows.push(header.map((_, k) => parseInline(cells[k] ?? '')));
      }
      block = { type: 'table', header: header.map((c) => parseInline(c)), align: align.slice(0, header.length), rows };
    } else {
      const para = [line];
      i++;
      while (i < lines.length && !BLANK.test(lines[i]) && !startsBlock(lines, i)) para.push(lines[i++]);
      block = { type: 'paragraph', inline: parseInline(para.join('\n')) };
    }
    out.push({ block, line: start });
  }
  return out.map(({ block }, k) => ({ ...block, end: k + 1 < out.length ? offsets[out[k + 1].line] : src.length }));
}

/** @param {any} b */
function stripEnd(b) {
  const rest = { ...b };
  delete rest.end;
  return rest;
}

/**
 * One list from line i. Items at the list's indent; deeper lines belong to the item
 * (a nested list, or continuation text). A blank line or an unindented non-item ends it.
 * @param {string[]} lines @param {number} i @param {number} depth
 * @returns {[any, number]}
 */
function parseList(lines, i, depth) {
  const first = /** @type {RegExpExecArray} */ (ITEM.exec(lines[i]));
  const base = first[1].length;
  const ordered = /\d/.test(first[2]);
  /** @type {Array<{ text: string[], sub: string[] }>} */
  const raw = [];
  while (i < lines.length && !BLANK.test(lines[i])) {
    const m = ITEM.exec(lines[i]);
    const indent = (/^ */.exec(lines[i]) ?? [''])[0].length;
    if (m && indent <= base + 1) {
      if (/\d/.test(m[2]) !== ordered) break;
      raw.push({ text: [m[3]], sub: [] });
    } else if (indent >= base + 2 && raw.length) {
      const cur = raw[raw.length - 1];
      if (m || cur.sub.length) cur.sub.push(lines[i].slice(base + 2));
      else cur.text.push(lines[i].trim());
    } else {
      break;
    }
    i++;
  }
  const items = raw.map((r) => ({
    inline: parseInline(r.text.join('\n')),
    children: r.sub.length && depth < MAX_DEPTH ? parseBlocks(r.sub.join('\n'), depth + 1).map(stripEnd) : [],
  }));
  return [{ type: 'list', ordered, start: ordered ? parseInt(first[2], 10) : 1, items }, i];
}

/** Split a table row on | outside code spans and not escaped. @param {string} line */
function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  let inCode = false;
  for (let k = 0; k < s.length; k++) {
    const ch = s[k];
    if (ch === '\\' && s[k + 1] === '|') { cur += '\\|'; k++; continue; }
    if (ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode) { cells.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

/** @param {string} s @param {number} i  i is at '[' */
function matchLink(s, i) {
  const close = s.indexOf(']', i + 1);
  if (close === -1 || s[close + 1] !== '(' || s.slice(i + 1, close).includes('\n')) return null;
  let d = 1;
  let k = close + 2;
  for (; k < s.length && d > 0; k++) {
    const ch = s[k];
    if (/\s/.test(ch)) return null;
    if (ch === '(') d++;
    else if (ch === ')') d--;
  }
  if (d !== 0) return null;
  return { label: s.slice(i + 1, close), url: s.slice(close + 2, k - 1), end: k };
}

/** @param {string} url */
function safeHref(url) {
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    return new URL(url).protocol.startsWith('http') ? url : null;
  } catch {
    return null; // not a URL: shown as text
  }
}

const isWord = (/** @type {string | undefined} */ ch) => ch !== undefined && /[\p{L}\p{N}_]/u.test(ch);

/**
 * Inline text -> nodes. Never parses HTML.
 * @param {string} text
 * @param {number} [depth]
 * @returns {Inline[]}
 */
export function parseInline(text, depth = 0) {
  const s = String(text);
  /** @type {Inline[]} */
  const out = [];
  let buf = '';
  const flush = () => { if (buf) { out.push({ type: 'text', text: buf }); buf = ''; } };
  const deep = depth >= MAX_DEPTH;
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\' && i + 1 < s.length && ESCAPABLE.includes(s[i + 1])) { buf += s[i + 1]; i += 2; continue; }
    if (ch === '\n') { flush(); out.push({ type: 'break' }); i++; continue; }
    if (ch === '`') {
      let n = 1;
      while (s[i + n] === '`') n++;
      const fence = '`'.repeat(n);
      let j = s.indexOf(fence, i + n);
      while (j !== -1 && s[j + n] === '`') j = s.indexOf(fence, j + n + 1);
      if (j === -1) { buf += fence; i += n; continue; }
      let code = s.slice(i + n, j);
      if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ')) code = code.slice(1, -1);
      flush();
      out.push({ type: 'code', text: code });
      i = j + n;
      continue;
    }
    if (ch === '!' && s[i + 1] === '[') {
      const m = matchLink(s, i + 1);
      if (m) { buf += s.slice(i, m.end); i = m.end; continue; }
    }
    if (ch === '[' && !deep) {
      const m = matchLink(s, i);
      const href = m && safeHref(m.url);
      if (m && href) {
        flush();
        out.push({ type: 'link', href, children: parseInline(m.label, depth + 1) });
        i = m.end;
        continue;
      }
    }
    if ((ch === '*' || ch === '_') && !deep) {
      let n = 1;
      while (s[i + n] === ch) n++;
      const leftOk = ch === '*' || !isWord(s[i - 1]);
      if (n <= 3 && leftOk && s[i + n] !== undefined && !/\s/.test(s[i + n])) {
        const size = n >= 2 ? 2 : 1;
        const marker = ch.repeat(size);
        let j = i + n;
        let found = -1;
        while ((j = s.indexOf(marker, j)) !== -1) {
          const okClose = !/\s/.test(s[j - 1]) && (ch === '*' || !isWord(s[j + size])) && (size === 2 || s[j + 1] !== ch);
          if (okClose && j > i + size) { found = j; break; }
          j += 1;
        }
        if (found !== -1) {
          flush();
          if (n === 3) buf += ch;
          out.push({ type: size === 2 ? 'strong' : 'em', children: parseInline(s.slice(i + n, found), depth + 1) });
          flush();
          i = found + size;
          continue;
        }
      }
      buf += ch.repeat(n);
      i += n;
      continue;
    }
    buf += ch;
    i++;
  }
  flush();
  return out;
}
