// T3.5 - the Settings DB (spec S3.5 §2.1-2.2, decision 1a).
// Ported from v1 tests/integration/db/contract/settings.test.js (archive/v1-final):
// missing key, set, overwrite, list, delete-reports-existence. v2 change: values are
// plain strings (the registry parses them), not JSON. New: migration 002 on a DB
// made by S2.3, and the read-only boot read (readSettingsFile).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile, copyFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { openStore } from '../../src/store/open-store.js';
import { readSettingsFile } from '../../src/store/settings-store.js';

const quiet = { warn() {}, info() {} };
const MIGRATIONS = fileURLToPath(new URL('../../src/store/migrations/', import.meta.url));

async function withTemp(fn) {
  const root = await mkdtemp(join(tmpdir(), 'aperio-settings-'));
  try {
    return await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('contract: missing key is absent; set, overwrite, list; remove reports whether it existed', async () => {
  const store = await openStore({ path: ':memory:', dims: 4, log: quiet });
  try {
    assert.deepEqual(await store.settings.all(), {});
    await store.settings.set('RECALL_TOP_K', '7');
    assert.deepEqual(await store.settings.all(), { RECALL_TOP_K: '7' });
    await store.settings.set('RECALL_TOP_K', '8');
    await store.settings.set('LOG_LEVEL', 'debug');
    assert.deepEqual(await store.settings.all(), { LOG_LEVEL: 'debug', RECALL_TOP_K: '8' });
    assert.equal(await store.settings.remove('RECALL_TOP_K'), true);
    assert.equal(await store.settings.remove('RECALL_TOP_K'), false);
    assert.deepEqual(await store.settings.all(), { LOG_LEVEL: 'debug' });
  } finally {
    await store.close();
  }
});

test('the store keeps strings as they are (no JSON, no type change)', async () => {
  const store = await openStore({ path: ':memory:', dims: 4, log: quiet });
  try {
    await store.settings.set('LLAMACPP_MODEL', 'unsloth/x-GGUF:Q4_K_XL');
    await store.settings.set('OPEN_BROWSER', 'off');
    const all = await store.settings.all();
    assert.equal(all.LLAMACPP_MODEL, 'unsloth/x-GGUF:Q4_K_XL');
    assert.equal(all.OPEN_BROWSER, 'off');
  } finally {
    await store.close();
  }
});

test('migration 002 runs once on a DB that S2.3 made (only 001 applied); memories stay', () => withTemp(async (root) => {
  const only001 = join(root, 'm1');
  await mkdir(only001);
  await copyFile(join(MIGRATIONS, '001_memories.sql'), join(only001, '001_memories.sql'));
  const path = join(root, 'old.db');
  const old = await openStore({ path, dims: 4, log: quiet, migrationsDir: only001 });
  await old.insert({ type: 'fact', title: 'Coffee', content: 'Black.' }, [1, 0, 0, 0], 'sig');
  await old.close();

  const files = (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql')).sort();
  assert.deepEqual(files, ['001_memories.sql', '002_settings.sql']);
  const now = await openStore({ path, dims: 4, log: quiet });
  const applied = now.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
  assert.deepEqual(applied, files);
  assert.deepEqual(await now.counts(), { total: 1, embedded: 1 });
  await now.settings.set('LOG_LEVEL', 'warn');
  await now.close();
  const again = await openStore({ path, dims: 4, log: quiet });
  assert.deepEqual(await again.settings.all(), { LOG_LEVEL: 'warn' });
  await again.close();
}));

test('boot read: no file, :memory: and a DB with no settings table all give {}', () => withTemp(async (root) => {
  assert.deepEqual(await readSettingsFile(join(root, 'nope', 'a.db')), {});
  assert.deepEqual(await readSettingsFile(':memory:'), {});
  const bare = join(root, 'bare.db');
  const db = new Database(bare);
  db.exec('CREATE TABLE other (id INTEGER)');
  db.close();
  assert.deepEqual(await readSettingsFile(bare), {});
  // reading a missing file must not create it
  await assert.rejects(readFile(join(root, 'nope', 'a.db')), { code: 'ENOENT' });
}));

test('boot read: returns the saved values and never writes the file', () => withTemp(async (root) => {
  const path = join(root, 'a.db');
  const store = await openStore({ path, dims: 4, log: quiet });
  await store.settings.set('RECALL_TOP_K', '6');
  await store.close();
  const before = await readFile(path);
  assert.deepEqual(await readSettingsFile(path), { RECALL_TOP_K: '6' });
  assert.ok((await readFile(path)).equals(before), 'the DB file is unchanged');
}));

test('boot read: a file that is not SQLite throws (no silent {}: AP5)', () => withTemp(async (root) => {
  const path = join(root, 'junk.db');
  await writeFile(path, 'this is not a database, just text that is long enough to have a header'.repeat(10));
  await assert.rejects(readSettingsFile(path));
}));
