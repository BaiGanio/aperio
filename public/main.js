// @ts-check
// public/main.js - the only file that wires the store, the services and the
// elements (spec S3.0 §2.5, S3.3 §2.4).

import { createStore } from './state/store.js';
import { initialChat } from './state/chat-reducer.js';
import { createSocketService } from './services/socket-service.js';
import { createChatService } from './services/chat-service.js';
import { AppShell } from './components/app-shell.js';
import { StatusChip } from './components/status-chip.js';
import { ChatView } from './components/chat-view.js';
import { Composer } from './components/composer.js';

const store = createStore({ connection: 'connecting', lastError: null, lastFrame: null, chat: initialChat() });
const url = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/`;
const socket = createSocketService({ store, url, WebSocket });
const chat = createChatService({ store, post: (msg) => socket.post(msg) });
addEventListener('pagehide', () => {
  chat.dispose();
  socket.dispose();
});

/** @param {Element} el */
const wire = (el) => {
  const app = /** @type {AppShell} */ (el);
  app.store = store;
  app.chat = chat;
};
for (const el of document.querySelectorAll('aperio-app')) wire(el);
// The parts first: <aperio-app> builds them and hands them the store and the chat service.
customElements.define('aperio-status', StatusChip);
customElements.define('aperio-chat', ChatView);
customElements.define('aperio-composer', Composer);
customElements.define('aperio-app', AppShell);
