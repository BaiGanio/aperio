// T3.5 - the settings service: builds settings_list / setting_save, feeds the reducer.
// It writes only when the user presses Save or Reset. It never touches the DOM.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { importPublic } from './ui-helpers.js';
import { encodeClientFrame } from '../../src/shared/ws-schema.js';

let createSettingsService, createStore, initialSettings;
before(async () => {
  ({ createSettingsService } = await importPublic('services/settings-service.js'));
  ({ createStore } = await importPublic('state/store.js'));
  ({ initialSettings } = await importPublic('state/settings-reducer.js'));
});

function setup({ connection = 'open', postOk = true } = {}) {
  const store = createStore({ connection, lastFrame: null, settings: initialSettings() });
  const posted = [];
  const post = (m) => { encodeClientFrame(m); posted.push(m); return postOk; };
  const svc = createSettingsService({ store, post });
  return { store, posted, svc };
}

test('open posts settings_list; close closes', () => {
  const { store, posted, svc } = setup();
  svc.open();
  assert.deepEqual(posted, [{ type: 'settings_list' }]);
  assert.equal(store.get('settings').open, true);
  store.set('lastFrame', { type: 'settings', rows: [], precedence: 'db' });
  assert.equal(store.get('settings').loaded, true);
  svc.close();
  assert.equal(store.get('settings').open, false);
});

test('save posts setting_save { key, value } and marks the key pending; reset sends an empty value', () => {
  const { store, posted, svc } = setup();
  assert.equal(svc.save('RECALL_TOP_K', '8'), true);
  assert.deepEqual(posted.at(-1), { type: 'setting_save', key: 'RECALL_TOP_K', value: '8' });
  assert.equal(store.get('settings').pending, 'RECALL_TOP_K');
  store.set('lastFrame', { type: 'settings', rows: [], precedence: 'db' });
  assert.equal(svc.reset('RECALL_TOP_K'), true);
  assert.deepEqual(posted.at(-1), { type: 'setting_save', key: 'RECALL_TOP_K', value: '' });
});

test('save refused: socket closed, a save already pending, a value over 4096 chars, post failed', () => {
  assert.equal(setup({ connection: 'closed' }).svc.save('A', '1'), false);
  const one = setup();
  one.svc.save('A', '1');
  assert.equal(one.svc.save('B', '2'), false);
  assert.equal(setup().svc.save('A', 'x'.repeat(4097)), false);
  const failed = setup({ postOk: false });
  assert.equal(failed.svc.save('A', '1'), false);
  assert.equal(failed.store.get('settings').pending, null);
});

test('no list on connect while closed; the dialog open + reconnect -> one fresh list', () => {
  const { store, posted, svc } = setup({ connection: 'connecting' });
  store.set('connection', 'open');
  assert.equal(posted.length, 0, 'the dialog is closed: nothing to load');
  svc.open();
  store.set('connection', 'closed');
  store.set('connection', 'open');
  assert.deepEqual(posted.map((m) => m.type), ['settings_list', 'settings_list']);
});

test('socket drops with a save pending -> connection lost on the row', () => {
  const { store, svc } = setup();
  svc.save('LOG_LEVEL', 'debug');
  store.set('connection', 'closed');
  assert.match(store.get('settings').errors.LOG_LEVEL, /connection lost/);
});

test('dispose drops every subscription', () => {
  const { store, svc } = setup();
  assert.ok(store.subscriberCount() >= 1);
  svc.dispose();
  assert.equal(store.subscriberCount(), 0);
});
