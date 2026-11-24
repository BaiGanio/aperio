// T3.2 - <aperio-status> shows the connection word and leaks no subscription
// (spec S3.2 §2.3). These are the four S3.0 app-shell cases (T3.0), moved here
// unchanged in substance: S3.2 moves the connection word from <aperio-app> to the chip.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { importPublic, installDomStub } from './ui-helpers.js';

let StatusChip;
let createStore;

before(async () => {
  installDomStub();
  ({ StatusChip } = await importPublic('components/status-chip.js'));
  ({ createStore } = await importPublic('state/store.js'));
});

function mount(store) {
  const el = new StatusChip();
  el.store = store;
  el.connectedCallback();
  return el;
}

test('attached: shows the connection word and data-state, and follows the store', () => {
  const store = createStore({ connection: 'connecting' });
  const el = mount(store);
  for (const s of ['connecting', 'open', 'closed']) {
    store.set('connection', s);
    assert.equal(el.textContent, s);
    assert.equal(el.dataset.state, s);
  }
});

test('it is a polite live status region', () => {
  const el = mount(createStore({ connection: 'connecting' }));
  assert.equal(el.getAttribute('role'), 'status');
  assert.equal(el.getAttribute('aria-live'), 'polite');
});

test('removed: subscriberCount is 0 and the chip stops following the store', () => {
  const store = createStore({ connection: 'connecting' });
  const el = mount(store);
  assert.ok(store.subscriberCount() >= 1, 'it subscribes while attached');
  el.disconnectedCallback();
  assert.equal(store.subscriberCount(), 0);
  const text = el.textContent;
  store.set('connection', 'open');
  assert.equal(el.textContent, text);
});

test('attached, removed and attached again: still exactly one live subscription set', () => {
  const store = createStore({ connection: 'connecting' });
  const el = mount(store);
  const live = store.subscriberCount();
  el.disconnectedCallback();
  el.connectedCallback();
  assert.equal(store.subscriberCount(), live);
  el.disconnectedCallback();
  assert.equal(store.subscriberCount(), 0);
});

test('many mounts and removes leave nothing behind', () => {
  const store = createStore({ connection: 'connecting' });
  for (let i = 0; i < 100; i++) mount(store).disconnectedCallback();
  assert.equal(store.subscriberCount(), 0);
});
