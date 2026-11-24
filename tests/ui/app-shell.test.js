// T3.2 - <aperio-app> builds the page frame (spec S3.2 §2.2). Tiny DOM stub, no jsdom.
// S3.0 had the connection word here; S3.2 moved it, with its four leak cases, to
// <aperio-status> (tests/ui/status-chip.test.js). S3.3 replaced the empty state in main
// with <aperio-chat> + <aperio-composer> (the empty state now lives in the chat).

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { importPublic, installDomStub } from './ui-helpers.js';

let AppShell;
let createStore;

before(async () => {
  installDomStub();
  const { StatusChip } = await importPublic('components/status-chip.js');
  globalThis.customElements.define('aperio-status', StatusChip);
  ({ AppShell } = await importPublic('components/app-shell.js'));
  ({ createStore } = await importPublic('state/store.js'));
});

function mount(store) {
  const el = new AppShell();
  el.store = store;
  el.connectedCallback();
  return el;
}
const byClass = (el, cls) => el.children.find((c) => c.className.split(' ').includes(cls));

test('builds header (logo, <aperio-status>, actions slot) then main (<aperio-chat>, <aperio-composer>)', () => {
  const el = mount(createStore({ connection: 'connecting' }));
  assert.deepEqual(el.children.map((c) => c.localName), ['header', 'main']);
  const [header, main] = el.children;
  assert.equal(header.className, 'app-header');
  assert.deepEqual(header.children.map((c) => c.localName), ['div', 'aperio-status', 'div']);
  assert.match(byClass(header, 'app-logo').children.map((c) => c.textContent).join(''), /Aperio/);
  // S3.4 fills the slot (it was empty at S3.2): the memory table button. S3.5 / S3.6 add theirs later.
  assert.deepEqual(byClass(header, 'app-actions').children.map((c) => c.localName), ['aperio-memories']);
  assert.equal(main.className, 'app-main');
  assert.deepEqual(main.children.map((c) => c.localName), ['aperio-chat', 'aperio-composer']);
});

test('hands the store to the chat and the composer, and the chat service to the composer', () => {
  const store = createStore({ connection: 'connecting' });
  const el = new AppShell();
  el.store = store;
  el.chat = { say: () => true, stop: () => true };
  el.connectedCallback();
  const [chat, composer] = el.children[1].children;
  assert.equal(chat.store, store);
  assert.equal(composer.store, store);
  assert.equal(composer.chat, el.chat);
});

test('hands its store to the chip', () => {
  const store = createStore({ connection: 'connecting' });
  const chip = mount(store).children[0].children[1];
  assert.equal(chip.store, store);
});

test('the logo mark is hidden from screen readers', () => {
  const logo = byClass(mount(createStore({ connection: 'connecting' })).children[0], 'app-logo');
  const mark = logo.children.find((c) => c.className === 'app-logo-mark');
  assert.equal(mark.getAttribute('aria-hidden'), 'true');
});

test('attached twice (moved in the page): builds the frame once', () => {
  const el = mount(createStore({ connection: 'connecting' }));
  el.disconnectedCallback?.();
  el.connectedCallback();
  assert.equal(el.children.length, 2);
});

test('the frame itself holds no store subscription (the chip does)', () => {
  const store = createStore({ connection: 'connecting' });
  mount(store);
  assert.equal(store.subscriberCount(), 0);
});
