// T3.3 - the chat state: a pure (chat, frame) -> chat (spec S3.3 §2.3).
// Ported from v1 tests/integration/public/streaming-router.test.js (archive/v1-final):
// "every supported message type has exactly one registered handler" (now: one per
// SERVER_TYPES entry of the shared schema), "an unknown or malformed message is
// ignored", "a full streamed turn renders one answer", "a retract drops the streamed
// bubble and its buffered text". The load-order and Codex-metrics cases are v1-only.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { importPublic } from './ui-helpers.js';

let reduceChat;
let initialChat;
let HANDLED_TYPES;
let MAX_MESSAGES;
let SERVER_TYPES;
before(async () => {
  ({ reduceChat, initialChat, HANDLED_TYPES, MAX_MESSAGES } = await importPublic('state/chat-reducer.js'));
  ({ SERVER_TYPES } = await importPublic('../src/shared/ws-schema.js'));
});

const T = 't1';
function run(chat, ...frames) {
  for (const f of frames) chat = reduceChat(chat, f.type.startsWith('@') ? f : { turnId: T, ...f });
  return chat;
}
const sent = () => reduceChat(initialChat(), { type: '@send', turnId: T, text: 'hi' });
const answers = (c) => c.messages.filter((m) => m.kind === 'answer');
const notes = (c, n) => c.messages.filter((m) => m.kind === 'note' && m.note === n);
function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
  return o;
}

test('v1: one handler for every server message type in the shared schema, no more, no less', () => {
  assert.deepEqual([...HANDLED_TYPES].sort(), Object.keys(SERVER_TYPES).sort());
});

test('v1: an unknown or malformed frame is ignored, the state object is returned as is', () => {
  const c = sent();
  for (const f of [{ type: 'type_from_a_newer_server' }, {}, null, undefined, 'token']) assert.equal(reduceChat(c, f), c);
});

test('v1: a full streamed turn gives one user message and one answer, then unlocks', () => {
  let c = sent();
  assert.equal(c.busy, true);
  assert.equal(c.turnId, T);
  c = run(c, { type: 'stream_start' }, { type: 'token', text: 'Hello' }, { type: 'token', text: ', world' }, { type: 'stream_end', text: 'Hello, world' });
  assert.deepEqual(c.messages.map((m) => m.kind), ['user', 'answer']);
  assert.equal(c.messages[0].text, 'hi');
  assert.equal(answers(c)[0].text, 'Hello, world');
  assert.equal(answers(c)[0].held, false, 'a short answer is released at stream_end');
  assert.equal(answers(c)[0].done, true);
  c = run(c, { type: 'turn_complete', status: 'completed' });
  assert.equal(c.busy, false);
  assert.equal(c.turnId, null);
});

test('v1: a retract drops the streamed answer and its buffered text; the retry streams clean', () => {
  let c = run(sent(), { type: 'stream_start' }, { type: 'token', text: '{"name":"read_file"' }, { type: 'retract', reason: 'text_tool_call' });
  assert.equal(answers(c).length, 0);
  c = run(c, { type: 'stream_start' }, { type: 'token', text: 'ok' }, { type: 'stream_end' });
  assert.deepEqual(answers(c).map((a) => a.text), ['ok']);
});

test('prefix guard: a short or tool-shaped start is held; a full first line is released', () => {
  let c = run(sent(), { type: 'stream_start' }, { type: 'token', text: 'Calling recall now' });
  assert.equal(answers(c)[0].held, true);
  c = run(sent(), { type: 'stream_start' }, { type: 'token', text: 'Here is the result:\n- first' });
  assert.equal(answers(c)[0].held, false);
});

test('a round with no visible text leaves no empty answer', () => {
  const c = run(sent(), { type: 'stream_start' }, { type: 'stream_end' });
  assert.equal(answers(c).length, 0);
});

test('reasoning: open while it streams, closed at stream_end', () => {
  let c = run(sent(), { type: 'stream_start' }, { type: 'reasoning_token', text: 'Let me think.' });
  assert.equal(answers(c)[0].reasoning, 'Let me think.');
  assert.equal(answers(c)[0].reasoningOpen, true);
  c = run(c, { type: 'token', text: 'Answer text that is long enough to show at once.' }, { type: 'stream_end' });
  assert.equal(answers(c)[0].reasoningOpen, false);
});

