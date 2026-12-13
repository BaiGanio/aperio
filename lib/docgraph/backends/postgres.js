// lib/docgraph/backends/postgres.js
// Postgres backend for docgraph. Parallel to backends/sqlite.js — same exported
// functions, pg dialect (pgvector for embeddings, tsvector/GIN for FTS, RRF
// fused in SQL). Mirrors lib/codegraph/backends/postgres.js conventions.
//
// Every export takes the store and pulls `.pool` internally; the dispatcher in
// indexer.js / docgraphHandlers.js routes to the right backend.

import path from 'path';
import { countIndexed, embedEach, pickRepoMatch, readDocumentForIndex, readHashed, toVec, userFacingError, withPgTransaction } from '../../helpers/graphBackend.js';
import { logError } from '../../helpers/logger.js';
import { chunkText } from '../chunk.js';
import { extractRefs } from '../extract-refs.js';
import { RETRIEVAL_LIMITS, buildCandidateManifest } from '../retrieval.js';
import { bridgeTag } from '../memory-bridge.js';
import { outlineOf, readDocumentBatches, refsOf, toHit } from '../backendShared.js';

// Postgres text/tsvector columns reject NUL (0x00); some inputs (e.g. lcov HTML
// reports) carry stray NULs. Strip them before insert — never meaningful here.
const noNul = (s) => (s == null ? s : String(s).replace(/\u0000/g, ""));

// Prefix tsquery ("introduc" → introduction). null when no usable tokens, so
// the caller falls back to plainto_tsquery on the raw text.
function tsPrefixQuery(q) {
  const tokens = q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return tokens.length ? tokens.map((t) => `${t}:*`).join(' & ') : null;
}

// ── Indexer primitives ───────────────────────────────────────────────────────

async function upsertRepo(client, rootPath) {
  const { rows } = await client.query(
    `INSERT INTO docgraph_repos (root_path) VALUES ($1)
     ON CONFLICT (root_path) DO UPDATE SET root_path = EXCLUDED.root_path
     RETURNING id`, [rootPath]
  );
  return rows[0].id;
}

// indexed_at is the version stamp sweepMissingFiles() pins its delete to
// (#532), so every restamp has to produce a *different* value. Two traps make
// plain now() unsafe for that: now() is the TRANSACTION's timestamp, so every
// document an indexing transaction touches gets the identical stamp and a
// restamp inside that same transaction changes nothing at all — hence
// clock_timestamp(), the real wall clock. GREATEST then covers the remainder:
// two restamps inside one clock tick would otherwise land on the same value,
// leaving a reindexed document still matching the pin the sweep captured
// before it. The table is named explicitly so this reads the stored row in
// both a plain UPDATE and an ON CONFLICT DO UPDATE (where bare `indexed_at`
// would be the proposed value, not the existing one).
const NEXT_STAMP =
  `GREATEST(clock_timestamp(), docgraph_documents.indexed_at + interval '1 microsecond')`;

async function upsertDocument(client, repoId, { relPath, mime, size, mtime, hash }) {
  const existing = await client.query(
    `SELECT id, sha256 FROM docgraph_documents WHERE repo_id = $1 AND rel_path = $2`,
    [repoId, relPath]
  );
  if (existing.rows[0]?.sha256 === hash) {
    // Unchanged content still counts as "seen just now": indexed_at has to
    // mean "last time we confirmed this document", not "last time its bytes
    // changed". A file deleted and recreated with identical content would
    // otherwise keep a stamp older than the sweep's scan and get deleted
    // (with its bridge memory) despite being back on disk.
    await client.query(`UPDATE docgraph_documents SET indexed_at=${NEXT_STAMP} WHERE id=$1`, [existing.rows[0].id]);
    return { docId: existing.rows[0].id, changed: false };
  }
  const { rows } = await client.query(
    `INSERT INTO docgraph_documents (repo_id, rel_path, mime, size, mtime, sha256, indexed_at)
     VALUES ($1,$2,$3,$4,$5,$6, clock_timestamp())
     ON CONFLICT (repo_id, rel_path) DO UPDATE
       SET mime=EXCLUDED.mime, size=EXCLUDED.size, mtime=EXCLUDED.mtime,
           sha256=EXCLUDED.sha256, indexed_at=${NEXT_STAMP}
     RETURNING id`,
    [repoId, relPath, mime, size, mtime, hash]
  );
  return { docId: rows[0].id, changed: true };
}

