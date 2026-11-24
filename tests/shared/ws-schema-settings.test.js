// T3.5 - the settings frames in the shared schema (spec S3.5 §2 Interface, decision 3a, AP8).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseClientFrame, encodeClientFrame, encodeServerFrame, parseServerFrame, CLIENT_TYPES, SERVER_TYPES } from '../../src/shared/ws-schema.js';

test('client: settings_list {} and setting_save { key, value } encode and parse', () => {
  for (const msg of [{ type: 'settings_list' }, { type: 'setting_save', key: 'RECALL_TOP_K', value: '8' }, { type: 'setting_save', key: 'LOG_LEVEL', value: '' }]) {
    const raw = encodeClientFrame(msg);
    const p = parseClientFrame(raw);
    assert.equal(p.ok, true, JSON.stringify(p));
    assert.deepEqual(p.msg, msg);
  }
});

test('client: setting_save needs key and value; extra fields and long values are refused', () => {
  assert.equal(parseClientFrame(JSON.stringify({ type: 'setting_save', key: 'X' })).error.code, 'missing_field');
  assert.equal(parseClientFrame(JSON.stringify({ type: 'setting_save', key: 'X', value: '1', tier: 0 })).error.code, 'extra_field');
  assert.equal(parseClientFrame(JSON.stringify({ type: 'setting_save', key: 'X', value: 'v'.repeat(4097) })).error.code, 'bad_field');
  assert.equal(parseClientFrame(JSON.stringify({ type: 'setting_save', key: 'K'.repeat(65), value: '1' })).error.code, 'bad_field');
  assert.equal(parseClientFrame(JSON.stringify({ type: 'setting_save', key: 'X', value: 8 })).error.code, 'bad_field');
  assert.throws(() => encodeClientFrame({ type: 'settings_list', all: true }));
});

test('server: settings { rows, precedence } encodes; rows capped at 64', () => {
  const msg = { type: 'settings', rows: [{ key: 'RECALL_TOP_K' }], precedence: 'db' };
  assert.deepEqual(parseServerFrame(encodeServerFrame(msg)).msg, msg);
  assert.throws(() => encodeServerFrame({ type: 'settings', rows: [] }), /precedence/);
  assert.throws(() => encodeServerFrame({ type: 'settings', rows: Array.from({ length: 65 }, () => ({})), precedence: 'db' }));
});

test('the setting error codes fit the error frame', () => {
  for (const code of ['setting_rejected', 'setting_failed']) {
    assert.doesNotThrow(() => encodeServerFrame({ type: 'error', code, message: 'x' }));
  }
});

test('S3.5 adds exactly 2 client and 1 server type', () => {
  assert.deepEqual(Object.keys(CLIENT_TYPES).filter((t) => t.startsWith('setting')), ['settings_list', 'setting_save']);
  assert.deepEqual(Object.keys(SERVER_TYPES).filter((t) => t.startsWith('setting')), ['settings']);
});
