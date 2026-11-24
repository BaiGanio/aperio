// T3.4 - the memory table state as a pure (state, frame) -> state (spec S3.4 §2.7).
// The row changes only when the server says so: no optimistic remove (v1 hid a row
// before forget answered, so a failed delete still looked done).

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { importPublic } from './ui-helpers.js';

let reduceMemories;
let initialMemories;
let visibleRows;
let MAX_ROWS;
let MEMORY_ERROR_CODES;
before(async () => {
  ({ reduceMemories, initialMemories, visibleRows, MAX_ROWS, MEMORY_ERROR_CODES } = await importPublic('state/memory-reducer.js'));
});

const row = (id, over = {}) => ({ id, type: 'fact', title: 'T ' + id, content: 'Content ' + id, createdAt: '2026-11-24T08:00:00.000Z', updatedAt: '2026-11-24T08:00:00.000Z', ...over });
const loaded = (rows = [row('a'), row('b')], total = rows.length) =>
  reduceMemories(reduceMemories(initialMemories(), { type: '@open' }), { type: 'memories', rows, total });

test('initial state is closed and empty; the memory error codes are named once', () => {
  const s = initialMemories();
  assert.equal(s.open, false);
  assert.deepEqual(s.rows, []);
  assert.equal(s.pending, null);
  assert.deepEqual([...MEMORY_ERROR_CODES].sort(), ['memory_busy', 'memory_failed', 'memory_rejected']);
});

test('@open → loading; memories frame → rows, total, not loading', () => {
  const s1 = reduceMemories(initialMemories(), { type: '@open' });
  assert.equal(s1.open, true);
  assert.equal(s1.loading, true);
  const s2 = reduceMemories(s1, { type: 'memories', rows: [row('a')], total: 340 });
  assert.equal(s2.loading, false);
  assert.equal(s2.total, 340);
  assert.deepEqual(s2.rows.map((r) => r.id), ['a']);
});

test('a memories frame with no total counts the rows', () => {
  const s = reduceMemories(initialMemories(), { type: 'memories', rows: [row('a'), row('b')] });
  assert.equal(s.total, 2);
});

test('rows are capped at MAX_ROWS (200, AP6), even if a frame carries more', () => {
  assert.equal(MAX_ROWS, 200);
  const many = Array.from({ length: 250 }, (_, i) => row('r' + i));
  assert.equal(loaded(many, 250).rows.length, 200);
});

test('@close keeps the rows but ends edit mode', () => {
  let s = reduceMemories(loaded(), { type: '@edit', id: 'a' });
  assert.equal(s.editing, 'a');
  s = reduceMemories(s, { type: '@close' });
  assert.equal(s.open, false);
  assert.equal(s.editing, null);
  assert.equal(s.rows.length, 2);
});

test('@edit / @cancel: one row in edit mode at a time', () => {
  let s = reduceMemories(loaded(), { type: '@edit', id: 'a' });
  s = reduceMemories(s, { type: '@edit', id: 'b' });
  assert.equal(s.editing, 'b');
  s = reduceMemories(s, { type: '@cancel' });
  assert.equal(s.editing, null);
});

test('delete: @pending keeps the row until a fresh list drops it', () => {
  let s = reduceMemories(loaded(), { type: '@pending', id: 'a', op: 'delete' });
  assert.deepEqual(s.pending, { id: 'a', op: 'delete' });
  assert.deepEqual(s.rows.map((r) => r.id), ['a', 'b'], 'no optimistic remove');
  s = reduceMemories(s, { type: 'memories', rows: [row('b')], total: 1 });
  assert.equal(s.pending, null);
  assert.deepEqual(s.rows.map((r) => r.id), ['b']);
});

test('edit: the old text stays until the server answers; the fresh list ends edit mode', () => {
  let s = reduceMemories(loaded(), { type: '@edit', id: 'a' });
  s = reduceMemories(s, { type: '@pending', id: 'a', op: 'edit' });
  assert.equal(s.rows[0].content, 'Content a');
  assert.equal(s.editing, 'a');
  s = reduceMemories(s, { type: 'memories', rows: [row('a', { content: 'New' }), row('b')], total: 2 });
  assert.equal(s.rows[0].content, 'New');
  assert.equal(s.editing, null);
  assert.equal(s.pending, null);
});

test('a refused write: the error sits on the row, edit mode stays (the text is kept)', () => {
  let s = reduceMemories(loaded(), { type: '@edit', id: 'a' });
  s = reduceMemories(s, { type: '@pending', id: 'a', op: 'edit' });
  s = reduceMemories(s, { type: 'error', code: 'memory_rejected', message: 'Not saved: this looks like a secret.' });
  assert.equal(s.pending, null);
  assert.deepEqual(s.error, { id: 'a', message: 'Not saved: this looks like a secret.' });
  assert.equal(s.editing, 'a');
});

test('a list that fails while loading: the error has no row, loading ends', () => {
  let s = reduceMemories(initialMemories(), { type: '@open' });
  s = reduceMemories(s, { type: 'error', code: 'memory_failed', message: 'disk gone' });
  assert.equal(s.loading, false);
  assert.deepEqual(s.error, { id: null, message: 'disk gone' });
});

test('chat errors (a turnId, or another code) do not touch the table', () => {
  const s = reduceMemories(loaded(), { type: '@pending', id: 'a', op: 'delete' });
  assert.equal(reduceMemories(s, { type: 'error', turnId: 't1', code: 'busy', message: 'x' }), s);
  assert.equal(reduceMemories(s, { type: 'error', code: 'bad_json', message: 'x' }), s);
});

test('@lost: a pending write shows "Not sent: connection lost"; loading ends', () => {
  let s = reduceMemories(loaded(), { type: '@pending', id: 'a', op: 'delete' });
  s = reduceMemories(s, { type: '@lost' });
  assert.equal(s.pending, null);
  assert.deepEqual(s.error, { id: 'a', message: 'Not sent: connection lost.' });
});

test('a new @pending clears an old error', () => {
  let s = reduceMemories(loaded(), { type: '@pending', id: 'a', op: 'delete' });
  s = reduceMemories(s, { type: 'error', code: 'memory_busy', message: 'busy' });
  s = reduceMemories(s, { type: '@pending', id: 'a', op: 'delete' });
  assert.equal(s.error, null);
});

test('@filter + visibleRows: case-insensitive over type, title and content', () => {
  const rows = [row('a', { title: 'Coffee', content: 'Black.' }), row('b', { type: 'person', title: 'Ana', content: 'Ана преглежда.' })];
  let s = reduceMemories(loaded(rows), { type: '@filter', text: 'COFFEE' });
  assert.deepEqual(visibleRows(s).map((r) => r.id), ['a']);
  s = reduceMemories(s, { type: '@filter', text: 'person' });
  assert.deepEqual(visibleRows(s).map((r) => r.id), ['b']);
  s = reduceMemories(s, { type: '@filter', text: 'АНА' });
  assert.deepEqual(visibleRows(s).map((r) => r.id), ['b']);
  s = reduceMemories(s, { type: '@filter', text: '  ' });
  assert.equal(visibleRows(s).length, 2);
});

test('pure: never mutates its input; unknown frames return the same object', () => {
  const s = loaded();
  const copy = JSON.stringify(s);
  reduceMemories(s, { type: 'memories', rows: [], total: 0 });
  reduceMemories(s, { type: '@pending', id: 'a', op: 'edit' });
  assert.equal(JSON.stringify(s), copy);
  assert.equal(reduceMemories(s, { type: 'token', text: 'x' }), s);
  assert.equal(reduceMemories(s, null), s);
});
