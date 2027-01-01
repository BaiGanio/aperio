import { readFile, realpath, stat } from 'fs/promises';
import { createHash } from 'crypto';
import path from 'path';

import { inSavepoint } from '../../db/postgres/transaction.js';
import { gatedRead } from '../routes/paths.js';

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

export const noNul = (text) => (text == null ? null : String(text).replaceAll('\0', ''));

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

export const REFUSED = 'refused';
export const isDotName = (name) => name.startsWith('.');

const refusal = (why) => Object.assign(new Error(why), { code: REFUSED });
const realOrSame = (p) => realpath(p).catch(() => p);

async function assertOwnFile(rootPath, abs, realFile) {
  const rel = path.relative(rootPath, abs);
  if (rel.split(path.sep).some(isDotName)) throw refusal(`${rel} is a dot file or outside the folder`);
  if (path.relative(await realOrSame(rootPath), realFile) !== rel) throw refusal(`${rel} is a link`);
}

export async function statOwnFile(rootPath, abs) {
  const st = await stat(abs);
  await assertOwnFile(rootPath, abs, await realOrSame(abs));
  return st;
}

export const readOwnFile = (rootPath) => async (abs) => {
  const file = await gatedRead(abs, { encoding: null });
  if (!file.ok) throw file.code === 'E_NOT_FOUND' ? new Error(file.message) : refusal(file.message);
  await assertOwnFile(rootPath, abs, file.realPath);
  return { buf: file.buffer, st: await stat(file.realPath), hash: sha256(file.buffer) };
};

export async function readIndexable(rootPath, relPath, read = readHashed) {
  try {
    return await read(path.join(rootPath, relPath));
  } catch (err) {
    return { gone: { skipped: true, reason: err.code === REFUSED ? REFUSED : 'file gone' } };
  }
}

export async function readDocumentForIndex(rootPath, relPath, mime, read) {
  const { buf, st, hash, gone } = await readIndexable(rootPath, relPath, read);
  if (gone) return { gone };
  return { buf, meta: { relPath, mime, size: st.size, mtime: st.mtime, hash } };
}

export function countIndexed(counts, key, onProgress) {
  counts[key]++;
  if (onProgress && counts[key] % 20 === 0) onProgress({ ...counts });
}

export async function indexEach(client, files, { counts, unit, pending, deferEmbedding, onProgress, reindex, embed, onIndexed, onSkipped }) {
  for await (const item of files) {
    try {
      const file = await readHashed(item.abs);
      countIndexed(counts, unit, onProgress);
      const result = await inSavepoint(client, async () => {
        const indexed = await reindex(item, file);
        if (indexed && !deferEmbedding) await embed(indexed.pending);
        return indexed;
      });
      if (!result) continue;
      if (deferEmbedding) for (const row of result.pending) pending.push(row);
      counts.changed++;
      onIndexed(result);
    } catch (err) {
      counts.skipped++;
      await onSkipped(item, err);
    }
  }
}

export async function embedEach(pending, generateEmbedding, write) {
  for (const { id, text } of pending) {
    const vec = await generateEmbedding(text, 'document').catch(() => null);
    if (vec) await write(id, vec);
  }
}
