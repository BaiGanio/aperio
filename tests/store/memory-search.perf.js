// T2.3 - store search speed at 10 000 rows (moved out of memory-search.test.js, 2026-11-24).
//
// Why a separate file: `node --test` runs test files in parallel. Under that load the
// max reached 62-77 ms (3 of 5 full runs failed) while the same test alone gives
// max ~10 ms (check-me.md, 2026-11-24). A max-latency bar measures the machine, not
// the code, when other files share the CPU. So this file is not in the default
// `*.test.js` glob; `npm test` runs it alone, after the parallel suite. The bar stays 50 ms.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { openStore } from '../../src/store/open-store.js';

const quiet = { warn() {}, info() {} };
const open = (dims = 4) => openStore({ path: ':memory:', dims, log: quiet });
const fact = (title, content, over = {}) => ({ type: 'fact', title, content, ...over });

// --- 10 000 rows: measured, not assumed (L-C16: report the max) -------------------

test('10 000 rows: hybrid top-5 search max <= 50 ms over 120 runs; never more rows than limit', async (t) => {
  const DIMS = 1024;
  const store = await open(DIMS);
  let seed = 42;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const WORDS = 'memory project decision coffee database sqlite model budget recall token prefix cache meeting Sofia garden bicycle ключ памет проект решение кафе server deploy test harness eval vector search index config port bug fix lesson plan ledger store embed provider tool skill window socket schema'.split(' ');
  const words = (n) => Array.from({ length: n }, () => WORDS[Math.floor(rnd() * WORDS.length)]).join(' ');
  const vec = () => Float32Array.from({ length: DIMS }, () => rnd() - 0.5);

  const t0 = performance.now();
  for (let i = 0; i < 10_000; i++) await store.insert(fact(words(6), words(60)), vec(), 'sig');
  const insertMs = performance.now() - t0;

  for (let i = 0; i < 10; i++) await store.search({ query: words(3), queryEmbedding: vec(), limit: 5 });
  const times = [];
  for (let i = 0; i < 120; i++) {
    const query = words(3);
    const queryEmbedding = vec();
    const start = performance.now();
    const hits = await store.search({ query, queryEmbedding, mode: 'auto', limit: 5 });
    times.push(performance.now() - start);
    assert.ok(hits.length <= 5);
  }
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  const max = Math.max(...times);
  t.diagnostic(`10k rows x ${DIMS} dims: insert ${Math.round(insertMs)} ms · hybrid mean ${mean.toFixed(2)} ms · max ${max.toFixed(2)} ms (v1: mean 8.28, max 9.19)`);
  // 50 ms, not 25 (developer, 2026-11-11): under the parallel `npm test` the max
  // reached 31-36 ms with no code change (2 of 5 runs failed). Mean stays ~11 ms.
  assert.ok(max <= 50, `max ${max.toFixed(2)} ms`);
  await store.close();
});
