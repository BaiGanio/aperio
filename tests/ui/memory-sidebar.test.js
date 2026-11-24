// T3.4b - <aperio-sidebar> holds no subscription after removal (the S3.0 leak rule),
// and the static rules for its CSS and the frame (spec S3.4b §2, AP7, L-C11).

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { importPublic, installDomStub, PUBLIC_DIR } from './ui-helpers.js';

let MemorySidebar;
let createStore;
let initialMemories;
before(async () => {
  installDomStub();
  ({ MemorySidebar } = await importPublic('components/memory-sidebar.js'));
  ({ createStore } = await importPublic('state/store.js'));
  ({ initialMemories } = await importPublic('state/memory-reducer.js'));
});

const store = () => createStore({ connection: 'open', memories: initialMemories(), sidebar: { open: true, drawer: false, closed: [], expanded: [] } });
const fakeMem = { open() {}, openAt() {}, filter() {} };
const fakeSide = { toggle() {}, closeDrawer() {}, toggleGroup() {}, showMore() {} };
const read = (rel) => readFile(path.join(PUBLIC_DIR, rel), 'utf8');
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

test('<aperio-sidebar>: subscribes while attached, 0 after removal, again after re-attach; 100 mounts leave nothing', () => {
  const s = store();
  const el = new MemorySidebar();
  Object.assign(el, { store: s, memories: fakeMem, sidebar: fakeSide });
  el.connectedCallback();
  assert.ok(s.subscriberCount() >= 1);
  el.disconnectedCallback();
  assert.equal(s.subscriberCount(), 0);
  for (let i = 0; i < 100; i++) {
    const e = new MemorySidebar();
    Object.assign(e, { store: s, memories: fakeMem, sidebar: fakeSide });
    e.connectedCallback();
    e.disconnectedCallback();
  }
  assert.equal(s.subscriberCount(), 0);
});

test('the sidebar never writes: no edit / drop call in its file; no service import (S3.0 rule)', async () => {
  const js = await read('components/memory-sidebar.js');
  assert.doesNotMatch(js, /\.(edit|drop)\(/);
  assert.doesNotMatch(js, /from\s*['"][^'"]*services\//);
  assert.ok(js.split('\n').length <= 500);
});

test('sidebar.css: every selector starts with a component element name; index.html links it', async () => {
  const css = stripComments(await read('styles/sidebar.css'));
  const flat = css.replace(/@media[^{]*\{/g, '');
  const preludes = [...flat.matchAll(/([^{}]+)\{[^}]*\}/g)].map((m) => m[1].trim()).filter(Boolean);
  assert.ok(preludes.length >= 10);
  for (const p of preludes) for (const sel of p.split(',')) assert.match(sel.trim(), /^aperio-[a-z-]+\b/, 'unscoped: ' + sel.trim());
  assert.match(await read('index.html'), /href="styles\/sidebar\.css"/);
});

test('layout.css styles the chat one level down, inside .app-body (the preview bug)', async () => {
  const css = stripComments(await read('styles/layout.css'));
  assert.match(css, /aperio-app\s*>\s*\.app-body\s*>\s*\.app-main/);
  assert.doesNotMatch(css, /aperio-app\s*>\s*\.app-main/);
});
