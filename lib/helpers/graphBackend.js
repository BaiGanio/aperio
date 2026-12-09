import { readFile, stat } from 'fs/promises';
import { createHash } from 'crypto';
import path from 'path';

export const toVec = (e) => `[${e.join(',')}]`;
export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

export async function readIndexable(rootPath, relPath) {
  const abs = path.join(rootPath, relPath);
  try {
    const buf = await readFile(abs);
    const st = await stat(abs);
    return { buf, st, hash: sha256(buf) };
  } catch {
    return { gone: { skipped: true, reason: 'file gone' } };
  }
}

export async function readDocumentForIndex(rootPath, relPath, mime) {
  const { buf, st, hash, gone } = await readIndexable(rootPath, relPath);
  if (gone) return { gone };
  return { buf, meta: { relPath, mime, size: st.size, mtime: st.mtime, hash } };
}

export async function withPgTransaction(store, fn) {
  const client = await store.pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
