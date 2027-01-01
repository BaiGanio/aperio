// db/sqlite/wiki.js
// Wiki sub-store (store.wiki compatibility shape). Table names are
// configurable so the same class backs both the user-facing wiki (default
// names below) and the agent's self-wiki (self_wiki_articles /
// self_wiki_article_sources — see agent-self-memory.md Phase 2). Self-wiki has
// no search surface (only self_wiki_write/self_wiki_get exist), so it never
// calls search()/listWithoutEmbeddings()/setEmbedding() and is constructed
// without an `fts`/`vec` table — those methods are simply unused on that path.

import { randomUUID } from 'node:crypto';
import { logError } from '../../lib/helpers/logger.js';
import { wikiChanged, wikiTierClause } from '../storeShared.js';
import { tagsMatch } from './search.js';
import { ftsMatchQuery, nowIso, rowToArticle, vecBuf } from './mappers.js';

export const WIKI_TABLES = { articles: 'wiki_articles', sources: 'wiki_article_sources', fts: 'wiki_articles_fts', vec: 'vec_wiki' };
export const SELF_WIKI_TABLES = { articles: 'self_wiki_articles', sources: 'self_wiki_article_sources' };

export class SqliteWiki {
  constructor(db, tables = WIKI_TABLES) { this.db = db; this.t = tables; }

  _insertSources(id, memoryIds) {
    const insSource = this.db.prepare(`INSERT INTO ${this.t.sources} (article_id, memory_id) VALUES (?, ?)`);
    for (const memId of (memoryIds ?? [])) {
      try { insSource.run(id, memId); }
      catch (err) { logError(`[sqlite/wiki] skip unknown source memory ${memId}`, err); }
    }
  }

