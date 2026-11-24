// T3.4 - the session answers the memory table (spec S3.4 §2.6, §4 decision 1a).
// Ported from v1 tests/unit/handlers/ws/memories.test.js (sendMemories,
// handleDeleteMemory) at archive/v1-final, cut to v2: one session object, a desk
// instead of callTool. v2 change: a store error is SENT as an error frame (v1 only
// logged it, so the table hung on "Loading…" - AP5).

import { describe, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createChatSession, createTurnGate } from '../../src/server/chat-session.js';
import { encodeServerFrame } from '../../src/shared/ws-schema.js';
import { fakeRunner, quietLog, waitFor } from './socket-helpers.js';

const ROW = Object.freeze({ id: 'm1', type: 'fact', title: 'Coffee', content: 'Black, no sugar.', createdAt: '2026-11-24T08:00:00.000Z', updatedAt: '2026-11-24T08:00:00.000Z' });

function fakeDesk(over = {}) {
  return {
    list: mock.fn(async () => ({ rows: [ROW], total: 1 })),
    update: mock.fn(async (id) => ({ ok: true, id, message: 'Updated.' })),
    remove: mock.fn(async (id) => ({ ok: true, id, message: 'Forgotten.' })),
    ...over,
  };
}
function setup({ memories = fakeDesk(), runner = fakeRunner(), gate = createTurnGate() } = {}) {
  const sent = [];
  // Every frame goes through the real encoder, as ws-edge does: a bad frame throws here.
  const send = (m) => { encodeServerFrame(m); sent.push(m); };
  const log = quietLog();
  const session = createChatSession({ runner, gate, send, log, memories });
  return { session, sent, log, memories, gate, runner };
}
const last = (sent, type) => sent.filter((f) => f.type === type).at(-1);
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('memories_list', () => {
  test('answers { type: memories, rows, total }', async () => {
    const { session, sent } = setup();
    session.handle({ type: 'memories_list' });
    await waitFor(() => last(sent, 'memories'), 1000, 'memories');
    assert.deepEqual(last(sent, 'memories'), { type: 'memories', rows: [ROW], total: 1 });
  });

  test('an empty store answers rows: [] and total 0', async () => {
    const { session, sent } = setup({ memories: fakeDesk({ list: async () => ({ rows: [], total: 0 }) }) });
    session.handle({ type: 'memories_list' });
    await waitFor(() => last(sent, 'memories'), 1000, 'memories');
    assert.deepEqual(last(sent, 'memories'), { type: 'memories', rows: [], total: 0 });
  });

  test('a store error is logged AND sent as memory_failed (v1 only logged)', async () => {
    const { session, sent, log } = setup({ memories: fakeDesk({ list: async () => { throw new Error('disk gone'); } }) });
    session.handle({ type: 'memories_list' });
    await waitFor(() => last(sent, 'error'), 1000, 'error');
    assert.equal(last(sent, 'error').code, 'memory_failed');
    assert.equal(last(sent, 'error').turnId, undefined, 'a memory error belongs to no turn');
    assert.ok(log.error.mock.callCount() >= 1);
  });

  test('no desk wired (tests, old callers) → not_ready, as before S3.4', () => {
    const { session, sent } = setup({ memories: null }); // undefined would pick the default desk
    session.handle({ type: 'memories_list' });
    assert.equal(last(sent, 'error').code, 'not_ready');
  });
});

