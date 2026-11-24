// @ts-check
// public/main.js - the only file that wires the store, the services and the
// elements (spec S3.0 §2.5, S3.3 §2.4, S3.4 §2.7, S3.5).

import { createStore } from './state/store.js';
import { initialChat } from './state/chat-reducer.js';
import { createSocketService } from './services/socket-service.js';
import { createChatService } from './services/chat-service.js';
import { createMemoryService } from './services/memory-service.js';
import { initialMemories } from './state/memory-reducer.js';
import { createSidebarService } from './services/sidebar-service.js';
import { createSettingsService } from './services/settings-service.js';
import { initialSettings } from './state/settings-reducer.js';
import { AppShell } from './components/app-shell.js';
import { StatusChip } from './components/status-chip.js';
import { ChatView } from './components/chat-view.js';
import { Composer } from './components/composer.js';
import { MemoryTable } from './components/memory-table.js';
import { MemorySidebar } from './components/memory-sidebar.js';
import { SettingsPanel } from './components/settings-panel.js';

const store = createStore({ connection: 'connecting', lastError: null, lastFrame: null, chat: initialChat(), memories: initialMemories(), sidebar: null, settings: initialSettings() });
const url = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/`;
const socket = createSocketService({ store, url, WebSocket });
const chat = createChatService({ store, post: (msg) => socket.post(msg) });
const memories = createMemoryService({ store, post: (msg) => socket.post(msg) });
const settings = createSettingsService({ store, post: (msg) => socket.post(msg) });
/** localStorage can be missing or throw (private mode, blocked): then the sidebar just starts open. */
let storage = null;
try {
  storage = localStorage;
} catch (err) {
  console.warn('[sidebar] no localStorage: ' + /** @type {Error} */ (err).message);
}
const sidebar = createSidebarService({ store, storage });
addEventListener('pagehide', () => {
  chat.dispose();
  memories.dispose();
  settings.dispose();
  socket.dispose();
});

/** @param {Element} el */
const wire = (el) => {
  const app = /** @type {AppShell} */ (el);
  app.store = store;
  app.chat = chat;
  app.memories = memories;
  app.sidebar = sidebar;
  app.settings = settings;
};
for (const el of document.querySelectorAll('aperio-app')) wire(el);
// The parts first: <aperio-app> builds them and hands them the store and the chat service.
customElements.define('aperio-status', StatusChip);
customElements.define('aperio-chat', ChatView);
customElements.define('aperio-composer', Composer);
customElements.define('aperio-memories', MemoryTable);
customElements.define('aperio-sidebar', MemorySidebar);
customElements.define('aperio-settings', SettingsPanel);
customElements.define('aperio-app', AppShell);
