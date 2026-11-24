// src/tools/memory-desk.js - what the memory table may do to the store (spec S3.4 §2.6).
//
// The user's edit and delete run the SAME tool code as the model's update and
// forget: the same secret check, the fresh vector, the memory_history row, the
// row + vector + history delete (L-C13). One path, one set of guards. The desk
// never writes by itself: it runs only when the user presses Save or Yes.
// The server gets this handle, never the store (S2.14: the server knows no store).

import { StoreError } from '../store/memory-store.js';
import { updateTool, forgetTool } from './memory-tools.js';
import { makeToolCtx } from './tool-loop.js';

/** The table shows the newest rows, up to the store's list limit (decision 3a). */
export const LIST_MAX = 200;

/** @param {{ id: string, type: string, title: string, content: string, createdAt: string, updatedAt: string }} m */
const toRow = (m) => ({ id: m.id, type: m.type, title: m.title, content: m.content, createdAt: m.createdAt, updatedAt: m.updatedAt });

/** A store refusal (a length, a bad field) is an answer for the user, not a crash. */
async function guarded(run) {
  try {
    return await run();
  } catch (err) {
    if (err instanceof StoreError) return { ok: false, error: err.message };
    throw err;
  }
}

/**
 * @param {{ store: object, embedder: object | null, config: Record<string, any>, log: { error: Function, warn: Function, info: Function } }} deps
 */
export function createMemoryDesk({ store, embedder, config, log }) {
  const ctx = makeToolCtx({ store, embedder, config, log });
  return Object.freeze({
    async list() {
      const [rows, counts] = await Promise.all([store.list({ order: 'recent', limit: LIST_MAX }), store.counts()]);
      return { rows: rows.map(toRow), total: counts.total };
    },
    /** @param {string} id @param {string} content */
    update: (id, content) => guarded(() => updateTool.run({ id, content }, ctx)),
    /** @param {string} id */
    remove: (id) => guarded(() => forgetTool.run({ id }, ctx)),
  });
}
