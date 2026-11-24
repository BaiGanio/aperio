// T3.2 - static rules for the page frame (spec S3.2 §2, §3 "Node").
// The T3.1 rules (tokens.test.js) already cover layout.css: no raw size, no raw colour.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { PUBLIC_DIR, REPO } from './ui-helpers.js';

const read = (f) => readFile(f, 'utf8');
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** WCAG relative luminance of #rrggbb. */
function lum(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
/** [light, dark] of a light-dark(#hex, #hex) token. */
function pair(css, name) {
  const m = css.match(new RegExp(name + '\\s*:\\s*light-dark\\(\\s*(#[0-9a-f]{6})\\s*,\\s*(#[0-9a-f]{6})\\s*\\)', 'i'));
  assert.ok(m, name + ' must be light-dark(#rrggbb, #rrggbb)');
  return [m[1], m[2]];
}

test('index.html links tokens, base, layout first (then part styles); still one <aperio-app> and one script', async () => {
  const html = await read(path.join(PUBLIC_DIR, 'index.html'));
  const links = [...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"/gi)].map((m) => m[1]);
  assert.deepEqual(links.slice(0, 3), ['styles/tokens.css', 'styles/base.css', 'styles/layout.css']);
  assert.ok(links.includes('styles/chat.css'), 'S3.3 chat styles');
  assert.equal((html.match(/<aperio-app\b/g) ?? []).length, 1);
  assert.equal((html.match(/<script\b/g) ?? []).length, 1);
  assert.doesNotMatch(html, /<(header|main|aside|nav)\b/i, 'components build the frame, not index.html');
});

test('a favicon is served from public/ (a 404 would be a console error)', async () => {
  const html = await read(path.join(PUBLIC_DIR, 'index.html'));
  const href = html.match(/<link\b[^>]*rel="icon"[^>]*href="([^"]+)"/i)?.[1];
  assert.ok(href, 'no <link rel="icon">');
  assert.doesNotMatch(href, /^(data:|https?:)/, 'CSP is self: the icon must be a file');
  await assert.doesNotReject(read(path.join(PUBLIC_DIR, href)));
});

test('status tokens --ok, --warn, --danger: light-dark(), contrast >= 3 on the chip and panel backgrounds', async () => {
  const css = stripComments(await read(path.join(PUBLIC_DIR, 'styles', 'tokens.css')));
  const backs = ['--bg-hover', '--bg-panel'].map((n) => pair(css, n));
  for (const name of ['--ok', '--warn', '--danger']) {
    const [l, d] = pair(css, name);
    for (const [bl, bd] of backs) {
      assert.ok(contrast(l, bl) >= 3, name + ' light ' + l + ' on ' + bl + ': ' + contrast(l, bl).toFixed(2));
      assert.ok(contrast(d, bd) >= 3, name + ' dark ' + d + ' on ' + bd + ': ' + contrast(d, bd).toFixed(2));
    }
  }
});

test('layout.css: light DOM, so every selector starts with a component element name', async () => {
  const css = stripComments(await read(path.join(PUBLIC_DIR, 'styles', 'layout.css')));
  const flat = css.replace(/@(keyframes)[^{]*\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g, '').replace(/@media[^{]*\{/g, '');
  const preludes = [...flat.matchAll(/([^{}]+)\{[^}]*\}/g)].map((m) => m[1].trim()).filter(Boolean);
  assert.ok(preludes.length >= 5, 'expected the frame rules');
  for (const p of preludes) {
    for (const sel of p.split(',')) assert.match(sel.trim(), /^aperio-[a-z-]+\b/, 'unscoped selector: ' + sel.trim());
  }
});

test('Playwright is its own tier: a script, a config, and no spec file that node --test would pick up', async () => {
  const pkg = JSON.parse(await read(path.join(REPO, 'package.json')));
  assert.ok(pkg.devDependencies['@playwright/test'], '@playwright/test dev dependency');
  assert.match(pkg.scripts['test:browser'] ?? '', /^playwright test\b/);
  assert.doesNotMatch(pkg.scripts.test, /playwright/);
  await assert.doesNotReject(read(path.join(REPO, 'playwright.config.js')));
  const files = await readdir(path.join(REPO, 'tests', 'browser'), { recursive: true });
  assert.ok(files.some((f) => f.endsWith('.spec.js')), 'no browser spec');
  assert.ok(!files.some((f) => /\.test\.[cm]?js$/.test(f)), 'a .test.js in tests/browser would run under node --test');
});
