// T3.1 - design tokens + typography (spec S3.1 §3).
// Static checks over public/ CSS and HTML. Each rule is a pure function over text,
// so a planted violation can prove the rule goes red (bar: v1 83 % of font-sizes
// on a token, 41 raw colour lines outside tokens.css; v2: 100 % and 0).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { PUBLIC_DIR, REPO } from './ui-helpers.js';

const TOKENS = path.join(PUBLIC_DIR, 'styles', 'tokens.css');
const BASE = path.join(PUBLIC_DIR, 'styles', 'base.css');
const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(/i;

const read = (f) => readFile(f, 'utf8');
const rel = (f) => path.relative(REPO, f);
async function filesIn(dir, ext) {
  const all = await readdir(dir, { recursive: true });
  return all.filter((f) => f.endsWith(ext)).map((f) => path.join(dir, f));
}
/** CSS text without comments. */
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Each light-dark(...) call, found with balanced parentheses: { start, end, args }. */
function lightDarkCalls(css) {
  const out = [];
  const re = /light-dark\(/g;
  for (let m = re.exec(css); m; m = re.exec(css)) {
    let depth = 1;
    let i = m.index + m[0].length;
    const args = [''];
    for (; i < css.length && depth > 0; i++) {
      const ch = css[i];
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (depth === 0) break;
      if (ch === ',' && depth === 1) args.push('');
      else args[args.length - 1] += ch;
    }
    out.push({ start: m.index, end: i + 1, args: args.map((a) => a.trim()) });
    re.lastIndex = i + 1;
  }
  return out;
}

// ---- the rules (pure) ----

/** font-size values that do not use a --fs-* token. */
export function rawFontSizes(css) {
  return [...stripComments(css).matchAll(/font-size\s*:\s*([^;}]+)/gi)]
    .map((m) => m[1].trim())
    .filter((v) => !/^var\(--fs-[\w-]+\)$/.test(v));
}

/** Colour literals in a file that is not tokens.css. */
export function rawColours(css) {
  return stripComments(css).split('\n').filter((line) => COLOUR.test(line));
}

/** Colour literals in tokens.css that are not inside a light-dark() call, plus bad calls. */
export function tokenColourProblems(css) {
  const text = stripComments(css);
  const calls = lightDarkCalls(text);
  const problems = calls.filter((c) => c.args.length !== 2 || c.args.some((a) => a === '')).map((c) => `light-dark needs 2 values: ${text.slice(c.start, c.end)}`);
  let outside = '';
  let at = 0;
  for (const c of calls) { outside += text.slice(at, c.start); at = c.end; }
  outside += text.slice(at);
  for (const line of outside.split('\n')) if (COLOUR.test(line)) problems.push(`colour outside light-dark(): ${line.trim()}`);
  return problems;
}

/** --fs-* definitions that do not multiply the font scale. */
export function unscaledSizes(css) {
  return [...stripComments(css).matchAll(/(--fs-[\w-]+)\s*:\s*([^;]+);/g)]
    .filter((m) => !/var\(--font-scale(?:-dense)?\)/.test(m[2]))
    .map((m) => m[1]);
}

// ---- planted violations: each rule must catch one ----

test('rules catch planted violations (a rule that cannot go red is not a rule)', () => {
  assert.deepEqual(rawFontSizes('a { font-size: 14px; } b { font-size: var(--fs-ui); }'), ['14px']);
  assert.equal(rawColours('a { color: #fff; }\nb { color: var(--text); }').length, 1);
  assert.equal(rawColours('a { box-shadow: 0 0 1px rgba(0,0,0,.1); }').length, 1);
  assert.equal(tokenColourProblems(':root { --bg: #fff; }').length, 1);
  assert.equal(tokenColourProblems(':root { --bg: light-dark(#fff); }').length, 1);
  assert.deepEqual(tokenColourProblems(':root { --bg: light-dark(#fff, #000); --s: 0 1px light-dark(rgba(0,0,0,.1), rgba(0,0,0,.3)); }'), []);
  assert.deepEqual(unscaledSizes(':root { --fs-ui: 14px; --fs-x: calc(1px * var(--font-scale)); }'), ['--fs-ui']);
});

// ---- the real files ----

test('tokens.css and base.css exist', async () => {
  await assert.doesNotReject(read(TOKENS), 'public/styles/tokens.css is missing');
  await assert.doesNotReject(read(BASE), 'public/styles/base.css is missing');
});

test('every font-size in public/ CSS uses a --fs-* token (v1: 83 %)', async () => {
  const css = await filesIn(PUBLIC_DIR, '.css');
  assert.ok(css.length >= 2, 'no CSS in public/');
  for (const f of css) assert.deepEqual(rawFontSizes(await read(f)), [], `${rel(f)}: raw font-size`);
});

test('no raw colour in public/ CSS outside tokens.css (v1: 41 lines)', async () => {
  for (const f of await filesIn(PUBLIC_DIR, '.css')) {
    if (f === TOKENS) continue;
    assert.deepEqual(rawColours(await read(f)), [], `${rel(f)}: raw colour`);
  }
});

test('tokens.css: every colour is written once, as light-dark(light, dark)', async () => {
  const css = await read(TOKENS);
  assert.ok(lightDarkCalls(css).length >= 15, 'expected the v1 colour set (~17 tokens)');
  assert.deepEqual(tokenColourProblems(css), []);
});

test('tokens.css: the 5 role sizes and 2 grid sizes exist and all scale with --font-scale', async () => {
  const css = await read(TOKENS);
  for (const t of ['--fs-reading', '--fs-secondary', '--fs-ui', '--fs-chrome', '--fs-micro', '--fs-grid', '--fs-grid-head']) {
    assert.match(css, new RegExp(`${t}\\s*:`), `${t} is missing`);
  }
  assert.match(css, /--font-scale\s*:\s*1\s*;/);
  assert.deepEqual(unscaledSizes(css), []);
});

test('tokens.css: system, light and dark each set color-scheme; no prefers-color-scheme block', async () => {
  const css = stripComments(await read(TOKENS));
  assert.match(css, /:root\s*\{[^}]*color-scheme\s*:\s*light dark/, ':root default must follow the OS');
  for (const [theme, scheme] of [['system', 'light dark'], ['light', 'light'], ['dark', 'dark']]) {
    const re = new RegExp(`:root\\[data-theme="${theme}"\\]\\s*\\{[^}]*color-scheme\\s*:\\s*${scheme}\\s*;`);
    assert.match(css, re, `data-theme="${theme}" must set color-scheme: ${scheme}`);
  }
  assert.doesNotMatch(css, /prefers-color-scheme/);
  assert.doesNotMatch(css, /aurora|glass/i, 'aurora and glass are cut (spec §4)');
});

test('fonts: system stack only, no @font-face, no @import, no http(s) URL in public/ CSS or HTML', async () => {
  const css = stripComments(await read(TOKENS));
  assert.match(css, /--font-sans\s*:\s*system-ui\b/);
  assert.match(css, /--font-mono\s*:\s*ui-monospace\b/);
  for (const f of [...await filesIn(PUBLIC_DIR, '.css'), ...await filesIn(PUBLIC_DIR, '.html')]) {
    const text = await read(f);
    assert.doesNotMatch(text, /@font-face|@import/i, `${rel(f)}: no web fonts / imports`);
    assert.doesNotMatch(text, /https?:\/\//i, `${rel(f)}: an external URL (CSP is 'self')`);
  }
});

test('base.css: body uses the tokens', async () => {
  const css = stripComments(await read(BASE));
  const body = css.match(/(?:^|\n)\s*body\s*\{([^}]*)\}/)?.[1] ?? '';
  for (const t of ['var(--font-sans)', 'var(--fs-reading)', 'var(--bg)', 'var(--text)']) assert.ok(body.includes(t), `body has no ${t}`);
});

test('index.html links tokens.css then base.css, and starts on data-theme="system"', async () => {
  const html = await read(path.join(PUBLIC_DIR, 'index.html'));
  const links = [...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"/gi)].map((m) => m[1]);
  assert.deepEqual(links.slice(0, 2), ['styles/tokens.css', 'styles/base.css']);
  assert.match(html, /<html\b[^>]*data-theme="system"/);
});
