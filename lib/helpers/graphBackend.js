import { readFile, stat } from 'fs/promises';
import { createHash } from 'crypto';
import path from 'path';

export { withPgTransaction } from '../../db/postgres/transaction.js';

export const toVec = (e) => `[${e.join(',')}]`;
export const NOT_INDEXED_YET = '';
export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
export const withRepo = (row) => row && { ...row, repo: path.basename(row.root_path) };

export function userFacingError(message) {
  const err = new Error(message);
  err.userFacing = true;
  return err;
}

export async function listIndexedRepos(store, table) {
  const sql = `SELECT id, root_path FROM ${table} ORDER BY root_path`;
  return store.pool ? (await store.pool.query(sql)).rows : store.db.prepare(sql).all();
}

export function visibleOnly(column, visible) {
  if (!visible) return '1 = 1';
  const ids = visible.map(Number).filter(Number.isSafeInteger);
  return `${column} IN (${ids.join(',') || 'NULL'})`;
}

export function pickRepoMatch(rows, label, name) {
  if (rows.length === 0) throw userFacingError(`No indexed ${label} matches '${name}'.`);
  if (rows.length > 1) throw userFacingError(`Ambiguous ${label} '${name}' — matches: ${rows.map(r => r.root_path).join(', ')}`);
  return rows[0].id;
}

export async function readHashed(abs) {
  const buf = await readFile(abs);
  const st = await stat(abs);
  return { buf, st, hash: sha256(buf) };
}

export async function readIndexable(rootPath, relPath) {
  try {
    return await readHashed(path.join(rootPath, relPath));
  } catch {
    return { gone: { skipped: true, reason: 'file gone' } };
  }
}

export async function readDocumentForIndex(rootPath, relPath, mime) {
  const { buf, st, hash, gone } = await readIndexable(rootPath, relPath);
  if (gone) return { gone };
  return { buf, meta: { relPath, mime, size: st.size, mtime: st.mtime, hash } };
}

export function countIndexed(counts, key, onProgress) {
  counts[key]++;
  if (onProgress && counts[key] % 20 === 0) onProgress({ ...counts });
}

export async function embedEach(pending, generateEmbedding, write) {
  for (const { id, text } of pending) {
    const vec = await generateEmbedding(text, 'document').catch(() => null);
    if (vec) await write(id, vec);
  }
}
