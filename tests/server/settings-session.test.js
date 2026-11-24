// T3.5 - the session answers the settings dialog (spec S3.5 §2, §2.8).

import { describe, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createChatSession, createTurnGate } from '../../src/server/chat-session.js';
import { encodeServerFrame } from '../../src/shared/ws-schema.js';
import { fakeRunner, quietLog, waitFor } from './socket-helpers.js';

const ROWS = [{ key: 'RECALL_TOP_K', group: 'Memory', type: 'int', help: 'h', default: '5', running: '5', source: 'default', restart: false }];

function fakeSettings(over = {}) {
  return {
    list: mock.fn(async () => ({ rows: ROWS, precedence: 'db' })),
    save: mock.fn(async () => ({ ok: true })),
    ...over,
  };
}
function setup({ settings = fakeSettings(), gate = createTurnGate(), runner = fakeRunner() } = {}) {
  const sent = [];
  const send = (m) => { encodeServerFrame(m); sent.push(m); };
  const log = quietLog();
  const session = createChatSession({ runner, gate, send, log, memories: null, settings });
  return { session, sent, log, settings, gate };
}
const last = (sent, type) => sent.filter((f) => f.type === type).at(-1);

describe('settings', () => {
  test('settings_list -> { type: settings, rows, precedence }', async () => {
    const { session, sent } = setup();
    session.handle({ type: 'settings_list' });
    await waitFor(() => last(sent, 'settings'), 1000, 'settings');
    assert.deepEqual(last(sent, 'settings'), { type: 'settings', rows: ROWS, precedence: 'db' });
  });

  test('setting_save ok -> the desk runs once with key and value, then a fresh list', async () => {
    const { session, sent, settings } = setup();
    session.handle({ type: 'setting_save', key: 'RECALL_TOP_K', value: '8' });
    await waitFor(() => last(sent, 'settings'), 1000, 'settings');
    assert.deepEqual(settings.save.mock.calls.map((c) => c.arguments), [['RECALL_TOP_K', '8']]);
  });

  test('refused -> error setting_rejected with the reason, no turnId, no list', async () => {
    const settings = fakeSettings({ save: async () => ({ ok: false, error: 'config: RECALL_TOP_K from settings: expected 1-10, got "-5"' }) });
    const { session, sent } = setup({ settings });
    session.handle({ type: 'setting_save', key: 'RECALL_TOP_K', value: '-5' });
    await waitFor(() => last(sent, 'error'), 1000, 'error');
    const e = last(sent, 'error');
    assert.equal(e.code, 'setting_rejected');
    assert.match(e.message, /1-10/);
    assert.equal(e.turnId, undefined);
    assert.equal(last(sent, 'settings'), undefined);
  });

  test('the desk throws -> logged AND sent as setting_failed (AP5)', async () => {
    const settings = fakeSettings({ save: async () => { throw new Error('disk full'); }, list: async () => { throw new Error('disk gone'); } });
    const { session, sent, log } = setup({ settings });
    session.handle({ type: 'setting_save', key: 'RECALL_TOP_K', value: '6' });
    session.handle({ type: 'settings_list' });
    await waitFor(() => sent.filter((f) => f.type === 'error').length === 2, 1000, '2 errors');
    assert.deepEqual(sent.map((f) => f.code), ['setting_failed', 'setting_failed']);
    assert.equal(log.error.mock.callCount(), 2);
  });

  test('no desk wired -> not_ready', () => {
    const { session, sent } = setup({ settings: null });
    session.handle({ type: 'settings_list' });
    assert.equal(last(sent, 'error').code, 'not_ready');
  });

  test('a save while a turn runs is allowed (it does not touch the running turn) and does not take the gate', async () => {
    const gate = createTurnGate();
    const { session, sent, settings } = setup({ gate });
    session.handle({ type: 'chat', turnId: 't1', text: 'hang' });
    await waitFor(() => gate.holder !== null, 1000, 'turn running');
    session.handle({ type: 'setting_save', key: 'RECALL_TOP_K', value: '8' });
    await waitFor(() => last(sent, 'settings'), 1000, 'settings');
    assert.equal(settings.save.mock.callCount(), 1);
    assert.equal(gate.holder !== null, true, 'the turn still holds the gate');
    session.handle({ type: 'stop', turnId: 't1' });
    await waitFor(() => last(sent, 'turn_complete'), 1000, 'turn end');
  });

  test('after close, a late answer is dropped', async () => {
    let release;
    const settings = fakeSettings({ list: () => new Promise((r) => { release = () => r({ rows: ROWS, precedence: 'db' }); }) });
    const { session, sent } = setup({ settings });
    session.handle({ type: 'settings_list' });
    session.close();
    release();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(last(sent, 'settings'), undefined);
  });
});
