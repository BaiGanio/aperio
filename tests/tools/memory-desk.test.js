// T3.4 - the memory desk: what the memory table may do to the store (spec S3.4 §2.6).
// The table's edit and delete run the same tool code as the model's update and
// forget, so a user edit gets the same secret check, fresh vector and history row.
// A real in-memory store and a fake 64-dim hash embedder (as memory-tools-edit.test.js).

import { describe, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { openStore } from '../../src/store/open-store.js';
import { createMemoryDesk, LIST_MAX } from '../../src/tools/memory-desk.js';

const DIMS = 64;
const SIG = 'fake|64|test';
const CONFIG = Object.freeze({ REMEMBER_DUP_SCORE: 80, RECALL_TOP_K: 5, LIST_LIMIT: 20 });
const quiet = () => ({ error: mock.fn(), warn: mock.fn(), info: mock.fn() });
const MISSING = '00000000-0000-4000-8000-000000000000';

function vectorFor(text) {
  const bytes = createHash('sha512').update(String(text)).digest();
  const v = Array.from({ length: DIMS }, (_, i) => bytes[i % bytes.length] - 127.5 + i * 0.01);
  const norm = Math.hypot(...v);
  return Float32Array.from(v.map((x) => x / norm));
}
const fakeEmbedder = () => {
  const embed = mock.fn(async (t) => vectorFor(t));
  return { sig: SIG, dims: DIMS, embed, embedQuery: embed };
};

async function setup() {
  const store = await openStore({ path: ':memory:', dims: DIMS, log: quiet() });
  const embedder = fakeEmbedder();
  const desk = createMemoryDesk({ store, embedder, config: CONFIG, log: quiet() });
  return { store, embedder, desk };
}
const add = (store, content, createdAt) =>
  store.insert({ type: 'fact', title: content.slice(0, 20), content, source: 'tool', ...(createdAt ? { createdAt } : {}) },
    vectorFor(content), SIG);

describe('list (v1 sendMemories cases, cut to v2)', () => {
  test('rows newest first, with exactly the 6 fields the table shows; total is the row count', async () => {
    const { store, desk } = await setup();
    await add(store, 'Old fact about tea.', '2026-01-01T00:00:00.000Z');
    await add(store, 'New fact about coffee.', '2026-11-01T00:00:00.000Z');
    const r = await desk.list();
    assert.equal(r.total, 2);
    assert.deepEqual(r.rows.map((x) => x.content), ['New fact about coffee.', 'Old fact about tea.']);
    assert.deepEqual(Object.keys(r.rows[0]).sort(), ['content', 'createdAt', 'id', 'title', 'type', 'updatedAt']);
    await store.close();
  });

  test('an empty store gives rows: [] and total 0', async () => {
    const { store, desk } = await setup();
    assert.deepEqual(await desk.list(), { rows: [], total: 0 });
    await store.close();
  });

  test('more than 200 rows: 200 newest are sent, total says how many there are (decision 3a)', async () => {
    const { store, desk } = await setup();
    assert.equal(LIST_MAX, 200);
    for (let i = 0; i < 205; i++) {
      await store.insert({ type: 'fact', title: 'row ' + i, content: 'Row number ' + i + '.', source: 'tool',
        createdAt: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString() });
    }
    const r = await desk.list();
    assert.equal(r.rows.length, 200);
    assert.equal(r.total, 205);
    assert.equal(r.rows[0].content, 'Row number 204.');
    await store.close();
  });
});

describe('update (the model\'s update tool, run for the user)', () => {
  test('same id, new text, a fresh vector, one history row with the old text', async () => {
    const { store, embedder, desk } = await setup();
    const row = await add(store, 'My dentist is Dr. Ivanova.');
    embedder.embed.mock.resetCalls();
    const r = await desk.update(row.id, 'My dentist is Dr. Petrova.');
    assert.equal(r.ok, true);
    assert.equal(r.id, row.id);
    const now = await store.getById(row.id);
    assert.equal(now.content, 'My dentist is Dr. Petrova.');
    assert.equal(embedder.embed.mock.callCount(), 1, 'the new text is embedded');
    assert.equal((await store.counts()).embedded, 1, 'the row keeps a vector');
    const hist = await store.history(row.id);
    assert.equal(hist.length, 1);
    assert.equal(hist[0].content, 'My dentist is Dr. Ivanova.');
    await store.close();
  });

  test('a secret is refused with the tool\'s message; the row does not change', async () => {
    const { store, desk } = await setup();
    const row = await add(store, 'Uses the staging server for tests.');
    const r = await desk.update(row.id, 'The staging key is sk-live-4f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c.');
    assert.equal(r.ok, false);
    assert.match(r.error, /secret/i);
    assert.equal((await store.getById(row.id)).content, 'Uses the staging server for tests.');
    assert.equal((await store.history(row.id)).length, 0);
    await store.close();
  });

  test('an unknown id or empty text is refused, nothing written', async () => {
    const { store, desk } = await setup();
    const row = await add(store, 'A fact.');
    assert.equal((await desk.update(MISSING, 'x is y.')).ok, false);
    assert.equal((await desk.update(row.id, '   ')).ok, false);
    assert.equal((await store.getById(row.id)).content, 'A fact.');
    await store.close();
  });

  test('content over the store limit (8000) is refused with a length message (store throws, desk answers)', async () => {
    const { store, desk } = await setup();
    const row = await add(store, 'A fact.');
    const r = await desk.update(row.id, 'a '.repeat(4001));
    assert.equal(r.ok, false);
    assert.match(r.error, /8000/);
    await store.close();
  });
});

describe('remove (the model\'s forget tool; v1 handleDeleteMemory cases)', () => {
  test('the row, its vector and its history go in one step (L-C13)', async () => {
    const { store, desk } = await setup();
    const row = await add(store, 'Will be forgotten.');
    await desk.update(row.id, 'Will be forgotten soon.');
    const r = await desk.remove(row.id);
    assert.equal(r.ok, true);
    assert.equal(await store.getById(row.id), null);
    assert.deepEqual(await store.counts(), { total: 0, embedded: 0 });
    assert.equal((await store.history(row.id)).length, 0);
    await store.close();
  });

  test('an unknown id → ok: false with the tool\'s hint; nothing else removed', async () => {
    const { store, desk } = await setup();
    await add(store, 'Stays.');
    const r = await desk.remove(MISSING);
    assert.equal(r.ok, false);
    assert.match(r.error, /No memory with id/);
    assert.equal((await store.counts()).total, 1);
    await store.close();
  });
});
