// T3.5 - <aperio-settings> holds no subscription after removal (S3.0 leak rule), and
// the static rules for its file and CSS (AP7, L-C11). Rendering is checked in the browser.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { importPublic, installDomStub, PUBLIC_DIR } from './ui-helpers.js';

let SettingsPanel, createStore, initialSettings;
before(async () => {
  installDomStub();
  ({ SettingsPanel } = await importPublic('components/settings-panel.js'));
  ({ createStore } = await importPublic('state/store.js'));
  ({ initialSettings } = await importPublic('state/settings-reducer.js'));
});

const store = () => createStore({ connection: 'open', settings: initialSettings() });
const fakeSvc = { open() {}, close() {}, save: () => true, reset: () => true };
const read = (rel) => readFile(path.join(PUBLIC_DIR, rel), 'utf8');
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

test('<aperio-settings>: subscribes while attached, 0 after removal, again after re-attach', () => {
  const s = store();
  const el = new SettingsPanel();
  el.store = s;
  el.settings = fakeSvc;
  el.connectedCallback();
  assert.ok(s.subscriberCount() >= 1);
  el.disconnectedCallback();
  assert.equal(s.subscriberCount(), 0);
  el.connectedCallback();
  el.disconnectedCallback();
  assert.equal(s.subscriberCount(), 0);
});

test('<aperio-settings>: 100 mounts and removes leave nothing behind', () => {
  const s = store();
  for (let i = 0; i < 100; i++) {
    const el = new SettingsPanel();
    el.store = s;
    el.settings = fakeSvc;
    el.connectedCallback();
    el.disconnectedCallback();
  }
  assert.equal(s.subscriberCount(), 0);
});

test('the component file is <= 500 lines, never imports a service, never uses innerHTML', async () => {
  const js = await read('components/settings-panel.js');
  assert.ok(js.split('\n').length <= 500);
  assert.doesNotMatch(js, /from\s*['"][^'"]*services\//);
  assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML|\.style\./);
});

test('settings.css: light DOM, every selector starts with aperio-settings', async () => {
  const css = stripComments(await read('styles/settings.css'));
  const flat = css.replace(/@media[^{]*\{/g, '');
  const preludes = [...flat.matchAll(/([^{}]+)\{[^}]*\}/g)].map((m) => m[1].trim()).filter(Boolean);
  assert.ok(preludes.length >= 10, 'expected the dialog rules');
  for (const p of preludes) {
    for (const sel of p.split(',')) assert.match(sel.trim(), /^aperio-settings\b/, 'unscoped selector: ' + sel.trim());
  }
});

test('index.html links styles/settings.css', async () => {
  assert.match(await read('index.html'), /href="styles\/settings\.css"/);
});