async function reindexDocument(client, docId, parsed) {
  await client.query(`UPDATE docgraph_documents SET title=$1, summary=$2 WHERE id=$3`,
    [noNul(parsed.title) ?? null, noNul(parsed.summary) ?? null, docId]);
  await client.query(`DELETE FROM docgraph_sections WHERE document_id=$1`, [docId]);
  await client.query(`DELETE FROM docgraph_refs WHERE document_id=$1`, [docId]);

  const localToDb = new Map();
  const pending = [];
  let chunkCount = 0, refCount = 0;
  for (const s of parsed.sections) {
    const parent = s.parentLocalId != null ? (localToDb.get(s.parentLocalId) ?? null) : null;
    const { rows } = await client.query(
      `INSERT INTO docgraph_sections (document_id, parent_id, ord, level, heading, text)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [docId, parent, s.ord, s.level, noNul(s.heading) ?? null, noNul(s.text) ?? '']
    );
    const sectionId = rows[0].id;
    localToDb.set(s.localId, sectionId);

    for (const [i, c] of chunkText(s.text).entries()) {
      const text = noNul(c.text);
      const { rows: cr } = await client.query(
        `INSERT INTO docgraph_chunks (document_id, section_id, ord, text, token_count)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [docId, sectionId, i, text, c.token_count]
      );
      pending.push({ id: cr[0].id, text });
      chunkCount++;
    }
    for (const ref of extractRefs(s.text)) {
      await client.query(
        `INSERT INTO docgraph_refs (document_id, section_id, kind, value) VALUES ($1,$2,$3,$4)`,
        [docId, sectionId, ref.kind, noNul(ref.value)]
      );
      refCount++;
    }
  }
  return { sectionCount: parsed.sections.length, chunkCount, refCount, pending };
}

async function embedInline(client, pending, generateEmbedding) {
  if (!generateEmbedding) return;
  await embedEach(pending, generateEmbedding, (id, vec) =>
    client.query(`UPDATE docgraph_chunks SET embedding=$1::vector WHERE id=$2`, [toVec(vec), id]));
}

// ── Public indexer API ──────────────────────────────────────────────────────