describe('memory_delete / memory_update', () => {
  test('delete runs the desk once, then sends a fresh list', async () => {
    const { session, sent, memories } = setup();
    session.handle({ type: 'memory_delete', id: 'm1' });
    await waitFor(() => last(sent, 'memories'), 1000, 'memories');
    assert.deepEqual(memories.remove.mock.calls.map((c) => c.arguments[0]), ['m1']);
  });

  test('update passes id and content, then sends a fresh list', async () => {
    const { session, sent, memories } = setup();
    session.handle({ type: 'memory_update', id: 'm1', content: 'Black, one sugar.' });
    await waitFor(() => last(sent, 'memories'), 1000, 'memories');
    assert.deepEqual(memories.update.mock.calls[0].arguments, ['m1', 'Black, one sugar.']);
  });

  test('ok: false from the tool → memory_rejected with the tool\'s own words; no list sent', async () => {
    const memories = fakeDesk({ remove: async () => ({ ok: false, error: 'No memory with id m9. Call recall or list to find the id.' }) });
    const { session, sent } = setup({ memories });
    session.handle({ type: 'memory_delete', id: 'm9' });
    await waitFor(() => last(sent, 'error'), 1000, 'error');
    assert.equal(last(sent, 'error').code, 'memory_rejected');
    assert.match(last(sent, 'error').message, /No memory with id m9/);
    assert.equal(last(sent, 'memories'), undefined);
  });

  test('the desk throws → memory_failed, logged', async () => {
    const memories = fakeDesk({ update: async () => { throw new Error('locked'); } });
    const { session, sent, log } = setup({ memories });
    session.handle({ type: 'memory_update', id: 'm1', content: 'x' });
    await waitFor(() => last(sent, 'error'), 1000, 'error');
    assert.equal(last(sent, 'error').code, 'memory_failed');
    assert.ok(log.error.mock.callCount() >= 1);
  });

  test('decision 1a: a write while a turn runs → memory_busy; the desk is not called', async () => {
    const gate = createTurnGate();
    const a = setup({ gate });
    a.session.handle({ type: 'chat', turnId: 't1', text: 'hang' });
    await waitFor(() => gate.holder !== null, 1000, 'turn running');
    const b = setup({ gate });
    b.session.handle({ type: 'memory_delete', id: 'm1' });
    b.session.handle({ type: 'memory_update', id: 'm1', content: 'x' });
    await settle();
    assert.deepEqual(b.sent.map((f) => f.code), ['memory_busy', 'memory_busy']);
    assert.equal(b.memories.remove.mock.callCount() + b.memories.update.mock.callCount(), 0);
    a.session.handle({ type: 'stop' });
    await waitFor(() => gate.holder === null, 1000, 'turn ended');
  });

  test('reading the list while a turn runs is fine (only writes wait)', async () => {
    const gate = createTurnGate();
    const a = setup({ gate });
    a.session.handle({ type: 'chat', turnId: 't1', text: 'hang' });
    await waitFor(() => gate.holder !== null, 1000, 'turn running');
    const b = setup({ gate });
    b.session.handle({ type: 'memories_list' });
    await waitFor(() => last(b.sent, 'memories'), 1000, 'memories');
    a.session.handle({ type: 'stop' });
    await waitFor(() => gate.holder === null, 1000, 'turn ended');
  });

  test('a chat that arrives while a write runs gets busy: one writer at a time', async () => {
    let release;
    const memories = fakeDesk({ remove: () => new Promise((r) => { release = () => r({ ok: true, id: 'm1' }); }) });
    const { session, sent } = setup({ memories });
    session.handle({ type: 'memory_delete', id: 'm1' });
    await waitFor(() => typeof release === 'function', 1000, 'write started');
    session.handle({ type: 'chat', turnId: 't2', text: 'hello' });
    await settle();
    assert.equal(sent.find((f) => f.type === 'error' && f.turnId === 't2')?.code, 'busy');
    release();
    await waitFor(() => last(sent, 'memories'), 1000, 'memories');
  });

  test('after close, a late write answer sends nothing', async () => {
    let release;
    const memories = fakeDesk({ remove: () => new Promise((r) => { release = () => r({ ok: true, id: 'm1' }); }) });
    const { session, sent } = setup({ memories });
    session.handle({ type: 'memory_delete', id: 'm1' });
    await waitFor(() => typeof release === 'function', 1000, 'write started');
    session.close();
    release();
    await settle();
    await settle();
    assert.equal(sent.length, 0);
  });
});
