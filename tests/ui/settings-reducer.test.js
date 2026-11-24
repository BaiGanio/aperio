// T3.5 - the settings dialog state as a pure (state, frame) -> state (spec S3.5 §2).

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { importPublic } from './ui-helpers.js';

let reduceSettings, initialSettings, SETTING_ERROR_CODES, MAX_SETTING_ROWS, restartCount;
let reduceChat, initialChat;
before(async () => {
  ({ reduceSettings, initialSettings, SETTING_ERROR_CODES, MAX_SETTING_ROWS, restartCount } = await importPublic('state/settings-reducer.js'));
  ({ reduceChat, initialChat } = await importPublic('state/chat-reducer.js'));
});

const ROW = (key, over = {}) => ({ key, group: 'Memory', type: 'int', help: 'h', default: '5', running: '5', source: 'default', restart: false, ...over });

test('initial: closed, empty, db precedence; the error codes are named once', () => {
  const s = initialSettings();
  assert.deepEqual(s, { open: false, loading: false, loaded: false, rows: [], precedence: 'db', pending: null, errors: {}, error: null });
  assert.deepEqual([...SETTING_ERROR_CODES], ['setting_rejected', 'setting_failed']);
});

test('@open -> loading; settings frame -> rows + precedence, loaded', () => {
  let s = reduceSettings(initialSettings(), { type: '@open' });
  assert.equal(s.open, true);
  assert.equal(s.loading, true);
  s = reduceSettings(s, { type: 'settings', rows: [ROW('RECALL_TOP_K')], precedence: 'env' });
  assert.equal(s.loading, false);
  assert.equal(s.loaded, true);
  assert.equal(s.precedence, 'env');
  assert.equal(s.rows.length, 1);
});

test('@pending marks the key; the answer clears it; a refusal puts the error on that row', () => {
  let s = reduceSettings({ ...initialSettings(), open: true }, { type: '@pending', key: 'RECALL_TOP_K' });
  assert.equal(s.pending, 'RECALL_TOP_K');
  s = reduceSettings(s, { type: 'error', code: 'setting_rejected', message: 'expected 1-10' });
  assert.equal(s.pending, null);
  assert.deepEqual(s.errors, { RECALL_TOP_K: 'expected 1-10' });
  s = reduceSettings(s, { type: '@pending', key: 'RECALL_TOP_K' });
  assert.deepEqual(s.errors, {}, 'a new try clears the old error');
  s = reduceSettings(s, { type: 'settings', rows: [ROW('RECALL_TOP_K', { saved: '8', restart: true })], precedence: 'db' });
  assert.equal(s.pending, null);
  assert.deepEqual(s.errors, {});
});

test('an error with no pending save goes to the dialog line; chat errors and memory errors are ignored', () => {
  let s = reduceSettings(initialSettings(), { type: 'error', code: 'setting_failed', message: 'disk gone' });
  assert.equal(s.error, 'disk gone');
  const before = s;
  assert.equal(reduceSettings(before, { type: 'error', code: 'busy', message: 'x', turnId: 't' }), before);
  assert.equal(reduceSettings(before, { type: 'error', code: 'memory_failed', message: 'x' }), before);
});

test('@lost with a save pending -> "Not sent: connection lost." on that row', () => {
  let s = reduceSettings(initialSettings(), { type: '@pending', key: 'LOG_LEVEL' });
  s = reduceSettings(s, { type: '@lost' });
  assert.equal(s.pending, null);
  assert.match(s.errors.LOG_LEVEL, /connection lost/);
});

test('@close keeps rows, drops errors', () => {
  let s = reduceSettings({ ...initialSettings(), open: true, rows: [ROW('A')], errors: { A: 'x' }, error: 'y' }, { type: '@close' });
  assert.equal(s.open, false);
  assert.equal(s.rows.length, 1);
  assert.deepEqual(s.errors, {});
  assert.equal(s.error, null);
});

test('rows are capped (AP6); restartCount counts rows that wait for a restart', () => {
  const rows = Array.from({ length: MAX_SETTING_ROWS + 5 }, (_, i) => ROW('K' + i, { restart: i < 3 }));
  const s = reduceSettings(initialSettings(), { type: 'settings', rows, precedence: 'db' });
  assert.equal(s.rows.length, MAX_SETTING_ROWS);
  assert.equal(restartCount(s), 3);
});

test('never mutates its input; unknown frames return the same state', () => {
  const s = Object.freeze(initialSettings());
  assert.equal(reduceSettings(s, { type: 'token', text: 'x' }), s);
  assert.equal(reduceSettings(s, null), s);
  assert.doesNotThrow(() => reduceSettings(s, { type: '@open' }));
});

test('the chat reducer skips setting errors (they belong to the dialog, not to a turn)', () => {
  const c = initialChat();
  assert.equal(reduceChat(c, { type: 'error', code: 'setting_rejected', message: 'x' }), c);
});
