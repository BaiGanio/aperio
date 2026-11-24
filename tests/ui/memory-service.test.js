// T3.4 - the memory service (spec S3.4 §2.7 and "how the table and the model stay
// in step"): builds the three client frames, feeds frames to the reducer, refreshes
// after a model write only while the table is open. It never touches the DOM.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { importPublic } from './ui-helpers.js';
import { encodeClientFrame } from '../../src/shared/ws-schema.js';

let createMemoryService;
let createStore;
let initialMemories;
let initialChat;
before(async () => {
  ({ createMemoryService } = await importPublic('services/memory-service.js'));
  ({ createStore } = await importPublic('state/store.js'));
  ({ initialMemories } = await importPublic('state/memory-reducer.js'));
  ({ initialChat } = await importPublic('state/chat-reducer.js'));
});

function setup({ connection = 'open', postOk = true, busy = false } = {}) {
  const store = createStore({ connection, lastFrame: null, lastError: null, chat: { ...initialChat(), busy }, memories: initialMemories() });
  const posted = [];
  const post = (m) => { encodeClientFrame(m); posted.push(m); return postOk; };
  const mem = createMemoryService({ store, post });
  return { store, posted, mem };
}
const ROW = { id: 'm1', type: 'fact', title: 'Coffee', content: 'Black.', createdAt: '2026-11-24T08:00:00.000Z', updatedAt: '2026-11-24T08:00:00.000Z' };
const frame = (store, f) => store.set('lastFrame', f);

test('open: posts memories_list, state is open + loading; close: state closed', () => {
  const { store, posted, mem } = setup();
  mem.open();
  assert.deepEqual(posted, [{ type: 'memories_list' }]);
  assert.equal(store.get('memories').open, true);
  assert.equal(store.get('memories').loading, true);
  frame(store, { type: 'memories', rows: [ROW], total: 1 });
  assert.equal(store.get('memories').loading, false);
  mem.close();
  assert.equal(store.get('memories').open, false);
});

test('edit: posts memory_update {id, content} (trimmed) and marks the row pending', () => {
  const { store, posted, mem } = setup();
  mem.open();
  frame(store, { type: 'memories', rows: [ROW], total: 1 });
  assert.equal(mem.edit('m1', '  Black, one sugar.  '), true);
  assert.deepEqual(posted.at(-1), { type: 'memory_update', id: 'm1', content: 'Black, one sugar.' });
  assert.deepEqual(store.get('memories').pending, { id: 'm1', op: 'edit' });
});

test('drop: posts memory_delete {id} and marks the row pending', () => {
  const { store, posted, mem } = setup();
  mem.open();
  assert.equal(mem.drop('m1'), true);
  assert.deepEqual(posted.at(-1), { type: 'memory_delete', id: 'm1' });
  assert.deepEqual(store.get('memories').pending, { id: 'm1', op: 'delete' });
});

test('writes refused: empty text, a write already pending, socket closed, a turn running (1a), post failed', () => {
  let s = setup();
  assert.equal(s.mem.edit('m1', '   '), false);
  assert.equal(s.mem.drop('m1'), true);
  assert.equal(s.mem.drop('m2'), false, 'one pending write at a time');
  s = setup({ connection: 'closed' });
  assert.equal(s.mem.drop('m1'), false);
  s = setup({ busy: true });
  assert.equal(s.mem.edit('m1', 'x'), false);
  assert.equal(s.mem.drop('m1'), false);
  assert.equal(s.posted.length, 0);
  s = setup({ postOk: false });
  assert.equal(s.mem.drop('m1'), false);
  assert.equal(s.store.get('memories').pending, null, 'nothing pending when the post failed');
});

test('model → table: an ok remember/update/forget in a turn refreshes at turn_complete, only while open', () => {
  const { store, posted, mem } = setup();
  mem.open();
  frame(store, { type: 'memories', rows: [ROW], total: 1 });
  const before = posted.length;
  frame(store, { type: 'tool_result', turnId: 't1', id: 'c1', name: 'forget', ok: true });
  assert.equal(posted.length, before, 'not mid-turn');
  frame(store, { type: 'turn_complete', turnId: 't1', status: 'completed' });
  assert.deepEqual(posted.slice(before), [{ type: 'memories_list' }]);
});

test('no refresh: a failed tool, a read-only tool, or a closed table', () => {
  const { store, posted, mem } = setup();
  mem.open();
  const before = posted.length;
  frame(store, { type: 'tool_result', turnId: 't1', id: 'c1', name: 'update', ok: false });
  frame(store, { type: 'tool_result', turnId: 't1', id: 'c2', name: 'recall', ok: true });
  frame(store, { type: 'tool_result', turnId: 't1', id: 'c3', name: 'list', ok: true });
  frame(store, { type: 'turn_complete', turnId: 't1', status: 'completed' });
  assert.equal(posted.length, before);
  mem.close();
  frame(store, { type: 'tool_result', turnId: 't2', id: 'c4', name: 'remember', ok: true });
  frame(store, { type: 'turn_complete', turnId: 't2', status: 'completed' });
  assert.equal(posted.length, before, 'closed: the next open loads fresh rows anyway');
});

test('the socket drops with a write pending → "connection lost" on the row; back open while the table is open → refresh', () => {
  const { store, posted, mem } = setup();
  mem.open();
  mem.drop('m1');
  store.set('connection', 'closed');
  assert.deepEqual(store.get('memories').error, { id: 'm1', message: 'Not sent: connection lost.' });
  const before = posted.length;
  store.set('connection', 'open');
  assert.deepEqual(posted.slice(before), [{ type: 'memories_list' }]);
});

test('filter: sets the filter text in the store', () => {
  const { store, mem } = setup();
  mem.filter('coffee');
  assert.equal(store.get('memories').filter, 'coffee');
});

test('dispose drops every store subscription the service holds', () => {
  const { store, mem } = setup();
  assert.ok(store.subscriberCount() > 0);
  mem.dispose();
  assert.equal(store.subscriberCount(), 0);
});