  async upsert({ slug, title, summary, body_md, tags, generated_by, source_hash, source_memory_ids, expected_revision }, embedding) {
    const { articles, sources, vec } = this.t;
    const tagsJson = JSON.stringify(tags ?? []);

    const tx = this.db.transaction(() => {
      const existing = this.db.prepare(`SELECT id, revision, rowid FROM ${articles} WHERE slug = ?`).get(slug);
      if (expected_revision != null && existing?.revision !== expected_revision) throw wikiChanged(slug);
      let id, revision, rowid;
      if (existing) {
        id       = existing.id;
        revision = existing.revision + 1;
        rowid    = existing.rowid;
        this.db.prepare(`
          UPDATE ${articles}
             SET title = ?, summary = ?, body_md = ?, tags = ?,
                 generated_by = ?, generated_at = ?, source_hash = ?,
                 revision = ?, status = 'fresh'
           WHERE id = ?
        `).run(title, summary ?? null, body_md, tagsJson,
                generated_by ?? null, nowIso(), source_hash ?? null, revision, id);
      } else {
        id = randomUUID();
        revision = 1;
        const info = this.db.prepare(`
          INSERT INTO ${articles} (id, slug, title, summary, body_md, tags, generated_by, source_hash, revision)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
        `).run(id, slug, title, summary ?? null, body_md, tagsJson,
                generated_by ?? null, source_hash ?? null);
        rowid = info.lastInsertRowid;
      }

      if (vec) this.db.prepare(`DELETE FROM ${vec} WHERE rowid = ?`).run(BigInt(rowid));
      if (embedding && vec) {
        this.db.prepare(`INSERT INTO ${vec} (rowid, embedding) VALUES (?, ?)`)
          .run(BigInt(rowid), vecBuf(embedding));
      }

      this.db.prepare(`DELETE FROM ${sources} WHERE article_id = ?`).run(id);
      this._insertSources(id, source_memory_ids);
      return { id, revision, inserted: !existing };
    });
    return tx();
  }
  async proposeDraft({ slug, title, summary, body_md, tags, generated_by, source_memory_ids }) {
    const { articles } = this.t;
    const existing = this.db.prepare(`SELECT id FROM ${articles} WHERE slug = ?`).get(slug);
    if (existing) throw new Error(`Wiki article with slug "${slug}" already exists`);

    const id = randomUUID();
    const tagsJson = JSON.stringify(tags ?? []);
    const tx = this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO ${articles} (id, slug, title, summary, body_md, tags, generated_by, source_hash, revision, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'draft')
      `).run(id, slug, title, summary ?? null, body_md, tagsJson, generated_by ?? null, null);

      this._insertSources(id, source_memory_ids);
      return { id, slug, revision: 1 };
    });
    return tx();
  }

  listDrafts() {
    const { articles } = this.t;
    return this.db.prepare(`
      SELECT id, slug, title, summary, tags, generated_by, generated_at, revision
        FROM ${articles} WHERE status = 'draft' ORDER BY generated_at DESC
    `).all().map(r => ({ ...r, tags: JSON.parse(r.tags ?? '[]') }));
  }

  publishDraft(slug) {
    const { articles } = this.t;
    const row = this.db.prepare(`SELECT id FROM ${articles} WHERE slug = ? AND status = 'draft'`).get(slug);
    if (!row) throw new Error(`Draft with slug "${slug}" not found`);
    this.db.prepare(`UPDATE ${articles} SET status = 'fresh', generated_at = ? WHERE id = ?`)
      .run(nowIso(), row.id);
    return { id: row.id, slug, status: 'fresh' };
  }

  async list({ tag, status, updated_since, limit = 25, offset = 0, maxTier = 3 }) {
    const { articles } = this.t;
    const cap  = Math.min(Math.max(parseInt(limit,  10) || 25, 1), 100);
    const off  = Math.max(parseInt(offset, 10) || 0, 0);
    const parts = [wikiTierClause(articles, maxTier)];
    const params = {};
    if (status) { parts.push(`status = @status`);                              params.status = status; }
    else        { parts.push(`status <> 'archived'`); }
    if (tag)    { parts.push(`EXISTS (SELECT 1 FROM json_each(tags) WHERE value = @tag)`); params.tag = tag; }
    if (updated_since) { parts.push(`generated_at >= @us`); params.us = updated_since; }
    const where = parts.join(' AND ');
    const rows = this.db.prepare(`
      SELECT slug, title, summary, tags, status, revision, generated_at, generated_by
        FROM ${articles}
       WHERE ${where}
       ORDER BY generated_at DESC
       LIMIT @cap OFFSET @off
    `).all({ ...params, cap, off });
    return rows.map(rowToArticle);
  }

  async get(slug) {
    const { articles, sources } = this.t;
    const row = this.db.prepare(`
      SELECT id, slug, title, summary, body_md, tags, status,
             generated_by, generated_at, revision
        FROM ${articles}
       WHERE slug = ?
    `).get(slug);
    if (!row) return null;
    const rows = this.db.prepare(`
      SELECT memory_id FROM ${sources} WHERE article_id = ?
    `).all(row.id).map(r => r.memory_id);
    return { ...rowToArticle(row), source_memory_ids: rows };
  }

  async search({ query, queryEmbedding, tags, status, limit = 10, mode = 'auto', maxTier = 3 }) {
    const { articles, fts, vec } = this.t;
    const cap = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 25);
    const ftsQuery  = ftsMatchQuery(query);
    const useVector = !!queryEmbedding && mode !== 'fulltext';
    const useText   = !!ftsQuery && mode !== 'semantic';
    if (!useVector && !ftsQuery) return [];

    const params = status ? { status } : {};
    const where = [
      status ? 'a.status = @status' : `a.status <> 'archived'`,
      wikiTierClause('a', maxTier),
      ...tagsMatch(tags, params, 'a'),
    ].join(' AND ');
    const matching = `v.rowid IN (SELECT a.rowid FROM ${articles} a WHERE ${where})`;

    if (useVector && useText) {
      const rows = this.db.prepare(`
        WITH vector_ranked AS (
          SELECT v.rowid AS rid, ROW_NUMBER() OVER (ORDER BY v.distance) AS rank
            FROM ${vec} v
           WHERE v.embedding MATCH @vec AND k = 60 AND ${matching}
        ),
        fts_ranked AS (
          SELECT f.rowid AS rid, ROW_NUMBER() OVER (ORDER BY bm25(${fts}, 4.0, 1.0)) AS rank
            FROM ${fts} f
            JOIN ${articles} a ON a.rowid = f.rowid
           WHERE ${fts} MATCH @q AND ${where}
           LIMIT 60
        ),
        fused AS (
          SELECT COALESCE(v.rid, f.rid) AS rid,
                 COALESCE(1.0 / (60 + v.rank), 0.0) + COALESCE(1.0 / (60 + f.rank), 0.0) AS rrf
            FROM vector_ranked v
            LEFT JOIN fts_ranked f ON v.rid = f.rid
          UNION
          SELECT COALESCE(v.rid, f.rid) AS rid,
                 COALESCE(1.0 / (60 + v.rank), 0.0) + COALESCE(1.0 / (60 + f.rank), 0.0) AS rrf
            FROM fts_ranked f
            LEFT JOIN vector_ranked v ON v.rid = f.rid
        )
        SELECT a.id, a.slug, a.title, a.summary, a.tags, a.status, a.revision, a.generated_at,
               MAX(fu.rrf) * CASE WHEN a.status = 'stale' THEN 0.7 ELSE 1.0 END AS score
          FROM fused fu
          JOIN ${articles} a ON a.rowid = fu.rid
         GROUP BY a.id
         ORDER BY score DESC
         LIMIT @cap
      `).all({ ...params, vec: vecBuf(queryEmbedding), q: ftsQuery, cap });
      return rows.map(r => ({ ...rowToArticle(r), score: Number(r.score) }));
    }

    if (useVector) {
      const rows = this.db.prepare(`
        SELECT a.id, a.slug, a.title, a.summary, a.tags, a.status, a.revision, a.generated_at,
               (1.0 - vec_distance_cosine(v.embedding, @vec)) * CASE WHEN a.status='stale' THEN 0.7 ELSE 1.0 END AS score
          FROM ${vec} v
          JOIN ${articles} a ON a.rowid = v.rowid
         WHERE v.embedding MATCH @vec AND k = 60 AND ${matching}
         ORDER BY score DESC
         LIMIT @cap
      `).all({ ...params, vec: vecBuf(queryEmbedding), cap });
      return rows.map(r => ({ ...rowToArticle(r), score: Number(r.score) }));
    }

    const rows = this.db.prepare(`
      SELECT a.id, a.slug, a.title, a.summary, a.tags, a.status, a.revision, a.generated_at,
             (-bm25(${fts}, 4.0, 1.0)) * CASE WHEN a.status='stale' THEN 0.7 ELSE 1.0 END AS score
        FROM ${fts} f
        JOIN ${articles} a ON a.rowid = f.rowid
       WHERE ${fts} MATCH @q AND ${where}
       ORDER BY score DESC
       LIMIT @cap
    `).all({ ...params, q: ftsQuery, cap });
    return rows.map(r => ({ ...rowToArticle(r), score: Number(r.score) }));
  }

  async listWithoutEmbeddings({ limit = null, offset = 0, maxTier = 3 } = {}) {
    const { articles, vec } = this.t;
    return this.db.prepare(`
      SELECT a.id, a.title, a.body_md
        FROM ${articles} a
        LEFT JOIN ${vec} v ON v.rowid = a.rowid
       WHERE v.rowid IS NULL
         AND ${wikiTierClause('a', maxTier)}
       ORDER BY a.rowid
       LIMIT ? OFFSET ?
    `).all(limit ?? -1, offset);
  }

  async setEmbedding(id, embedding) {
    const { articles, vec } = this.t;
    const row = this.db.prepare(`SELECT rowid FROM ${articles} WHERE id = ?`).get(id);
    if (!row) return;
    this.db.prepare(`DELETE FROM ${vec} WHERE rowid = ?`).run(BigInt(row.rowid));
    this.db.prepare(`INSERT INTO ${vec} (rowid, embedding) VALUES (?, ?)`)
      .run(BigInt(row.rowid), vecBuf(embedding));
  }

  async close() { /* shared connection — main store closes it */ }
}
