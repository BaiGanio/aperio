// T3.3 - the chat service (spec S3.3 §2.4): builds the chat frame, feeds frames to
// the reducer, ends a turn when the socket drops. It never touches the DOM.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { importPublic } from './ui-helpers.js';

let createChatService;
let createStore;
let initialChat;
before(async () => {
  ({ createChatService } = await importPublic('services/chat-service.js'));
  ({ createStore } = await importPublic('state/store.js'));
  ({ initialChat } = await importPublic('state/chat-reducer.js'));
});

function setup({ connection = 'open', postOk = true } = {}) {
  const store = createStore({ connection, lastFrame: null, lastError: null, chat: initialChat() });
  const posted = [];
  const post = (m) => { posted.push(m); return postOk; };
  const chat = createChatService({ store, post });
  return { store, posted, chat };
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test('say: posts {type: chat, turnId, text} and the store shows the user message, busy', () => {
  const { store, posted, chat } = setup();
  assert.equal(chat.say('  hello  '), true);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].type, 'chat');
  assert.match(posted[0].turnId, UUID);
  assert.equal(posted[0].text, 'hello');
  const c = store.get('chat');
  assert.equal(c.busy, true);
  assert.equal(c.turnId, posted[0].turnId);
  assert.equal(c.messages[0].text, 'hello');
});

test('say refuses: empty text, a running turn, a closed socket, too long text, a failed post', () => {
  let s = setup();
  assert.equal(s.chat.say('   '), false);
  assert.equal(s.chat.say('one'), true);
  assert.equal(s.chat.say('two'), false, 'one turn at a time');
  s = setup({ connection: 'closed' });
  assert.equal(s.chat.say('hi'), false);
  s = setup();
  assert.equal(s.chat.say('x'.repeat(256 * 1024 + 1)), false);
  s = setup({ postOk: false });
  assert.equal(s.chat.say('hi'), false);
  assert.equal(s.store.get('chat').messages.length, 0, 'nothing shown when the post failed');
  assert.equal(s.posted.length + 0, 1);
});

test('stop: posts the running turn id; does nothing when idle', () => {
  const { posted, chat } = setup();
  assert.equal(chat.stop(), false);
  chat.say('hi');
  assert.equal(chat.stop(), true);
  assert.deepEqual(posted.at(-1), { type: 'stop', turnId: posted[0].turnId });
});

test('frames from the socket reach the chat state', () => {
  const { store, posted, chat } = setup();
  chat.say('hi');
  const turnId = posted[0].turnId;
  store.set('lastFrame', { type: 'stream_start', turnId });
  store.set('lastFrame', { type: 'token', turnId, text: 'An answer long enough to be shown right away.' });
  store.set('lastFrame', { type: 'turn_complete', turnId, status: 'completed' });
  const c = store.get('chat');
  assert.equal(c.busy, false);
  assert.equal(c.messages.at(-1).text, 'An answer long enough to be shown right away.');
});

test('the socket drops mid-turn: "lost" note, input unlocks; reconnecting changes nothing more', () => {
  const { store, chat } = setup();
  chat.say('hi');
  store.set('connection', 'closed');
  const c = store.get('chat');
  assert.equal(c.busy, false);
  assert.equal(c.messages.at(-1).note, 'lost');
  store.set('connection', 'connecting');
  store.set('connection', 'open');
  assert.equal(store.get('chat'), c);
});

test('dispose drops every store subscription the service holds', () => {
  const { store, chat } = setup();
  assert.ok(store.subscriberCount() > 0);
  chat.dispose();
  assert.equal(store.subscriberCount(), 0);
});
