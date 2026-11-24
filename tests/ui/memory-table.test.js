// T3.4 - <aperio-memories> holds no subscription after removal (the S3.0 leak rule),
// and the static rules for its file and CSS (spec S3.4 §2.7, AP7, L-C11).
// Rendering itself is checked in the browser (tests/browser/memories.spec.js).

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { importPublic, installDomStub, PUBLIC_DIR } from './ui-helpers.js';

let MemoryTable;
let createStore;
let initialMemories;
let initialChat;
before(async () => {
  installDomStub();
  ({ MemoryTable } = await importPublic('components/memory-table.js'));
  ({ createStore } = await importPublic('state/store.js'));
  ({ initialMemories } = await importPublic('state/memory-reducer.js'));
  ({ initialChat } = await importPublic('state/chat-reducer.js'));
});

const store = () => createStore({ connection: 'open', chat: initialChat(), memories: initialMemories() });
const fakeMem = { open() {}, close() {}, edit: () => true, drop: () => true, filter() {} };
const read = (rel) => readFile(path.join(PUBLIC_DIR, rel), 'utf8');
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

test('<aperio-memories>: subscribes while attached, 0 after removal, again after re-attach', () => {
  const s = store();
  const el = new MemoryTable();
  el.store = s;
  el.memories = fakeMem;
  el.connectedCallback();
  assert.ok(s.subscriberCount() >= 1);
  el.disconnectedCallback();
  assert.equal(s.subscriberCount(), 0);
  el.connectedCallback();
  el.disconnectedCallback();
  assert.equal(s.subscriberCount(), 0);
});

test('<aperio-memories>: 100 mounts and removes leave nothing behind', () => {
  const s = store();
  for (let i = 0; i < 100; i++) {
    const el = new MemoryTable();
    el.store = s;
    el.memories = fakeMem;
    el.connectedCallback();
    el.disconnectedCallback();
  }
  assert.equal(s.subscriberCount(), 0);
});

test('the component file is <= 500 lines and never imports a service (AP7, the S3.0 rule)', async () => {
  const js = await read('components/memory-table.js');
  assert.ok(js.split('\n').length <= 500);
  assert.doesNotMatch(js, /from\s*['"][^'"]*services\//);
});

test('memories.css: light DOM, every selector starts with aperio-memories', async () => {
  const css = stripComments(await read('styles/memories.css'));
  const flat = css.replace(/@media[^{]*\{/g, '');
  const preludes = [...flat.matchAll(/([^{}]+)\{[^}]*\}/g)].map((m) => m[1].trim()).filter(Boolean);
  assert.ok(preludes.length >= 10, 'expected the table rules');
  for (const p of preludes) {
    for (const sel of p.split(',')) assert.match(sel.trim(), /^aperio-memories\b/, 'unscoped selector: ' + sel.trim());
  }
});

test('index.html links styles/memories.css; tokens.css has the --backdrop token', async () => {
  const html = await read('index.html');
  assert.match(html, /href="styles\/memories\.css"/);
  assert.match(stripComments(await read('styles/tokens.css')), /--backdrop\s*:\s*light-dark\(/);
});
