// @ts-check
// public/state/chat-reducer.js - the chat state as a pure (chat, frame) -> chat
// (spec S3.3 §2.3). One handler per server message type in the shared schema
// (v1 streaming/handler.js: one router, one handler per type, unknown ignored).
// Local actions start with "@": @send (the user sent a message), @lost (the socket
// dropped mid-turn). Never mutates its input. At most MAX_MESSAGES messages (AP6).

import { shouldHoldLeadingContent } from '../lib/stream-prefix-guard.js';
import { MEMORY_ERROR_CODES } from './memory-reducer.js';
import { SETTING_ERROR_CODES } from './settings-reducer.js';

/** Errors with no turn that belong to a dialog (memory table S3.4, settings S3.5), not to the chat. */
const DIALOG_ERROR_CODES = Object.freeze([...MEMORY_ERROR_CODES, ...SETTING_ERROR_CODES]);

export const MAX_MESSAGES = 200;

/**
 * @typedef {{ id: number, kind: 'user', text: string }} UserMsg
 * @typedef {{ id: number, kind: 'answer', turnId: string | null, text: string, reasoning: string,
 *   reasoningOpen: boolean, held: boolean, done: boolean, aborted: boolean }} AnswerMsg
 * @typedef {{ id: number, kind: 'note', note: 'recall' | 'tool' | 'trimmed' | 'error' | 'lost', [k: string]: unknown }} NoteMsg
 * @typedef {UserMsg | AnswerMsg | NoteMsg} Message
 * @typedef {{ messages: Message[], busy: boolean, turnId: string | null, seq: number, openId: number | null }} Chat
 * @typedef {Record<string, any> & { type: string }} Frame
 */

/** @returns {Chat} */
export function initialChat() {
  return { messages: [], busy: false, turnId: null, seq: 0, openId: null };
}

/** @param {Chat} c @param {Record<string, unknown>} msg @returns {Chat} */
function push(c, msg) {
  const id = c.seq + 1;
  const messages = [...c.messages, /** @type {Message} */ ({ ...msg, id })];
  return { ...c, seq: id, messages: messages.length > MAX_MESSAGES ? messages.slice(-MAX_MESSAGES) : messages };
}

/** @param {Chat} c @param {number} id @param {(m: any) => Record<string, unknown>} fn @returns {Chat} */
function patch(c, id, fn) {
  return { ...c, messages: c.messages.map((m) => (m.id === id ? /** @type {Message} */ ({ ...m, ...fn(m) }) : m)) };
}

/** @param {Chat} c @param {number} id @returns {Chat} */
const remove = (c, id) => ({ ...c, messages: c.messages.filter((m) => m.id !== id) });

/** @param {Chat} c */
const openAnswer = (c) => /** @type {AnswerMsg | undefined} */ (c.openId === null ? undefined : c.messages.find((m) => m.id === c.openId));

/** End the open answer: drop it when it showed nothing, else mark it done. @param {Chat} c @param {boolean} [aborted] @returns {Chat} */
function closeOpen(c, aborted = false) {
  const m = openAnswer(c);
  if (!m) return { ...c, openId: null };
  const next = !m.text && !m.reasoning
    ? remove(c, m.id)
    : patch(c, m.id, () => ({ done: true, held: false, reasoningOpen: false, aborted: aborted || m.aborted }));
  return { ...next, openId: null };
}

/** @param {Chat} c @param {Frame} f @param {Partial<AnswerMsg>} over @returns {Chat} */
function startAnswer(c, f, over) {
  const next = push(c, { kind: 'answer', turnId: f.turnId ?? null, text: '', reasoning: '', reasoningOpen: false, held: true, done: false, aborted: false, ...over });
  return { ...next, openId: next.seq };
}

/** @param {Chat} c @param {string} callId */
const findTool = (c, callId) => [...c.messages].reverse().find((m) => m.kind === 'note' && m.note === 'tool' && m.callId === callId);

/** @type {Record<string, (c: Chat, f: Frame) => Chat>} */
const HANDLERS = {
  stream_start: (c) => closeOpen(c),
  token(c, f) {
    const t = String(f.text ?? '');
    if (!t) return c;
    const m = openAnswer(c);
    if (!m) return startAnswer(c, f, { text: t, held: shouldHoldLeadingContent(t) });
    const text = m.text + t;
    return patch(c, m.id, () => ({ text, held: m.held && shouldHoldLeadingContent(text) }));
  },
  reasoning_token(c, f) {
    const t = String(f.text ?? '');
    if (!t) return c;
    const m = openAnswer(c);
    if (!m) return startAnswer(c, f, { reasoning: t, reasoningOpen: true });
    return patch(c, m.id, () => ({ reasoning: m.reasoning + t, reasoningOpen: true }));
  },
  retract(c) {
    const m = openAnswer(c);
    return m ? { ...remove(c, m.id), openId: null } : c;
  },
  stream_end: (c, f) => closeOpen(c, f.aborted === true),
  tool_start: (c, f) => push(c, { kind: 'note', note: 'tool', callId: f.id, name: f.name, args: f.arguments ?? null, ok: null }),
  tool_result(c, f) {
    const n = findTool(c, f.id);
    return n ? patch(c, n.id, () => ({ ok: f.ok === true })) : push(c, { kind: 'note', note: 'tool', callId: f.id, name: f.name, args: null, ok: f.ok === true });
  },
  tool_args_invalid(c, f) {
    const n = findTool(c, f.id);
    return n ? patch(c, n.id, () => ({ ok: false, error: f.message })) : push(c, { kind: 'note', note: 'tool', callId: f.id, name: f.name, args: null, ok: false, error: f.message });
  },
  recall_injected: (c, f) => push(c, { kind: 'note', note: 'recall', titles: (Array.isArray(f.rows) ? f.rows : []).map((r) => String(r?.title ?? '')), tokens: f.tokens }),
  recall_skipped: (c) => c,
  context_trimmed: (c, f) => push(c, { kind: 'note', note: 'trimmed', dropped: f.dropped, pct: f.pct }),
  // A memory table error (S3.4) shows on its row, not in the chat.
  error: (c, f) => (f.turnId === undefined && DIALOG_ERROR_CODES.includes(String(f.code)) ? c : push(c, { kind: 'note', note: 'error', code: f.code ?? null, message: String(f.message ?? '') })),
  turn_complete: (c) => ({ ...closeOpen(c), busy: false, turnId: null }),
  memories: (c) => c, // the memory table's reducer handles it (S3.4)
  settings: (c) => c, // the settings reducer handles it (S3.5)
};

/** The server message types this reducer handles: every one in the shared schema. */
export const HANDLED_TYPES = Object.freeze(Object.keys(HANDLERS));

/**
 * @param {Chat} chat
 * @param {unknown} frame  a server frame (already checked by the schema) or a local @action
 * @returns {Chat}
 */
export function reduceChat(chat, frame) {
  if (!frame || typeof frame !== 'object') return chat;
  const f = /** @type {Frame} */ (frame);
  if (f.type === '@send') {
    return { ...push(chat, { kind: 'user', text: String(f.text) }), busy: true, turnId: String(f.turnId), openId: null };
  }
  if (f.type === '@lost') {
    if (!chat.busy) return chat;
    return { ...push(closeOpen(chat), { kind: 'note', note: 'lost' }), busy: false, turnId: null };
  }
  if (typeof f.type !== 'string' || !Object.hasOwn(HANDLERS, f.type)) return chat;
  if (typeof f.turnId === 'string' && f.turnId !== chat.turnId) return chat; // an old or foreign turn
  return HANDLERS[f.type](chat, f);
}
