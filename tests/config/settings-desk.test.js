// T3.5 - the settings desk: what the settings dialog may read and write (spec S3.5 §2).
// Ported from v1 (archive/v1-final): tests/integration/routes/settings-tier0-guard.test.js
// (#530: a Tier-0 write is refused), settings-mask.test.js (a secret is stored but never
// returned; unset -> configured false), settings-roundtrip.test.js (save -> read back).
// v2 change: no REST; the desk returns rows the session sends on the socket.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REGISTRY } from '../../src/config/registry.js';
import { readConfig } from '../../src/config/read-config.js';
import { createSettingsDesk, groupOf } from '../../src/config/settings-desk.js';

function memStore(seed = {}) {
  const m = new Map(Object.entries(seed));
  return {
    map: m,
    async all() { return Object.fromEntries([...m].sort()); },
    async set(k, v) { m.set(k, v); },
    async remove(k) { return m.delete(k); },
  };
}

function setup({ env = {}, seed = {}, registry = REGISTRY } = {}) {
  const settings = memStore(seed);
  const running = readConfig({ env, settings: seed, registry });
  const reload = (s) => readConfig({ env, settings: s, registry });
  const desk = createSettingsDesk({ settings, running: running.values, reload, registry });
  return { desk, settings };
}
const rowOf = (rows, key) => rows.find((r) => r.key === key);

test('list: one row per Tier-1 key (23 today), no Tier-0 key', async () => {
  const { desk } = setup();
  const { rows, precedence } = await desk.list();
  const tier1 = REGISTRY.filter((e) => e.tier === 1).map((e) => e.key);
  assert.deepEqual(rows.map((r) => r.key), tier1);
  for (const k of ['PORT', 'HOST', 'SQLITE_PATH', 'APERIO_ALLOWED_PATHS', 'WS_MAX_FRAME_BYTES', 'APERIO_CONFIG_PRECEDENCE']) {
    assert.equal(rowOf(rows, k), undefined, k);
  }
  assert.equal(precedence, 'db');
});

test('a row: key, group, type, help, default, running, source, restart (+ options, min, max when set)', async () => {
  const { desk } = setup();
  const { rows } = await desk.list();
  const top = rowOf(rows, 'RECALL_TOP_K');
  assert.deepEqual(top, { key: 'RECALL_TOP_K', group: 'Memory', type: 'int', help: top.help, default: '5', running: '5', source: 'default', restart: false, min: 1, max: 10 });
  const log = rowOf(rows, 'LOG_LEVEL');
  assert.deepEqual(log.options, ['error', 'warn', 'info', 'debug']);
  assert.equal(rowOf(rows, 'OPEN_BROWSER').running, 'on', 'a bool shows as on / off');
});

test('groups by prefix: Model, Memory, Context, Files, App', () => {
  assert.equal(groupOf('LLAMACPP_MODEL'), 'Model');
  assert.equal(groupOf('LLAMA_CACHE'), 'Model');
  assert.equal(groupOf('EMBEDDING_MODEL'), 'Memory');
  assert.equal(groupOf('TRANSFORMERS_CACHE'), 'Memory');
  assert.equal(groupOf('RECALL_MIN_SCORE'), 'Memory');
  assert.equal(groupOf('REMEMBER_DUP_SCORE'), 'Memory');
  assert.equal(groupOf('LIST_LIMIT'), 'Memory');
  assert.equal(groupOf('CONTEXT_TRIM_AT_PCT'), 'Context');
  assert.equal(groupOf('FILE_READ_MAX_BYTES'), 'Files');
  assert.equal(groupOf('LOG_LEVEL'), 'App');
});

test('save: stored as the trimmed string; the row says saved + restart, running unchanged', async () => {
  const { desk, settings } = setup();
  assert.deepEqual(await desk.save('RECALL_TOP_K', ' 8 '), { ok: true });
  assert.equal(settings.map.get('RECALL_TOP_K'), '8');
  const row = rowOf((await desk.list()).rows, 'RECALL_TOP_K');
  assert.equal(row.saved, '8');
  assert.equal(row.source, 'db');
  assert.equal(row.running, '5');
  assert.equal(row.restart, true);
});

test('restart is true only when the value after a restart differs from the running one', async () => {
  const { desk } = setup({ seed: { RECALL_TOP_K: '8' } });
  let row = rowOf((await desk.list()).rows, 'RECALL_TOP_K');
  assert.equal(row.running, '8');
  assert.equal(row.restart, false, 'saved = running: nothing to apply');
  await desk.save('RECALL_TOP_K', '5');
  row = rowOf((await desk.list()).rows, 'RECALL_TOP_K');
  assert.equal(row.restart, true);
});

