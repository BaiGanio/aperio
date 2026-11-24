// @ts-check
// public/services/chat-service.js - the chat turn (spec S3.3 §2.4). send() builds the
// chat frame; every server frame from the socket service goes through the reducer
// into store `chat`; a socket drop mid-turn ends the turn. Never touches the DOM.

import { reduceChat } from '../state/chat-reducer.js';
import { CLIENT_TYPES } from '../shared/ws-schema.js';

const TEXT_MAX = CLIENT_TYPES.chat.text.max ?? 0;

/** @typedef {import('../state/store.js').Store} Store */
/** @typedef {import('../state/chat-reducer.js').Chat} Chat */

/**
 * @param {{ store: Store, post: (msg: Record<string, unknown>) => boolean }} deps
 * @returns {{ say(text: string): boolean, stop(): boolean, dispose(): void }}
 */
export function createChatService(deps) {
  const { store, post } = deps;
  const chat = () => /** @type {Chat} */ (store.get('chat'));
  /** @param {unknown} frame */
  const apply = (frame) => store.set('chat', reduceChat(chat(), frame));
  /** @type {Array<() => void>} */
  let offs = [
    store.subscribe('lastFrame', (f) => { if (f) apply(f); }),
    store.subscribe('connection', (state) => { if (state === 'closed') apply({ type: '@lost' }); }),
  ];

  return {
    /** Named say, not send: the AP8 lint guard reserves `.send(` for the raw socket. */
    say(text) {
      const t = String(text ?? '').trim();
      if (!t || t.length > TEXT_MAX || chat().busy || store.get('connection') !== 'open') return false;
      const turnId = crypto.randomUUID();
      if (!post({ type: 'chat', turnId, text: t })) return false;
      apply({ type: '@send', turnId, text: t });
      return true;
    },
    stop() {
      const c = chat();
      if (!c.busy || !c.turnId) return false;
      return post({ type: 'stop', turnId: c.turnId });
    },
    dispose() {
      for (const off of offs) off();
      offs = [];
    },
  };
}
