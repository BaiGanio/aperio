// T3.3 - <aperio-chat> and <aperio-composer> hold no subscription after removal
// (spec S3.3 §3, the S3.0 leak rule). Tiny DOM stub, no jsdom; rendering itself is
// checked in the browser (tests/browser/chat.spec.js).

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { importPublic, installDomStub } from './ui-helpers.js';

let ChatView;
let Composer;
let createStore;
let initialChat;
before(async () => {
  installDomStub();
  ({ ChatView } = await importPublic('components/chat-view.js'));
  ({ Composer } = await importPublic('components/composer.js'));
  ({ createStore } = await importPublic('state/store.js'));
  ({ initialChat } = await importPublic('state/chat-reducer.js'));
});

const store = () => createStore({ connection: 'open', chat: initialChat() });
const fakeChat = { say: () => true, stop: () => true };

for (const [name, make] of [['<aperio-chat>', () => new ChatView()], ['<aperio-composer>', () => new Composer()]]) {
  test(name + ': subscribes while attached, 0 after removal, again after re-attach', () => {
    const s = store();
    const el = make();
    el.store = s;
    el.chat = fakeChat;
    el.connectedCallback();
    assert.ok(s.subscriberCount() >= 1);
    el.disconnectedCallback();
    assert.equal(s.subscriberCount(), 0);
    el.connectedCallback();
    el.disconnectedCallback();
    assert.equal(s.subscriberCount(), 0);
  });

  test(name + ': 100 mounts and removes leave nothing behind', () => {
    const s = store();
    for (let i = 0; i < 100; i++) {
      const el = make();
      el.store = s;
      el.chat = fakeChat;
      el.connectedCallback();
      el.disconnectedCallback();
    }
    assert.equal(s.subscriberCount(), 0);
  });
}