test('#530 port: a Tier-0 key is refused; the store is unchanged', async () => {
  const { desk, settings } = setup();
  for (const key of ['PORT', 'SQLITE_PATH', 'APERIO_ALLOWED_PATHS', 'APERIO_CONFIG_PRECEDENCE', 'WS_MAX_CLIENTS']) {
    const r = await desk.save(key, '1');
    assert.equal(r.ok, false, key);
    assert.match(r.error, /Tier-0|env only/);
  }
  assert.equal(settings.map.size, 0);
});

test('unknown key, bad int, bad select, bad bool, out of range: refused with the reason; store unchanged', async () => {
  const { desk, settings } = setup();
  const cases = [['NO_SUCH_KEY', '1', /unknown/], ['LLAMACPP_THREADS', 'four', /integer/], ['LOG_LEVEL', 'loud', /one of/],
    ['OPEN_BROWSER', 'maybe', /on\/off/], ['RECALL_TOP_K', '-5', /1-10/], ['CONTEXT_TRIM_AT_PCT', '120', /range|-/]];
  for (const [key, value, why] of cases) {
    const r = await desk.save(key, value);
    assert.equal(r.ok, false, key);
    assert.match(r.error, why, key);
  }
  assert.equal(settings.map.size, 0);
});

test('Reset: an empty value deletes the saved row (back to .env or the default)', async () => {
  const { desk, settings } = setup({ seed: { RECALL_TOP_K: '8' } });
  assert.deepEqual(await desk.save('RECALL_TOP_K', '  '), { ok: true });
  assert.equal(settings.map.has('RECALL_TOP_K'), false);
  const row = rowOf((await desk.list()).rows, 'RECALL_TOP_K');
  assert.equal(row.saved, undefined);
  assert.equal(row.source, 'default');
  assert.equal(row.restart, true, 'running is still 8');
  assert.deepEqual(await desk.save('LOG_LEVEL', ''), { ok: true }, 'reset with nothing saved is fine');
});

test('env mode: .env sets the key -> source env; a saved value is kept but does not apply', async () => {
  const env = { APERIO_CONFIG_PRECEDENCE: 'env', EMBEDDING_THREADS: '3' };
  const { desk } = setup({ env });
  await desk.save('EMBEDDING_THREADS', '4');
  const { rows, precedence } = await desk.list();
  assert.equal(precedence, 'env');
  const row = rowOf(rows, 'EMBEDDING_THREADS');
  assert.equal(row.source, 'env');
  assert.equal(row.saved, '4');
  assert.equal(row.restart, false);
});

test('db mode: a saved value beats .env (source db)', async () => {
  const { desk } = setup({ env: { EMBEDDING_THREADS: '3' } });
  assert.equal(rowOf((await desk.list()).rows, 'EMBEDDING_THREADS').source, 'env');
  await desk.save('EMBEDDING_THREADS', '4');
  assert.equal(rowOf((await desk.list()).rows, 'EMBEDDING_THREADS').source, 'db');
});

test('secret (stub registry): stored, but its value is in no row; configured true / false', async () => {
  const SECRET = 'sk-live-very-secret-123';
  const registry = [
    ...REGISTRY,
    { key: 'TEST_API_KEY', tier: 1, type: 'text', default: '', secret: true, help: 'A test secret.' },
  ];
  const { desk, settings } = setup({ registry });
  let row = rowOf((await desk.list()).rows, 'TEST_API_KEY');
  assert.deepEqual(row, { key: 'TEST_API_KEY', group: 'App', type: 'text', help: 'A test secret.', source: 'default', restart: false, secret: true, configured: false });
  assert.deepEqual(await desk.save('TEST_API_KEY', SECRET), { ok: true });
  assert.equal(settings.map.get('TEST_API_KEY'), SECRET);
  const listed = await desk.list();
  row = rowOf(listed.rows, 'TEST_API_KEY');
  assert.equal(row.configured, true);
  assert.equal(JSON.stringify(listed).includes(SECRET), false, 'the secret is in no frame');
  for (const f of ['default', 'running', 'saved']) assert.equal(f in row, false, f);
});

test('secret with a bad value: the refusal never echoes it', async () => {
  const registry = [...REGISTRY, { key: 'TEST_PIN', tier: 1, type: 'int', default: '0', min: 0, max: 9999, secret: true, help: 'pin' }];
  const { desk } = setup({ registry });
  const r = await desk.save('TEST_PIN', 'hunter2');
  assert.equal(r.ok, false);
  assert.equal(r.error.includes('hunter2'), false);
});

test('a store failure on save or list throws (the session logs it and sends setting_failed)', async () => {
  const { desk, settings } = setup();
  settings.set = async () => { throw new Error('disk full'); };
  await assert.rejects(desk.save('RECALL_TOP_K', '6'), /disk full/);
  settings.all = async () => { throw new Error('disk gone'); };
  await assert.rejects(desk.list(), /disk gone/);
});
