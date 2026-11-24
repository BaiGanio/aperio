// T3.5 - boot reads the Settings DB before config (spec S3.5 §2.2). Before S3.5,
// npm start passed settings = {}: a saved value was never read.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootConfig } from '../../src/boot/boot-config.js';
import { openStore } from '../../src/store/open-store.js';

const quiet = { warn() {}, info() {} };

test('the saved value reaches config (source db); the reader gets config SQLITE_PATH', async () => {
  const seen = [];
  const c = await bootConfig({
    envPath: join(tmpdir(), 'no-such-dir', '.env'),
    log: quiet,
    readSettings: async (p) => { seen.push(p); return { RECALL_TOP_K: '7' }; },
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0], c.values.SQLITE_PATH);
  assert.equal(c.values.RECALL_TOP_K, 7);
  assert.equal(c.sources.RECALL_TOP_K, 'db');
});

test('end to end with a real DB file named in .env (skipped if the shell sets SQLITE_PATH)', { skip: Boolean(globalThis.process.env.SQLITE_PATH) }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'aperio-boot-'));
  try {
    const db = join(root, 'a.db');
    const store = await openStore({ path: db, dims: 4, log: quiet });
    await store.settings.set('LIST_LIMIT', '9');
    await store.close();
    const envPath = join(root, '.env');
    await writeFile(envPath, 'SQLITE_PATH=' + db + '\n');
    const c = await bootConfig({ envPath, log: quiet });
    assert.equal(c.values.LIST_LIMIT, 9);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a bad saved value stops boot with the key name (no silent fallback)', async () => {
  await assert.rejects(
    bootConfig({ envPath: join(tmpdir(), 'no-such-dir', '.env'), log: quiet, readSettings: async () => ({ RECALL_TOP_K: '99' }) }),
    /RECALL_TOP_K/,
  );
});
