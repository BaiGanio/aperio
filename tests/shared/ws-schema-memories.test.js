// T3.4 - the memories frame (spec S3.4 §2.6, decision 3a) and the check-me note:
// "the 16 MiB parseServerFrame cap - check when S3.4 lists memories".

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeServerFrame, parseServerFrame, SERVER_TYPES, DEFAULT_MAX_SERVER_FRAME_BYTES } from '../../src/shared/ws-schema.js';

const row = (i, content) => ({ id: '00000000-0000-4000-8000-' + String(i).padStart(12, '0'), type: 'fact', title: 'x'.repeat(200),
  content, createdAt: '2026-11-24T08:00:00.000Z', updatedAt: '2026-11-24T08:00:00.000Z' });

test('memories carries an optional int total (decision 3a)', () => {
  assert.deepEqual(SERVER_TYPES.memories.total, { kind: 'int' });
  const ok = parseServerFrame(encodeServerFrame({ type: 'memories', rows: [], total: 340 }));
  assert.equal(ok.ok, true);
  assert.equal(ok.msg.total, 340);
  assert.equal(parseServerFrame(JSON.stringify({ type: 'memories', rows: [], total: 'many' })).ok, false);
  assert.equal(parseServerFrame(encodeServerFrame({ type: 'memories', rows: [] })).ok, true, 'total stays optional');
});

test('worst case: 200 rows x 8000 chars that each JSON-escape to 6 bytes fit under the 16 MiB cap', () => {
  const content = String.fromCharCode(1).repeat(8000); // a control char: JSON writes it as 6 bytes
  const raw = encodeServerFrame({ type: 'memories', rows: Array.from({ length: 200 }, (_, i) => row(i, content)), total: 200 });
  const bytes = new TextEncoder().encode(raw).length;
  assert.ok(bytes > 9_000_000, 'the case really is large: ' + bytes);
  assert.ok(bytes < DEFAULT_MAX_SERVER_FRAME_BYTES, bytes + ' bytes');
  assert.equal(parseServerFrame(raw).ok, true);
});

test('4-byte characters (emoji): 200 x 8000 UTF-16 units still fit', () => {
  const content = String.fromCodePoint(0x1F600).repeat(4000); // 8000 UTF-16 units, 16000 UTF-8 bytes
  const raw = encodeServerFrame({ type: 'memories', rows: Array.from({ length: 200 }, (_, i) => row(i, content)) });
  assert.equal(parseServerFrame(raw).ok, true);
});
