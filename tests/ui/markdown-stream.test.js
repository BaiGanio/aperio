// T3.3 - streaming split (spec S3.3 §2.2, decision 1a): finished blocks are frozen
// once; only the open tail is re-rendered. The rule that makes it safe: a block is
// frozen only when a later block has started on a complete line, so no frozen block
// can change when more text arrives.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { importPublic, REPO } from './ui-helpers.js';

let parseBlocks;
let freezePoint;
before(async () => {
  ({ parseBlocks } = await importPublic('lib/markdown-parse.js'));
  ({ freezePoint } = await importPublic('lib/markdown-stream.js'));
});

const strip = (b) => JSON.stringify(b, (k, v) => (k === 'end' ? undefined : v));

test('nothing is frozen while only one block exists', () => {
  assert.equal(freezePoint('Hello wor', 0), 0);
  assert.equal(freezePoint('Hello world\nsecond line', 0), 0);
});

test('a block is frozen once the next block starts on a complete line', () => {
  const t = '# Title\n\nSome text\n';
  assert.equal(t.slice(0, freezePoint(t, 0)), '# Title\n\n');
});

test('an incomplete last line never freezes the block before it ("-" may become a list, a rule or text)', () => {
  assert.equal(freezePoint('para\n-', 0), 0);
  assert.equal(freezePoint('para\n---', 0), 0);
});

test('property: at every prefix of a real answer, frozen blocks equal the final parse', async () => {
  const answer = (await readFile(path.join(REPO, 'tests', 'fixtures', 'markdown-answer.md'), 'utf8')).slice(0, 6000);
  const full = parseBlocks(answer).map(strip);
  let frozen = 0;
  const frozenBlocks = [];
  for (let i = 1; i <= answer.length; i += 7) {
    const next = freezePoint(answer.slice(0, i), frozen);
    assert.ok(next >= frozen, 'the freeze point never moves back');
    if (next > frozen) {
      frozenBlocks.push(...parseBlocks(answer.slice(frozen, next)).map(strip));
      frozen = next;
    }
  }
  assert.ok(frozenBlocks.length > 20, 'most of the answer was frozen while streaming: ' + frozenBlocks.length);
  assert.deepEqual(frozenBlocks, full.slice(0, frozenBlocks.length));
});

test('a code fence with blank lines inside is not split while it streams', () => {
  assert.equal(freezePoint('```js\nconst a = 1;\n\nconst b = 2;\n\n', 0), 0);
});
