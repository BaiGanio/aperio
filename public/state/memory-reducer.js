// @ts-check
// public/state/memory-reducer.js - the memory table state as a pure (state, frame) ->
// state (spec S3.4 §2.7). A row changes only when the server says so: no optimistic
// remove (v1 hid a row before forget answered). Local actions start with "@".
// Never mutates its input. At most MAX_ROWS rows (AP6).

export const MAX_ROWS = 200;
/** Error codes that belong to the table, not to a chat turn (the chat reducer skips them). */
export const MEMORY_ERROR_CODES = Object.freeze(['memory_busy', 'memory_rejected', 'memory_failed']);
const LOST = 'Not sent: connection lost.';

/**
 * @typedef {{ id: string, type: string, title: string, content: string, createdAt: string, updatedAt: string }} MemoryRow
 * @typedef {{ id: string, op: 'edit' | 'delete' }} Pending
 * @typedef {{ open: boolean, loading: boolean, loaded: boolean, rows: MemoryRow[], total: number, filter: string,
 *   editing: string | null, pending: Pending | null, error: { id: string | null, message: string } | null,
 *   focus: string | null, fresh: Record<string, 'saved' | 'changed'> }} Memories
 * @typedef {Record<string, any> & { type: string }} Frame
 */

/** @returns {Memories} */
export function initialMemories() {
  return { open: false, loading: false, loaded: false, rows: [], total: 0, filter: '', editing: null, pending: null, error: null, focus: null, fresh: {} };
}

/**
 * Rows new or changed since the last list (S3.4b "just saved"). The first list marks none.
 * @param {MemoryRow[]} before @param {MemoryRow[]} after @returns {Record<string, 'saved' | 'changed'>}
 */
function freshMarks(before, after) {
  const old = new Map(before.map((r) => [r.id, r]));
  /** @type {Record<string, 'saved' | 'changed'>} */
  const marks = {};
  for (const r of after) {
    const o = old.get(r.id);
    if (!o) marks[r.id] = 'saved';
    else if (o.updatedAt !== r.updatedAt || o.content !== r.content || o.title !== r.title) marks[r.id] = 'changed';
  }
  return marks;
}

/** @type {Record<string, (s: Memories, f: Frame) => Memories>} */
const HANDLERS = {
  '@open': (s, f) => ({ ...s, open: true, loading: true, error: null, focus: typeof f.id === 'string' ? f.id : null }),
  '@close': (s) => ({ ...s, open: false, editing: null, error: null, focus: null }),
  /** A new turn started: the "just saved" marks of the last one go (S3.4b). */
  '@seen': (s) => (Object.keys(s.fresh).length ? { ...s, fresh: {} } : s),
  '@edit': (s, f) => ({ ...s, editing: String(f.id), error: null }),
  '@cancel': (s) => ({ ...s, editing: null, error: null }),
  '@pending': (s, f) => ({ ...s, pending: { id: String(f.id), op: f.op === 'edit' ? 'edit' : 'delete' }, error: null }),
  '@filter': (s, f) => ({ ...s, filter: String(f.text ?? '') }),
  '@lost'(s) {
    if (!s.pending && !s.loading) return s;
    return { ...s, loading: false, pending: null, error: s.pending ? { id: s.pending.id, message: LOST } : s.error };
  },
  memories(s, f) {
    const rows = /** @type {MemoryRow[]} */ ((Array.isArray(f.rows) ? f.rows : []).slice(0, MAX_ROWS));
    const total = Number.isInteger(f.total) ? f.total : rows.length;
    const doneEdit = s.pending?.op === 'edit' && s.pending.id === s.editing;
    const editing = doneEdit || !rows.some((r) => r.id === s.editing) ? null : s.editing;
    return { ...s, rows, total, loading: false, loaded: true, pending: null, error: null, editing, fresh: s.loaded ? freshMarks(s.rows, rows) : {} };
  },
  error(s, f) {
    if (typeof f.turnId === 'string' || !MEMORY_ERROR_CODES.includes(String(f.code))) return s;
    const message = String(f.message ?? '');
    return { ...s, loading: false, pending: null, error: { id: s.pending?.id ?? null, message } };
  },
};

/**
 * @param {Memories} state
 * @param {unknown} frame  a server frame (already checked by the schema) or a local @action
 * @returns {Memories}
 */
export function reduceMemories(state, frame) {
  if (!frame || typeof frame !== 'object') return state;
  const f = /** @type {Frame} */ (frame);
  if (typeof f.type !== 'string' || !Object.hasOwn(HANDLERS, f.type)) return state;
  return HANDLERS[f.type](state, f);
}

/** The rows the filter lets through: case-insensitive over type, title and content. @param {Memories} s */
export function visibleRows(s) {
  const q = s.filter.trim().toLowerCase();
  if (!q) return s.rows;
  return s.rows.filter((r) => (r.type + ' ' + r.title + ' ' + r.content).toLowerCase().includes(q));
}
