// @ts-check
// public/components/chat-view.js - <aperio-chat>: the message list (spec S3.3 §2.5).
// It reads store `chat` and renders at most once per animation frame. It follows
// the bottom only while the reader is within FOLLOW_PX of it (v1 chat.js:350): a
// reader who scrolled up stays where they are. It never sees the socket.

import { createMessageView } from '../lib/chat-render.js';

const FOLLOW_PX = 120;

/** @typedef {import('../state/store.js').Store} Store */
/** @typedef {import('../state/chat-reducer.js').Chat} Chat */
/** @typedef {import('../lib/chat-render.js').MessageView} MessageView */

export class ChatView extends HTMLElement {
  constructor() {
    super();
    const preset = /** @type {{ store?: Store }} */ (/** @type {unknown} */ (this)).store;
    /** @type {Store | null} */
    this.store = preset ?? null;
    /** @type {Array<() => void>} */
    this.offs = [];
    /** One view per message id; bounded by the reducer's MAX_MESSAGES. @type {Map<number, MessageView>} */
    this.views = new Map();
    /** @type {HTMLElement | null} */
    this.list = null;
    /** @type {HTMLElement | null} */
    this.empty = null;
    this.frame = 0;
    this.follow = true;
    this.onScroll = () => {
      this.follow = this.scrollHeight - this.scrollTop - this.clientHeight < FOLLOW_PX;
    };
  }

  connectedCallback() {
    this.release();
    if (!this.list) {
      this.empty = document.createElement('p');
      this.empty.className = 'chat-empty';
      this.empty.textContent = 'Ask anything.';
      this.list = document.createElement('div');
      this.list.className = 'chat-list';
      this.append(this.empty, this.list);
    }
    this.addEventListener('scroll', this.onScroll, { passive: true });
    const store = this.store;
    if (!store) return;
    this.offs.push(store.subscribe('chat', () => this.schedule()));
    this.schedule();
  }

  disconnectedCallback() {
    this.release();
  }

  release() {
    for (const off of this.offs) off();
    this.offs = [];
    this.removeEventListener('scroll', this.onScroll);
    if (this.frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  schedule() {
    if (this.frame || typeof requestAnimationFrame !== 'function') return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  render() {
    const chat = /** @type {Chat | undefined} */ (this.store?.get('chat'));
    if (!chat || !this.list || !this.empty) return;
    const follow = this.follow;
    this.empty.hidden = chat.messages.length > 0;
    const live = new Set();
    for (const m of chat.messages) {
      live.add(m.id);
      let view = this.views.get(m.id);
      if (!view) {
        view = createMessageView(m);
        this.views.set(m.id, view);
        this.list.append(view.el);
      }
      if (view.msg !== m) {
        view.update(m);
        view.msg = m;
      }
    }
    for (const [id, view] of this.views) {
      if (live.has(id)) continue;
      view.el.remove();
      this.views.delete(id);
    }
    if (follow) this.scrollTop = this.scrollHeight;
  }
}
