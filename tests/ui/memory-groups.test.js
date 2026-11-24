// T3.4b - memories grouped by type (spec S3.4b §2, decision 2b, as v1 memories.js).

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { importPublic } from './ui-helpers.js';

let groupRows;
let GROUP_ORDER;
let PREVIEW_COUNT;
before(async () => {
  ({ groupRows, GROUP_ORDER, PREVIEW_COUNT } = await importPublic('lib/memory-groups.js'));
});

const row = (id, type) => ({ id, type, title: id, content: id, createdAt: '', updatedAt: '' });

test('the v1 order, then the v2-only types; 3 rows shown per group', () => {
  assert.deepEqual(GROUP_ORDER, ['fact', 'preference', 'project', 'decision', 'solution', 'source', 'person', 'inference', 'workflow']);
  assert.equal(PREVIEW_COUNT, 3);
});

test('only types with rows, in that order; rows keep their order inside a group', () => {
  const g = groupRows([row('p1', 'person'), row('f1', 'fact'), row('f2', 'fact'), row('d1', 'decision')], { expanded: [] });
  assert.deepEqual(g.map((x) => x.type), ['fact', 'decision', 'person']);
  assert.deepEqual(g[0].rows.map((r) => r.id), ['f1', 'f2']);
  assert.equal(g[0].count, 2);
});

test('more than 3: the first 3 shown, hidden = the rest; expanded shows all', () => {
  const rows = ['a', 'b', 'c', 'd', 'e'].map((id) => row(id, 'fact'));
  let [fact] = groupRows(rows, { expanded: [] });
  assert.deepEqual(fact.rows.map((r) => r.id), ['a', 'b', 'c']);
  assert.equal(fact.hidden, 2);
  [fact] = groupRows(rows, { expanded: ['fact'] });
  assert.equal(fact.rows.length, 5);
  assert.equal(fact.hidden, 0);
});

test('while filtering, every match shows (no "show more")', () => {
  const rows = ['a', 'b', 'c', 'd'].map((id) => row(id, 'fact'));
  const [fact] = groupRows(rows, { expanded: [], filtering: true });
  assert.equal(fact.rows.length, 4);
  assert.equal(fact.hidden, 0);
});

test('an unknown type gets its own group at the end (no row is lost)', () => {
  const g = groupRows([row('x', 'mystery'), row('f', 'fact')], { expanded: [] });
  assert.deepEqual(g.map((x) => x.type), ['fact', 'mystery']);
});
