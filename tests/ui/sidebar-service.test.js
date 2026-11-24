// T3.4b - the sidebar service (spec S3.4b §2, decision 1a): open / closed and the closed
// groups survive a reload through localStorage; with no storage (or one that throws) it
// falls back to open. The phone drawer is never saved. It never touches the DOM.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { importPublic } from './ui-helpers.js';

let createSidebarService;
let createStore;
before(async () => {
  ({ createSidebarService } = await importPublic('services/sidebar-service.js'));
  ({ createStore } = await importPublic('state/store.js'));
});

function memStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), map: m };
}
const throwing = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
const setup = (storage) => {
  const store = createStore({ sidebar: null });
  const svc = createSidebarService({ store, storage });
  return { store, svc, s: () => store.get('sidebar') };
};

test('defaults: open on wide screens, drawer closed, no group closed, none expanded', () => {
  const { s } = setup(memStorage());
  assert.deepEqual(s(), { open: true, drawer: false, closed: [], expanded: [] });
});

test('toggle (wide) flips open and saves it; a new service reads it back (reload)', () => {
  const storage = memStorage();
  const a = setup(storage);
  a.svc.toggle(false);
  assert.equal(a.s().open, false);
  const b = setup(storage);
  assert.equal(b.s().open, false);
});

test('toggle (narrow) flips only the drawer, which is never saved', () => {
  const storage = memStorage();
  const a = setup(storage);
  a.svc.toggle(true);
  assert.equal(a.s().drawer, true);
  assert.equal(a.s().open, true);
  a.svc.closeDrawer();
  assert.equal(a.s().drawer, false);
  a.svc.toggle(true);
  assert.equal(setup(storage).s().drawer, false);
});

test('closed groups are saved and read back; show more is not saved', () => {
  const storage = memStorage();
  const a = setup(storage);
  a.svc.toggleGroup('project');
  a.svc.toggleGroup('person');
  a.svc.toggleGroup('person');
  a.svc.showMore('fact');
  assert.deepEqual(a.s().closed, ['project']);
  assert.deepEqual(a.s().expanded, ['fact']);
  assert.deepEqual(setup(storage).s(), { open: true, drawer: false, closed: ['project'], expanded: [] });
});

test('no storage, a throwing storage, or junk in it -> open, nothing closed, no throw', () => {
  for (const storage of [null, throwing, memStorage({ 'aperio.sidebar.open': 'maybe', 'aperio.sidebar.closed': '{bad json' })]) {
    const { svc, s } = setup(storage);
    assert.deepEqual(s(), { open: true, drawer: false, closed: [], expanded: [] });
    assert.doesNotThrow(() => { svc.toggle(false); svc.toggleGroup('fact'); });
  }
});

test('only known type names are kept from storage (bounded, AP6)', () => {
  const { s } = setup(memStorage({ 'aperio.sidebar.closed': JSON.stringify(['fact', 'x'.repeat(500), 'person', 42]) }));
  assert.deepEqual(s().closed, ['fact', 'person']);
});