export async function indexRepoFiles(store, rootPath, fileIterator, { generateEmbedding, deferEmbedding = false, onProgress } = {}) {
  const client = await store.pool.connect();
  const counts = { docs: 0, changed: 0, sections: 0, chunks: 0, skipped: 0 };
  const pending = [];
  try {
    await client.query('BEGIN');
    const repoId = await upsertRepo(client, rootPath);

    for await (const { abs, rel, mime, extract } of fileIterator) {
      await client.query('SAVEPOINT doc');
      try {
        const { buf, st, hash } = await readHashed(abs);
        const { docId, changed } = await upsertDocument(client, repoId, {
          relPath: rel, mime, size: st.size, mtime: st.mtime, hash,
        });
        countIndexed(counts, 'docs', onProgress);
        if (!changed) { await client.query('RELEASE SAVEPOINT doc'); continue; }
        const parsed = await extract(buf, rel);
        const result = await reindexDocument(client, docId, parsed);
        if (deferEmbedding) for (const p of result.pending) pending.push(p);
        else await embedInline(client, result.pending, generateEmbedding);
        counts.changed++;
        counts.sections += result.sectionCount;
        counts.chunks += result.chunkCount;
        await client.query('RELEASE SAVEPOINT doc');
      } catch (err) {
        await client.query('ROLLBACK TO SAVEPOINT doc');
        counts.skipped++;
        logError(`[docgraph/pg] indexRepo: skipped ${rel}`, err, { repo: rootPath });
      }
    }
    await client.query(`UPDATE docgraph_repos SET last_indexed_at = now() WHERE id = $1`, [repoId]);
    await client.query('COMMIT');

    const { rows: dc } = await client.query(`SELECT COUNT(*)::int AS n FROM docgraph_documents WHERE repo_id=$1`, [repoId]);
    const { rows: cc } = await client.query(
      `SELECT COUNT(*)::int AS n FROM docgraph_chunks c JOIN docgraph_documents d ON d.id=c.document_id WHERE d.repo_id=$1`, [repoId]);
    return { ...counts, docCount: dc[0].n, chunkCount: cc[0].n, pending };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function indexOneFile(store, rootPath, relPath, { mime, extract, embedInlineFn = null } = {}) {
  const { buf, meta, gone } = await readDocumentForIndex(rootPath, relPath, mime);
  if (gone) return gone;
  return withPgTransaction(store, async (client) => {
    const repoId = await upsertRepo(client, rootPath);
    const { docId, changed } = await upsertDocument(client, repoId, meta);
    if (!changed) return { skipped: true, reason: 'unchanged' };
    const parsed = await extract(buf, relPath);
    const result = await reindexDocument(client, docId, parsed);
    await embedInline(client, result.pending, embedInlineFn);
    return { skipped: false, ...result };
  });
}

// Backfill a single chunk's embedding (async chunk-embedding queue target).
export async function setChunkEmbedding(store, chunkId, embedding) {
  await store.pool.query(`UPDATE docgraph_chunks SET embedding=$1::vector WHERE id=$2`, [toVec(embedding), chunkId]);
}

// Chunks missing a vector, in the same {id, text} shape indexRepoFiles()
// hands to the embed queue. The watcher's own bulkPending only covers chunks
// touched by *this* indexing pass — a repo that hasn't changed since the
// last index never gets requeued, so a provider change (which wipes
// docgraph_chunks.embedding entirely) would otherwise leave its chunks
// permanently unembedded. Called once at watcher startup alongside
// bulkPending, scoped to rootPath's own repo — otherwise every watched root
// re-enqueues every other root's pending chunks on its own startup.
// Every indexed docgraph root. Used by the reindex driver (issue #287, WS1)
// to fan the per-root pending scans above across all roots without
// introducing a second, graph-wide query shape.
export async function listRepoRoots(store) {
  const { rows } = await store.pool.query(`SELECT root_path FROM docgraph_repos ORDER BY root_path`);
  return rows.map(r => r.root_path);
}

// The ORDER BY is what makes `offset` mean the same thing across the reindex
// driver's successive pages.
export async function listChunksWithoutEmbeddings(store, rootPath, { limit = null, offset = 0 } = {}) {
  const { rows } = await store.pool.query(
    `SELECT c.id, c.text
       FROM docgraph_chunks c
       JOIN docgraph_documents d ON d.id = c.document_id
       JOIN docgraph_repos r ON r.id = d.repo_id
      WHERE c.embedding IS NULL AND r.root_path = $1
      ORDER BY c.id LIMIT $2 OFFSET $3`,
    [rootPath, limit, offset]
  );
  return rows.map(c => ({ id: c.id, text: c.text }));
}

// Internal — every call site below runs this INSIDE a transaction that has
// already locked the repo row (FOR UPDATE) and just confirmed, via its own
// DELETE...RETURNING a few lines above the call, exactly which relPaths
// really lost their document. That means this can purge unconditionally —
// no NOT EXISTS re-check needed — because the lock already rules out a
// concurrent writer touching any of these paths for the rest of the
// transaction (#360 review round 4, P1 & P2): a document delete and its
// memory purge either both land or neither does, and neither can ever be
// fooled by an in-flight, not-yet-committed reindex.
async function purgeBridgeMemoriesForRemovedPaths(client, rootPath, relPaths) {
  if (!relPaths.length) return;
  const tags = relPaths.map(rel => bridgeTag(`${rootPath}/${rel}`));
  // Wiki staleness BEFORE the delete — wiki_article_sources rows cascade-
  // delete the instant their memory row goes.
  await client.query(`
    UPDATE wiki_articles SET status = 'stale'
     WHERE status = 'fresh'
       AND id IN (
         SELECT article_id FROM wiki_article_sources
          WHERE memory_id IN (SELECT id FROM memories WHERE source = 'docgraph' AND tags && $1::text[])
       )
  `, [tags]);
  await client.query(`DELETE FROM memories WHERE source = 'docgraph' AND tags && $1::text[]`, [tags]);
}

const MISSING_REPO = Symbol('missing repo');

async function withLockedRepo(store, rootPath, missing, fn) {
  try {
    return await withPgTransaction(store, async (client) => {
      const { rows } = await client.query(`SELECT id FROM docgraph_repos WHERE root_path=$1 FOR UPDATE`, [rootPath]);
      if (!rows[0]) throw MISSING_REPO;
      return fn(client, rows[0].id);
    });
  } catch (err) {
    if (err === MISSING_REPO) return missing;
    throw err;
  }
}

export async function removeOneFile(store, rootPath, relPath) {
  return withLockedRepo(store, rootPath, { removed: false }, async (client, repoId) => {
    const { rowCount } = await client.query(
      `DELETE FROM docgraph_documents WHERE repo_id=$1 AND rel_path=$2`, [repoId, relPath]
    );
    if (rowCount > 0) await purgeBridgeMemoriesForRemovedPaths(client, rootPath, [relPath]);
    return { removed: rowCount > 0 };
  });
}

export async function documentExists(store, rootPath, relPath) {
  return withLockedRepo(store, rootPath, false, async (client, repoId) => {
    const { rows } = await client.query(
      `SELECT 1 FROM docgraph_documents WHERE repo_id=$1 AND rel_path=$2`, [repoId, relPath]
    );
    return rows.length > 0;
  });
}

export async function sweepMissingFiles(store, rootPath, statFn) {
  const { rows: r } = await store.pool.query(`SELECT id FROM docgraph_repos WHERE root_path=$1`, [rootPath]);
  if (!r[0]) return { removed: 0, relPaths: [] };
  const repoId = r[0].id;
  const { rows } = await store.pool.query(
    `SELECT id, rel_path, indexed_at::text AS indexed_at FROM docgraph_documents WHERE repo_id=$1`, [repoId]
  );
  const gone = [];
  for (const row of rows) {
    try { await statFn(path.join(rootPath, row.rel_path)); }
    catch { gone.push(row); }
  }
  if (!gone.length) return { removed: 0, relPaths: [] };
  return withPgTransaction(store, async (client) => {
    await client.query(`SELECT id FROM docgraph_repos WHERE id=$1 FOR UPDATE`, [repoId]);
    const { rows: deletedRows } = await client.query(
      `DELETE FROM docgraph_documents d
         USING (SELECT * FROM UNNEST($1::int[], $2::timestamptz[]) AS t(id, indexed_at)) v
         WHERE d.id = v.id
           AND d.indexed_at IS NOT DISTINCT FROM v.indexed_at
           AND d.repo_id = $3
       RETURNING d.rel_path`,
      [gone.map(g => g.id), gone.map(g => g.indexed_at), repoId]
    );
    const removed = deletedRows.map(x => x.rel_path);
    await purgeBridgeMemoriesForRemovedPaths(client, rootPath, removed);
    return { removed: removed.length, relPaths: removed };
  });
}

export async function deleteDocumentsPage(store, rootPath, limit) {
  return withLockedRepo(store, rootPath, [], async (client, repoId) => {
    const { rows } = await client.query(`
      DELETE FROM docgraph_documents
       WHERE id IN (SELECT id FROM docgraph_documents WHERE repo_id=$1 ORDER BY id LIMIT $2)
      RETURNING rel_path
    `, [repoId, limit]);
    const relPaths = rows.map(row => row.rel_path);
    await purgeBridgeMemoriesForRemovedPaths(client, rootPath, relPaths);
    return relPaths;
  });
}

export async function finalizeRepoDelete(store, rootPath) {
  return withLockedRepo(store, rootPath, { relPaths: [], deleted: false }, async (client, repoId) => {
    const { rows } = await client.query(
      `DELETE FROM docgraph_documents WHERE repo_id=$1 RETURNING rel_path`, [repoId]
    );
    const relPaths = rows.map(row => row.rel_path);
    await purgeBridgeMemoriesForRemovedPaths(client, rootPath, relPaths);
    const { rowCount } = await client.query(`DELETE FROM docgraph_repos WHERE id=$1`, [repoId]);
    return { relPaths, deleted: rowCount > 0 };
  });
}

// ── Read-side query API ──────────────────────────────────────────────────────

async function resolveRepoId(pool, folder) {
  if (!folder) return null;
  const exact = await pool.query(`SELECT id FROM docgraph_repos WHERE root_path=$1`, [folder]);
  if (exact.rows.length === 1) return exact.rows[0].id;
  const { rows } = await pool.query(
    `SELECT id, root_path FROM docgraph_repos WHERE root_path ILIKE '%' || $1 || '%'`, [folder]
  );
  return pickRepoMatch(rows, 'folder', folder);
}

export async function search(store, { query, folder, mime, limit = 20 }, { generateEmbedding, vectorEnabled } = {}) {
  const pool = store.pool;
  const repoId = await resolveRepoId(pool, folder);
  const useVector = vectorEnabled?.() ?? false;
  const queryVec = useVector ? await generateEmbedding?.(query, 'query').catch(() => null) : null;

  // Prefix-match each token so search-as-you-type works ("introduc" → introduction).
  // tsFn is an internal constant (never user input), so interpolating it is safe.
  const tsq = tsPrefixQuery(query);
  const tsFn = tsq ? 'to_tsquery' : 'plainto_tsquery';
  const tsParam = tsq ?? query;
  const terms = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

  if (!queryVec) {
    const params = [tsParam];
    const conds = [`to_tsvector('simple', c.text) @@ ${tsFn}('simple', $1)`];
    if (repoId) { params.push(repoId); conds.push(`d.repo_id = $${params.length}`); }
    if (mime)   { params.push(mime);   conds.push(`d.mime = $${params.length}`); }
    params.push(limit);
    const { rows } = await pool.query(
      `SELECT c.id AS chunk_id, c.section_id, c.text AS chunk_text,
              d.rel_path, d.title, d.mime, s.heading, s.level, r.root_path,
              ts_rank(to_tsvector('simple', c.text), ${tsFn}('simple', $1)) AS score
         FROM docgraph_chunks c
         JOIN docgraph_sections  s ON s.id = c.section_id
         JOIN docgraph_documents d ON d.id = c.document_id
         JOIN docgraph_repos     r ON r.id = d.repo_id
        WHERE ${conds.join(' AND ')} ORDER BY score DESC LIMIT $${params.length}`,
      params
    );
    return { matches: rows.map((r) => toHit(r, r.score, terms)), mode: 'fulltext' };
  }

  const params = [toVec(queryVec), tsParam];
  let idx = 3;
  const extra = [];
  if (repoId) { extra.push(`AND d.repo_id = $${idx++}`); params.push(repoId); }
  if (mime)   { extra.push(`AND d.mime = $${idx++}`);    params.push(mime); }
  const extras = extra.join(' ');
  params.push(limit);
  const { rows } = await pool.query(`
    WITH vector_ranked AS (
      SELECT c.id, ROW_NUMBER() OVER (ORDER BY c.embedding <=> $1::vector) AS rank
        FROM docgraph_chunks c JOIN docgraph_documents d ON d.id = c.document_id
       WHERE c.embedding IS NOT NULL ${extras}
       LIMIT 60
    ),
    fts_ranked AS (
      SELECT c.id, ROW_NUMBER() OVER (
               ORDER BY ts_rank(to_tsvector('simple', c.text), ${tsFn}('simple', $2)) DESC) AS rank
        FROM docgraph_chunks c JOIN docgraph_documents d ON d.id = c.document_id
       WHERE to_tsvector('simple', c.text) @@ ${tsFn}('simple', $2) ${extras}
       LIMIT 60
    ),
    fused AS (
      -- FTS (text) is authoritative; vector-only rows are kept only when there
      -- are no lexical hits at all, so a weak embedding model can't float an
      -- irrelevant chunk above (or alongside) real text matches.
      SELECT COALESCE(f.id, v.id) AS id, f.rank AS fts_rank, v.rank AS vec_rank
        FROM fts_ranked f FULL OUTER JOIN vector_ranked v ON v.id = f.id
    )
    SELECT c.id AS chunk_id, c.section_id, c.text AS chunk_text,
           d.rel_path, d.title, d.mime, s.heading, s.level, r.root_path,
           COALESCE(1.0/(60+fu.fts_rank), 0.0) + COALESCE(1.0/(60+fu.vec_rank), 0.0) AS score
      FROM fused fu
      JOIN docgraph_chunks    c ON c.id = fu.id
      JOIN docgraph_sections  s ON s.id = c.section_id
      JOIN docgraph_documents d ON d.id = c.document_id
      JOIN docgraph_repos     r ON r.id = d.repo_id
     WHERE fu.fts_rank IS NOT NULL OR NOT EXISTS (SELECT 1 FROM fts_ranked)
     ORDER BY (fu.fts_rank IS NULL), fu.fts_rank NULLS LAST, fu.vec_rank NULLS LAST
     LIMIT $${idx}
  `, params);
  return { matches: rows.map((r) => toHit(r, r.score, terms)), mode: 'hybrid' };
}

export async function outline(store, { path: docPath, folder }) {
  const pool = store.pool;
  const repoId = await resolveRepoId(pool, folder);
  const docParams = repoId ? [docPath, repoId] : [docPath];
  const { rows: docs } = await pool.query(
    `SELECT d.id, d.title, d.mime, d.summary, r.root_path
       FROM docgraph_documents d JOIN docgraph_repos r ON r.id = d.repo_id
      WHERE d.rel_path = $1 ${repoId ? 'AND d.repo_id = $2' : ''}
      ORDER BY r.root_path LIMIT 1`, docParams
  );
  if (!docs[0]) return null;
  const doc = docs[0];
  const { rows: sections } = await pool.query(
    `SELECT s.id, s.parent_id, s.ord, s.level, s.heading,
            (SELECT COUNT(*)::int FROM docgraph_chunks c WHERE c.section_id = s.id) AS chunks
       FROM docgraph_sections s WHERE s.document_id = $1 ORDER BY s.ord`, [doc.id]
  );
  return outlineOf(docPath, doc, sections);
}

export async function context(store, { path: docPath, section_id, chunk_id, folder }) {
  const pool = store.pool;
  const repoId = await resolveRepoId(pool, folder);

  if (chunk_id != null) {
    const params = repoId ? [chunk_id, repoId] : [chunk_id];
    const { rows } = await pool.query(
      `SELECT c.text, c.ord, s.heading, d.rel_path, r.root_path
         FROM docgraph_chunks c
         JOIN docgraph_sections  s ON s.id = c.section_id
         JOIN docgraph_documents d ON d.id = c.document_id
         JOIN docgraph_repos     r ON r.id = d.repo_id
        WHERE c.id = $1 ${repoId ? 'AND d.repo_id = $2' : ''} LIMIT 1`, params
    );
    return rows[0] ? { mode: 'chunk', heading: rows[0].heading, rel_path: rows[0].rel_path, root_path: rows[0].root_path, text: rows[0].text } : null;
  }

  if (section_id == null) throw userFacingError('section_id or chunk_id is required');
  const params = repoId ? [section_id, repoId] : [section_id];
  const { rows } = await pool.query(
    `SELECT s.heading, s.text, d.rel_path, r.root_path
       FROM docgraph_sections s
       JOIN docgraph_documents d ON d.id = s.document_id
       JOIN docgraph_repos     r ON r.id = d.repo_id
      WHERE s.id = $1 ${repoId ? 'AND d.repo_id = $2' : ''} LIMIT 1`, params
  );
  if (!rows[0]) return null;
  return { mode: 'section', heading: rows[0].heading, rel_path: rows[0].rel_path, root_path: rows[0].root_path, text: rows[0].text };
}

export async function repos(store) {
  const { rows } = await store.pool.query(`
    SELECT r.id, r.root_path, r.last_indexed_at,
           COUNT(DISTINCT d.id)::int AS docs,
           COUNT(c.id)::int          AS chunks,
           COALESCE(
             jsonb_object_agg(d.mime, 1) FILTER (WHERE d.mime IS NOT NULL), '{}'
           ) AS by_mime_raw
      FROM docgraph_repos r
      LEFT JOIN docgraph_documents d ON d.repo_id = r.id
      LEFT JOIN docgraph_chunks    c ON c.document_id = d.id
     GROUP BY r.id ORDER BY r.last_indexed_at DESC NULLS LAST
  `);
  // jsonb_object_agg collapses duplicate mimes, so recompute counts explicitly.
  const out = [];
  for (const r of rows) {
    const { rows: mimes } = await store.pool.query(
      `SELECT mime, COUNT(*)::int AS n FROM docgraph_documents WHERE repo_id=$1 GROUP BY mime ORDER BY n DESC`, [r.id]
    );
    out.push({
      id: r.id, root_path: r.root_path, last_indexed_at: r.last_indexed_at,
      docs: r.docs, chunks: r.chunks, repo: path.basename(r.root_path),
      by_mime: Object.fromEntries(mimes.map((m) => [m.mime, m.n])),
    });
  }
  return { repos: out };
}

export async function manifest(store, { query = '', folder, mime, limit = RETRIEVAL_LIMITS.maxCandidates } = {}) {
  const pool = store.pool;
  const repoId = await resolveRepoId(pool, folder);
  const params = [];
  const conditions = [];
  if (repoId) { params.push(repoId); conditions.push(`d.repo_id = $${params.length}`); }
  if (mime) { params.push(mime); conditions.push(`d.mime = $${params.length}`); }
  // Candidate scoring uses title/summary/headings only — never section body
  // text. Manifest-first means bounded metadata reads before any content
  // read; string_agg(s.text) here would materialize every document's full
  // body for the whole corpus before the candidate limit is even applied,
  // contradicting that contract (real bodies are read later, per-candidate,
  // by batch() below, which is bounded to the requested id list).
  const { rows } = await pool.query(`
    SELECT d.id, d.repo_id, r.root_path, d.rel_path, d.mime, d.size,
           d.mtime, d.sha256, d.title, d.summary,
           string_agg(COALESCE(s.heading, ''), ' ') AS headings
      FROM docgraph_documents d
      JOIN docgraph_repos r ON r.id = d.repo_id
      LEFT JOIN docgraph_sections s ON s.document_id = d.id
     ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
     GROUP BY d.id, r.root_path
  `, params);
  return buildCandidateManifest(rows, { query, limit });
}

export async function batch(store, { candidates = [], ...limits } = {}) {
  const pool = store.pool;
  return readDocumentBatches(candidates, limits, {
    readIdentities: async (ids) => (await pool.query(
      `SELECT d.id, d.sha256, d.rel_path, d.mime, d.title, r.root_path
         FROM docgraph_documents d
         JOIN docgraph_repos r ON r.id = d.repo_id
        WHERE d.id = ANY($1::bigint[])`,
      [ids],
    )).rows,
    readTexts: async (ids) => (await pool.query(`
      SELECT d.id, d.sha256, d.mime, d.title, d.rel_path, r.root_path,
             string_agg(s.text, E'\\n\\n' ORDER BY s.ord) AS text
        FROM docgraph_documents d
        JOIN docgraph_repos r ON r.id = d.repo_id
        LEFT JOIN docgraph_sections s ON s.document_id = d.id
       WHERE d.id = ANY($1::bigint[])
       GROUP BY d.id, r.root_path
    `, [ids])).rows,
  });
}

export async function refs(store, { ref, folder, limit = 50 }) {
  const pool = store.pool;
  const repoId = await resolveRepoId(pool, folder);
  const params = repoId ? [ref, repoId, limit] : [ref, limit];
  const { rows } = await pool.query(
    `SELECT DISTINCT rf.kind, rf.value, rf.section_id, s.heading,
            d.rel_path, d.title, d.mime, r.root_path
       FROM docgraph_refs rf
       JOIN docgraph_documents d ON d.id = rf.document_id
       JOIN docgraph_repos     r ON r.id = d.repo_id
       LEFT JOIN docgraph_sections s ON s.id = rf.section_id
      WHERE lower(rf.value) = lower($1) ${repoId ? 'AND d.repo_id = $2' : ''}
      ORDER BY d.rel_path LIMIT $${repoId ? 3 : 2}`, params
  );
  return refsOf(ref, rows);
}
