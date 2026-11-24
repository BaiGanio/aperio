// @ts-check
// public/services/memory-service.js - the memory table's socket side (spec S3.4 §2.7).
// Builds memories_list / memory_update / memory_delete, feeds frames to the reducer
// into store `memories`. Never touches the DOM. It writes ONLY when the user asks
// (edit, drop): no auto-save, no clean-up. Model -> table and sidebar: rows load when
// the socket opens, and again at turn_complete after an ok remember / update / forget
// (S3.4b: the sidebar always shows them). No push from the server; no list otherwise.

import { reduceMemories } from '../state/memory-reducer.js';
import { CLIENT_TYPES } from '../shared/ws-schema.js';

const CONTENT_MAX = CLIENT_TYPES.memory_update.content.max ?? 0;
const WRITE_TOOLS = Object.freeze(['remember', 'update', 'forget']);

/** @typedef {import('../state/store.js').Store} Store */
/** @typedef {import('../state/memory-reducer.js').Memories} Memories */
/** @typedef {{ open(): void, openAt(id: string): void, close(): void, beginEdit(id: string): void, cancelEdit(): void,
 *   edit(id: string, text: string): boolean, drop(id: string): boolean, filter(text: string): void }} MemoryApi */

/**
 * @param {{ store: Store, post: (msg: Record<string, unknown>) => boolean }} deps
 * @returns {MemoryApi & { dispose(): void }}
 */
export function createMemoryService(deps) {
  const { store, post } = deps;
  const state = () => /** @type {Memories} */ (store.get('memories'));
  /** @param {unknown} f */
  const apply = (f) => store.set('memories', reduceMemories(state(), f));
  const list = () => post({ type: 'memories_list' });
  /** A turn wrote to memory (the model's own tool call). */
  let wrote = false;

  /** @param {unknown} raw */
  function onFrame(raw) {
    if (!raw) return;
    const f = /** @type {Record<string, unknown>} */ (raw);
    if (f.type === 'tool_result' && f.ok === true && WRITE_TOOLS.includes(String(f.name))) wrote = true;
    if (f.type === 'stream_start') apply({ type: '@seen' });
    apply(f);
    if (f.type === 'turn_complete') {
      if (wrote) list();
      wrote = false;
    }
  }

  /** Decision 1a: one writer at a time; no write while a turn runs. */
  const canWrite = () => store.get('connection') === 'open' && !state().pending
    && !(/** @type {{ busy?: boolean } | undefined} */ (store.get('chat'))?.busy);

  /** @param {Record<string, unknown>} msg @param {string} id @param {'edit' | 'delete'} op */
  function write(msg, id, op) {
    if (!canWrite() || !post(msg)) return false;
    apply({ type: '@pending', id, op });
    return true;
  }

  /** @type {Array<() => void>} */
  let offs = [
    store.subscribe('lastFrame', onFrame),
    store.subscribe('connection', (c) => {
      if (c === 'closed') apply({ type: '@lost' });
      if (c === 'open') list();
    }),
  ];

  return {
    open() {
      apply({ type: '@open' });
      list();
    },
    /** The sidebar: open the table on one row. */
    openAt(id) {
      apply({ type: '@open', id });
      list();
    },
    close: () => apply({ type: '@close' }),
    beginEdit: (id) => apply({ type: '@edit', id }),
    cancelEdit: () => apply({ type: '@cancel' }),
    edit(id, text) {
      const content = String(text ?? '').trim();
      if (!content || content.length > CONTENT_MAX) return false;
      return write({ type: 'memory_update', id, content }, id, 'edit');
    },
    drop: (id) => write({ type: 'memory_delete', id }, id, 'delete'),
    filter: (text) => apply({ type: '@filter', text }),
    dispose() {
      for (const off of offs) off();
      offs = [];
    },
  };
}
