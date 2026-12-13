import path from 'path';
import { RETRIEVAL_LIMITS, retrieveInBatches } from './retrieval.js';
import { snippetOf } from './snippet.js';

const documentOf = (r) => ({ rel_path: r.rel_path, title: r.title, mime: r.mime, repo: path.basename(r.root_path), root_path: r.root_path });

export const toHit = (r, score, terms = []) => ({
  score,
  document: documentOf(r),
  section: { id: r.section_id, heading: r.heading, level: r.level },
  chunk_id: r.chunk_id,
  snippet: snippetOf(r.chunk_text, terms),
});

export const outlineOf = (docPath, doc, sections) => ({
  path: docPath, title: doc.title, mime: doc.mime, summary: doc.summary,
  repo: path.basename(doc.root_path), root_path: doc.root_path, sections,
});

export const refsOf = (ref, rows) => ({
  ref,
  matches: rows.map((row) => ({
    kind: row.kind,
    value: row.value,
    document: documentOf(row),
    section: { id: row.section_id, heading: row.heading },
  })),
});

const candidateIds = (candidates) => candidates.map(c => Number(c.id)).filter(Number.isInteger);
const keep = (row, c, key) => (key in row ? row[key] : c[key]);

async function withTrustedIdentity(candidates, readIdentities) {
  const ids = candidateIds(candidates);
  const trustedById = new Map((ids.length ? await readIdentities(ids) : []).map(r => [Number(r.id), r]));
  return candidates.map(c => {
    const row = trustedById.get(Number(c.id));
    if (!row) return { ...c, sha256: null };
    return {
      ...c,
      sha256: row.sha256 ?? null,
      rel_path: keep(row, c, 'rel_path'),
      root_path: keep(row, c, 'root_path'),
      mime: keep(row, c, 'mime'),
      title: keep(row, c, 'title'),
    };
  });
}

export async function readDocumentBatches(candidates, { signal, sessionId, deferCommit, batch_size, max_file_bytes, max_batch_bytes, max_total_bytes }, { readIdentities, readTexts }) {
  return retrieveInBatches(await withTrustedIdentity(candidates, readIdentities), {
    signal,
    sessionId,
    deferCommit,
    batchSize: batch_size ?? RETRIEVAL_LIMITS.batchSize,
    maxFileBytes: max_file_bytes ?? RETRIEVAL_LIMITS.maxFileBytes,
    maxBatchBytes: max_batch_bytes ?? RETRIEVAL_LIMITS.maxBatchBytes,
    maxTotalBytes: max_total_bytes ?? RETRIEVAL_LIMITS.maxTotalBytes,
    readBatch: async (batchCandidates) => {
      if (signal?.aborted) {
        const err = new Error('Document batch read aborted');
        err.name = 'AbortError';
        throw err;
      }
      const ids = candidateIds(batchCandidates);
      if (!ids.length) return [];
      return (await readTexts(ids)).map(row => ({
        id: row.id,
        sha256: row.sha256 ?? null,
        text: row.text ?? '',
        bytes: Buffer.byteLength(row.text ?? '', 'utf8'),
        mime: row.mime,
        title: row.title,
        rel_path: row.rel_path,
        root_path: row.root_path,
      }));
    },
  });
}