test('tool calls: one line per call, updated in place by its result', () => {
  let c = run(sent(), { type: 'tool_start', id: 'c1', name: 'remember', arguments: { title: 'Coffee' } });
  assert.equal(notes(c, 'tool').length, 1);
  assert.equal(notes(c, 'tool')[0].ok, null);
  c = run(c, { type: 'tool_result', id: 'c1', name: 'remember', ok: true });
  assert.equal(notes(c, 'tool').length, 1);
  assert.equal(notes(c, 'tool')[0].ok, true);
  c = run(c, { type: 'tool_args_invalid', id: 'c2', name: 'forget', message: 'id is required' });
  assert.deepEqual(notes(c, 'tool').map((n) => [n.name, n.ok]), [['remember', true], ['forget', false]]);
});

test('recall_injected shows the titles; recall_skipped and memories change nothing', () => {
  let c = run(sent(), { type: 'recall_injected', rows: [{ id: 'a', title: 'Likes coffee black', score: 0.9 }, { id: 'b', title: 'Lives in Sofia', score: 0.5 }], tokens: 40, ms: 3 });
  assert.deepEqual(notes(c, 'recall')[0].titles, ['Likes coffee black', 'Lives in Sofia']);
  const before = c;
  c = run(c, { type: 'recall_skipped', reason: 'off-topic' }, { type: 'memories', rows: [] });
  assert.equal(c, before);
});

test('context_trimmed and error become notes', () => {
  const c = run(sent(), { type: 'context_trimmed', dropped: 4, pct: 91 }, { type: 'error', code: 'busy', message: 'Another turn is running.' });
  assert.equal(notes(c, 'trimmed')[0].dropped, 4);
  assert.equal(notes(c, 'error')[0].message, 'Another turn is running.');
});

test('a frame for another turn is ignored while a turn runs', () => {
  const c = sent();
  assert.equal(reduceChat(c, { type: 'token', turnId: 'old', text: 'late text from an old turn' }), c);
});

test('@lost mid-turn: the answer ends, a "lost" note is added, the input unlocks', () => {
  const c = run(sent(), { type: 'stream_start' }, { type: 'token', text: 'Partial answer that is long enough to show now.' }, { type: '@lost' });
  assert.equal(c.busy, false);
  assert.equal(answers(c)[0].done, true);
  assert.equal(notes(c, 'lost').length, 1);
  assert.equal(reduceChat(c, { type: '@lost' }), c, 'a second drop while idle changes nothing');
});

test('bounded: at most MAX_MESSAGES (200), newest kept, ids keep growing', () => {
  assert.equal(MAX_MESSAGES, 200);
  let c = initialChat();
  for (let i = 0; i < 150; i++) {
    c = reduceChat(c, { type: '@send', turnId: 't' + i, text: 'q' + i });
    c = reduceChat(c, { type: 'stream_start', turnId: 't' + i });
    c = reduceChat(c, { type: 'token', turnId: 't' + i, text: 'answer number ' + i + ' with enough text to show\n' });
    c = reduceChat(c, { type: 'turn_complete', turnId: 't' + i, status: 'completed' });
  }
  assert.equal(c.messages.length, 200);
  assert.equal(c.messages.at(-2).text, 'q149');
  assert.ok(c.messages.every((m, i) => i === 0 || m.id > c.messages[i - 1].id));
});

test('pure: the input state is never changed', () => {
  const c = deepFreeze(sent());
  assert.doesNotThrow(() => run(c, { type: 'stream_start' }, { type: 'token', text: 'x'.repeat(60) }, { type: 'tool_start', id: 'c', name: 'recall' }, { type: 'stream_end' }, { type: 'turn_complete', status: 'completed' }));
});

test('S3.4: memory table errors (memory_busy / memory_rejected / memory_failed, no turnId) add no chat note', async () => {
  const { reduceChat, initialChat } = await importPublic('state/chat-reducer.js');
  const c = initialChat();
  for (const code of ['memory_busy', 'memory_rejected', 'memory_failed']) {
    assert.equal(reduceChat(c, { type: 'error', code, message: 'x' }), c, code);
  }
  assert.equal(reduceChat(c, { type: 'error', code: 'not_ready', message: 'x' }).messages.length, 1, 'other errors still show');
});
