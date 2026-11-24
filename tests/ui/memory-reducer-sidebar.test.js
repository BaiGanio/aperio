// T3.4b - memory state additions for the sidebar (spec S3.4b §2.2, §2.5).

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { importPublic } from './ui-helpers.js';

let reduceMemories;
let initialMemories;
before(async () => {
  ({ reduceMemories, initialMemories } = await importPublic('state/memory-reducer.js'));
});

const row = (id, over = {}) => ({ id, type: 'fact', title: id, content: 'c ' + id, createdAt: '2026-11-24T08:00:00.000Z', updatedAt: '2026-11-24T08:00:00.000Z', ...over });
const list = (s, rows) => reduceMemories(s, { type: 'memories', rows, total: rows.length });

test('loaded is false until the first list, then true', () => {
  const s = initialMemories();
  assert.equal(s.loaded, false);
  assert.equal(list(s, []).loaded, true);
});

test('@open with an id marks that row (the sidebar click); @open without one marks none', () => {
  let s = reduceMemories(list(initialMemories(), [row('a')]), { type: '@open', id: 'a' });
  assert.equal(s.focus, 'a');
  assert.equal(s.open, true);
  s = reduceMemories(s, { type: '@close' });
  assert.equal(s.focus, null);
  assert.equal(reduceMemories(s, { type: '@open' }).focus, null);
});

test('fresh: rows new or changed since the last list are "saved" / "changed"; the first list marks none', () => {
  let s = list(initialMemories(), [row('a'), row('b')]);
  assert.deepEqual(s.fresh, {});
  s = list(s, [row('n'), row('a', { content: 'new', updatedAt: '2026-11-24T09:00:00.000Z' }), row('b')]);
  assert.deepEqual(s.fresh, { n: 'saved', a: 'changed' });
});

test('@seen (the next turn starts) clears fresh', () => {
  let s = list(list(initialMemories(), [row('a')]), [row('a'), row('n')]);
  s = reduceMemories(s, { type: '@seen' });
  assert.deepEqual(s.fresh, {});
});
