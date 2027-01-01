// db/sqlite/store.js
// SqliteStore: the SQLite backend for Aperio.
//
// Surface area matches PostgresStore, plus the store.wiki sub-store shape.
// The store keeps no in-memory copy of the memories table: every read is a query.
//
// Storage layout:
//   • memories         — main table; rowid is the FTS5 + vec0 join key
//   • memories_fts     — FTS5 over title+content (BM25)
//   • vec_memories     — sqlite-vec virtual table holding embeddings
//   • wiki_articles    — same trio for the wiki
//   • settings         — k/v JSONB-like store
//
// Search semantics match Postgres:
//   • mode='fulltext'  — BM25 only
//   • mode='semantic'  — cosine distance only
//   • mode='auto'      — Reciprocal Rank Fusion of both
//
// Notes on dialect mapping:
//   • FTS5 BM25 returns *negative* scores (smaller = better). We negate so
//     "higher = better" matches Postgres' ts_rank.

import { createHash, randomUUID } from 'node:crypto';
import { logError } from '../../lib/helpers/logger.js';
import { recordRebuiltVectorStores } from '../../lib/helpers/vecMeta.js';
import { createTimeSlicer } from '../../lib/helpers/timeSlice.js';
import { cosineSimilarity } from '../../lib/helpers/vectorMath.js';
import { savedTier } from '../../lib/privacy/tiers.js';
import { localeToPgConfig } from '../postgres/mappers.js';
import { openDatabase, seedDatabase } from './bootstrap.js';
import { closeSharedCopy } from './sharedCopy.js';
import { DB_TABLES, isAllowedTable } from '../tables.js';
import { SqliteWiki, SELF_WIKI_TABLES } from './wiki.js';
import { recallMemories, recallSelfMemories } from './search.js';
import { assertJsonPersistable, deleteInTagBatches, mergeDuplicateText, mergeMemoryUpdate, sameText } from '../storeShared.js';
import {
  nowIso,
  parseJsonColumn,
  rowToMemory,
  rowToSelf,
  vecBuf,
} from './mappers.js';

// Per-domain mixins. Each holds the methods of one cohesive responsibility,
// moved verbatim out of this file by S3.2 (aperio-reset); db/postgres/store.js
// composes a mirror set under the same names. See db/mixins.js for why these
// are mixins rather than helper modules, and
// tests/unit/db/store-surface-parity.test.js for the guard that fails if one
// backend gains or loses a method the other does not.
import { composeStore } from '../mixins.js';
import { withPortability } from './portability.js';
import { withVectorMeta } from './vectorMeta.js';
import { withSelfMemories } from './selfMemories.js';
import { withAgentJobs } from './agentJobs.js';
import { withAgentInterrupts } from './agentInterrupts.js';
import { withIssueTriage } from './issueTriage.js';

const PAIRS_PER_TICK = 64;

const INSERT_MEMORY_SQL = `
  INSERT INTO memories (id, type, title, content, tags, importance, tier, expires_at, source, lang, confidence, pinned)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

function memoryRowValues(id, input, defaultSource) {
  return [
    id, input.type, input.title, input.content,
    JSON.stringify(input.tags ?? []),
    input.importance ?? 3,
    input.tier ?? 1,
    input.expires_at ? new Date(input.expires_at).toISOString() : null,
    input.source ?? defaultSource,
    input.lang ?? 'english',
    input.confidence ?? 1.0,
    input.pinned ? 1 : 0,
  ];
}

const SqliteStoreBase = composeStore(
  withPortability,
  withVectorMeta,
  withSelfMemories,
  withAgentJobs,
  withAgentInterrupts,
  withIssueTriage,
);

// ── Main store ──────────────────────────────────────────────────────────────
export class SqliteStore extends SqliteStoreBase {
  constructor(db) {
    super();
    this.db       = db;
    this.wiki     = new SqliteWiki(db);
    this.selfWiki = new SqliteWiki(db, SELF_WIKI_TABLES);
    this._vectorSupported = true;
    this._rebuiltVectorStores = [];
  }

  // Read by lib/helpers/vecMeta.js to serve every store FTS-only when the
  // platform has no sqlite-vec extension. PostgresStore has no equivalent —
  // pgvector is a server-side extension that is either installed or the
  // migrations fail outright — so the gate treats `undefined` as supported.
  get vectorSupported() {
    return this._vectorSupported !== false;
  }

  // Logical store names whose vector storage was physically rebuilt at open
  // time, destroying their embeddings. lib/helpers/embeddings.js marks these
  // stale so the reindex driver refills them; empty on every ordinary boot.
  get rebuiltVectorStores() {
    return this._rebuiltVectorStores ?? [];
  }

  static async init() {
    const { db, dbPath, sharedCopy, vectorSupported, rebuiltVectorStores } = await openDatabase();
    const store = new SqliteStore(db);
    store._vectorSupported = vectorSupported;
    store._rebuiltVectorStores = rebuiltVectorStores;
    if (rebuiltVectorStores.length) await recordRebuiltVectorStores(store, rebuiltVectorStores);
    store._sharedCopy = sharedCopy;
    store._encryptSourcePath = dbPath;
    seedDatabase(db);
    return store;
  }

  async close() {
    if (this._sharedCopy) return closeSharedCopy(this.db, this._sharedCopy);
    try { this.db.close(); } catch (err) { logError('[sqlite] close failed', err); }
  }

  // ── Counts ────────────────────────────────────────────────────────────────
  async counts() {
    const row = this.db.prepare(`
      SELECT COUNT(*) AS total,
             SUM(CASE WHEN v.rowid IS NOT NULL THEN 1 ELSE 0 END) AS embedded
        FROM memories m
        LEFT JOIN vec_memories v ON v.rowid = m.rowid
    `).get();
    // `current` = recall-able rows the UI actually shows (latest, unexpired),
    // distinct from `total` which counts tombstoned/superseded versions too.
    const current = this.db.prepare(
      `SELECT COUNT(*) AS c FROM memories
        WHERE valid_until IS NULL AND (expires_at IS NULL OR expires_at > ?)`
    ).get(nowIso()).c;
    return { total: Number(row.total), embedded: Number(row.embedded ?? 0), current: Number(current) };
  }

  _writeVector(rowid, vector) {
    this.db.prepare(`DELETE FROM vec_memories WHERE rowid = ?`).run(BigInt(rowid));
    this.db.prepare(`INSERT INTO vec_memories (rowid, embedding) VALUES (?, ?)`).run(BigInt(rowid), vector);
  }

  _readVector(id) {
    return this.db.prepare(`
      SELECT embedding FROM vec_memories WHERE rowid = (SELECT rowid FROM memories WHERE id = ?)
    `).get(id)?.embedding ?? null;
  }

  _writeMemoryRow(id, input, defaultSource, vector) {
    const info = this.db.prepare(INSERT_MEMORY_SQL).run(...memoryRowValues(id, input, defaultSource));
    if (vector) this._writeVector(info.lastInsertRowid, vector);
  }

  _insertRowSync(input, embedding) {
    const id = randomUUID();
    this._writeMemoryRow(id, input, 'manual', embedding && vecBuf(embedding));
    return id;
  }

  async insert(input, embedding) {
    const tx = this.db.transaction(() => this._insertRowSync(input, embedding));
    const id = tx();
    return this.getById(id);
  }

  async bulkInsert(inputs) {
    if (!inputs.length) return [];
    const ids = [];
    const insMem = this.db.prepare(INSERT_MEMORY_SQL);
    const tx = this.db.transaction(() => {
      for (const input of inputs) {
        const id = randomUUID();
        insMem.run(...memoryRowValues(id, input, 'import'));
        ids.push(id);
      }
    });
    tx();
    return ids.map(id => this._getByIdSync(id));
  }

  // ── Read ─────────────────────────────────────────────────────────────────
  _getByIdSync(id) {
    return rowToMemory(this.db.prepare(`SELECT * FROM memories WHERE id = ?`).get(id));
  }
  async getById(id) { return this._getByIdSync(id); }

  async getLiveByIds(ids) {
    if (!ids?.length) return [];
    return this.db.prepare(`
      SELECT id, title, updated_at FROM memories
       WHERE id IN (SELECT value FROM json_each(?))
         AND valid_until IS NULL
         AND (expires_at IS NULL OR expires_at > ?)
    `).all(JSON.stringify(ids), nowIso());
  }

  // ── Pending memories (inbox) ─────────────────────────────────────────────
  async insertPending(input) {
    const id = randomUUID();
    const now = nowIso();
    this.db.prepare(`
      INSERT INTO pending_memories
        (id, type, title, content, tags, importance, tier, proposed_at, source, lang, confidence, status, session_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?, 'pending', ?)
    `).run(
      id, input.type ?? 'fact', input.title, input.content,
      JSON.stringify(input.tags ?? []), input.importance ?? 3,
      input.tier ?? 1, now, input.source ?? 'agent',
      input.lang ?? 'english', input.confidence ?? 1.0,
      input.session_id ?? null
    );
    return { id, title: input.title, type: input.type ?? 'fact', status: 'pending' };
  }

  listPending() {
    return this.db.prepare(`
      SELECT * FROM pending_memories WHERE status = 'pending' ORDER BY proposed_at DESC
    `).all().map(r => ({ ...r, tags: JSON.parse(r.tags ?? '[]') }));
  }

  countPending() {
    return this.db.prepare(
      `SELECT COUNT(*) AS c FROM pending_memories WHERE status = 'pending'`
    ).get().c;
  }

  async approvePending(id, embedding = null) {
    const result = this.db.transaction(() => {
      const row = this.db.prepare(
        `SELECT * FROM pending_memories WHERE id = ? AND status = 'pending'`
      ).get(id);
      if (!row) throw new Error(`Pending memory ${id} not found`);

      const memId = this._insertRowSync({
        type: row.type, title: row.title, content: row.content,
        tags: JSON.parse(row.tags ?? '[]'), importance: row.importance,
        tier: savedTier(row.tier, JSON.parse(row.tags ?? '[]')), source: row.source, lang: localeToPgConfig(row.lang),
        confidence: row.confidence,
      }, embedding);

      const info = this.db.prepare(
        `UPDATE pending_memories SET status = 'approved', reviewed_at = ? WHERE id = ? AND status = 'pending'`
      ).run(nowIso(), id);
      if (info.changes === 0) throw new Error(`Pending memory ${id} was already reviewed`);

      return { id: memId, title: row.title };
    })();
    return result;
  }

  rejectPending(id) {
    const row = this.db.prepare(
      `SELECT * FROM pending_memories WHERE id = ? AND status = 'pending'`
    ).get(id);
    if (!row) throw new Error(`Pending memory ${id} not found`);
    this.db.prepare(
      `UPDATE pending_memories SET status = 'rejected', reviewed_at = ? WHERE id = ?`
    ).run(nowIso(), id);
    return { id, status: 'rejected' };
  }

  async listAll() {
    return this.db.prepare(`
      SELECT * FROM memories
       WHERE valid_until IS NULL AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY pinned DESC, importance DESC
    `).all(nowIso()).map(rowToMemory);
  }

  // `limit`/`offset` let the reindex driver walk a large corpus in bounded
  // pages instead of holding every pending row's full text in memory at once.
  // The ORDER BY is what makes an offset mean the same thing across calls.
  async listWithoutEmbeddings({ limit = null, offset = 0, maxTier = 3 } = {}) {
    return this.db.prepare(`
      SELECT m.id, m.title, m.content FROM memories m
       LEFT JOIN vec_memories v ON v.rowid = m.rowid
       WHERE v.rowid IS NULL AND m.valid_until IS NULL AND m.tier <= ?
       ORDER BY m.rowid
       LIMIT ? OFFSET ?
    `).all(maxTier, limit ?? -1, offset);
  }

  // ── Generic DB browser (whitelisted tables only) ─────────────────────────
  async listTables() {
    return DB_TABLES.map(({ name, label }) => {
      // For memories, count what the UI actually shows: current, unexpired rows.
      const { sql, params } = name === 'memories'
        ? { sql: `SELECT COUNT(*) AS c FROM memories
                   WHERE valid_until IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
            params: [nowIso()] }
        : { sql: `SELECT COUNT(*) AS c FROM ${name}`, params: [] };
      return { name, label, count: this.db.prepare(sql).get(...params).c };
    });
  }

  async readTable(name) {
    if (!isAllowedTable(name)) throw new Error(`Unknown table: ${name}`);
    const where  = name === 'memories'
      ? ` WHERE valid_until IS NULL AND (expires_at IS NULL OR expires_at > ?)` : '';
    const params = name === 'memories' ? [nowIso()] : [];
    const stmt    = this.db.prepare(`SELECT * FROM ${name}${where}`);
    const columns = stmt.columns().map(c => c.name);
    return { columns, rows: stmt.all(...params) };
  }

  async update(id, input, embedding) {
    const existing = this._getByIdSync(id);
    if (!existing)                throw new Error(`Memory ${id} not found`);
    if (existing.valid_until)     throw new Error(`Memory ${id} has been superseded`);

    const merged = mergeMemoryUpdate(input, existing);

    const newId = randomUUID();
    const tx = this.db.transaction(() => {
      this.db.prepare(`UPDATE memories SET valid_until = ? WHERE id = ?`).run(nowIso(), id);
      const kept = sameText(merged, existing) ? this._readVector(id) : null;
      this._writeMemoryRow(newId, merged, 'manual', embedding ? vecBuf(embedding) : kept);
      this.db.prepare(`
        UPDATE wiki_articles SET status = 'stale'
         WHERE status = 'fresh'
           AND id IN (SELECT article_id FROM wiki_article_sources WHERE memory_id = ?)
      `).run(id);
      this.db.prepare(`UPDATE wiki_article_sources SET memory_id = ? WHERE memory_id = ?`)
        .run(newId, id);
    });
    tx();
    return this._getByIdSync(newId);
  }

  async setEmbedding(id, embedding) {
    const row = this.db.prepare(`SELECT rowid FROM memories WHERE id = ?`).get(id);
    if (!row) return;
    this._writeVector(row.rowid, vecBuf(embedding));
  }

  async hasEmbedding(id) {
    const row = this.db.prepare(`
      SELECT 1 FROM vec_memories WHERE rowid = (SELECT rowid FROM memories WHERE id = ?)
    `).get(id);
    return !!row;
  }

  async setPin(id, pinned) {
    const info = this.db.prepare(`
      UPDATE memories SET pinned = ? WHERE id = ? AND valid_until IS NULL
    `).run(pinned ? 1 : 0, id);
    return info.changes > 0;
  }

  async setExpiry(id, expiresAt) {
    const info = this.db.prepare(`
      UPDATE memories SET expires_at = ? WHERE id = ? AND valid_until IS NULL
    `).run(expiresAt ? new Date(expiresAt).toISOString() : null, id);
    return info.changes > 0;
  }

  async delete(id) {
    const row = this.db.prepare(`SELECT title FROM memories WHERE id = ?`).get(id);
    if (!row) return null;
    this.db.prepare(`
      UPDATE wiki_articles SET status = 'stale'
       WHERE status = 'fresh'
         AND id IN (SELECT article_id FROM wiki_article_sources WHERE memory_id = ?)
    `).run(id);
    this.db.prepare(`DELETE FROM memories WHERE id = ?`).run(id);
    return row.title;
  }

  async deleteByTagsAndSource(tags, source, { batchSize = 500 } = {}) {
    return deleteInTagBatches(tags, batchSize, batch => {
      const tagPlaceholders = batch.map(() => '?').join(',');
      const rows = this.db.prepare(`
        SELECT id FROM memories m
         WHERE m.source = ?
           AND EXISTS (SELECT 1 FROM json_each(m.tags) je WHERE je.value IN (${tagPlaceholders}))
      `).all(source, ...batch);
      if (!rows.length) return 0;
      const ids = rows.map(r => r.id);
      const idPlaceholders = ids.map(() => '?').join(',');
      this.db.prepare(`
        UPDATE wiki_articles SET status = 'stale'
         WHERE status = 'fresh'
           AND id IN (SELECT article_id FROM wiki_article_sources WHERE memory_id IN (${idPlaceholders}))
      `).run(...ids);
      this.db.prepare(`DELETE FROM memories WHERE id IN (${idPlaceholders})`).run(...ids);
      return ids.length;
    });
  }

  // ── Recall (hybrid / semantic / fulltext) ─────────────────────────────────
  async recall(args) {
    return recallMemories(this.db, args);
  }

  // ── Duplicates ────────────────────────────────────────────────────────────
  _liveVectors() {
    return this.db.prepare(`
      SELECT m.id, m.title, m.type, m.tier, v.embedding
        FROM memories m
        JOIN vec_memories v ON v.rowid = m.rowid
       WHERE m.valid_until IS NULL
       ORDER BY m.id
    `);
  }

  async memoryVectorsFingerprint() {
    const hash = createHash('sha256');
    for (const { id, tier, embedding } of this._liveVectors().iterate()) hash.update(`${id}${tier}`).update(embedding);
    return hash.digest('hex');
  }

  async findDuplicates(threshold) {
    const rows = this._liveVectors().all();
    const slicer = createTimeSlicer({ checkEvery: 1 });
    const decoded = rows.map(r => ({
      id: r.id, title: r.title, type: r.type, tier: r.tier,
      vec: new Float32Array(r.embedding.buffer, r.embedding.byteOffset, r.embedding.byteLength / 4),
    }));
    const out = [];
    for (let i = 0; i < decoded.length; i++) {
      for (let j = i + 1; j < decoded.length; j++) {
        if (j % PAIRS_PER_TICK === 0) await slicer.tick();
        const a = decoded[i], b = decoded[j];
        const sim = cosineSimilarity(a.vec, b.vec);
        if (sim !== null && sim >= threshold) {
          out.push({
            id_a: a.id, title_a: a.title, type_a: a.type, tier_a: a.tier,
            id_b: b.id, title_b: b.title, type_b: b.type, tier_b: b.tier,
            similarity: sim,
          });
        }
      }
    }
    return out.sort((x, y) => y.similarity - x.similarity).slice(0, 20);
  }

  async mergeDuplicate(id_a, id_b) {
    return this.db.transaction(() => {
      const merged = mergeDuplicateText(this._getByIdSync(id_a), this._getByIdSync(id_b));
      if (!merged) return null;
      if (merged.changed) this.db.prepare(`UPDATE memories SET content = ? WHERE id = ?`).run(merged.content, id_a);
      this.db.prepare(`
        UPDATE wiki_articles SET status = 'stale'
         WHERE status = 'fresh'
           AND id IN (SELECT article_id FROM wiki_article_sources WHERE memory_id = ?)
      `).run(id_b);
      this.db.prepare(`UPDATE OR IGNORE wiki_article_sources SET memory_id = ? WHERE memory_id = ?`)
        .run(id_a, id_b);
      this.db.prepare(`DELETE FROM memories WHERE id = ?`).run(id_b);
      return merged;
    })();
  }

  // ── Wiki drafts (parity with PostgresStore — api-wiki.js and the
  //    wiki_propose handler call these on the top-level store, not store.wiki) ─
  async proposeWikiDraft(draft) {
    return this.wiki.proposeDraft(draft);
  }

  async listWikiDrafts() {
    const rows = this.db.prepare(`
      SELECT id, slug, title, summary, tags, generated_by, generated_at, revision
        FROM wiki_articles WHERE status = 'draft' ORDER BY generated_at DESC
    `).all();
    return rows.map(r => ({ ...r, tags: r.tags ? JSON.parse(r.tags) : [] }));
  }

  async publishWikiDraft(slug) {
    const row = this.db.prepare(`SELECT id FROM wiki_articles WHERE slug = ? AND status = 'draft'`).get(slug);
    if (!row) throw new Error(`Draft with slug "${slug}" not found`);
    this.db.prepare(`UPDATE wiki_articles SET status = 'fresh', generated_at = ? WHERE id = ?`)
      .run(nowIso(), row.id);
    return { id: row.id, slug, status: 'fresh' };
  }

  // ── Settings (k/v JSON) ───────────────────────────────────────────────────
  async getSetting(key) {
    const row = this.db.prepare(`SELECT value FROM settings WHERE key = ?`).get(key);
    return row ? JSON.parse(row.value) : null;
  }

  async setSetting(key, value) {
    this.db.prepare(`
      INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(key, JSON.stringify(value), nowIso());
    return value;
  }

  async getSettings() {
    const rows = this.db.prepare(`SELECT key, value FROM settings`).all();
    return Object.fromEntries(rows.map(r => [r.key, JSON.parse(r.value)]));
  }

  async deleteSetting(key) {
    const info = this.db.prepare(`DELETE FROM settings WHERE key = ?`).run(key);
    return info.changes > 0;
  }

  async getModelFacts() {
    return this.db.prepare(`
      SELECT alias, hf,
             size_gb AS sizeGB,
             max_context AS maxContext,
             kv_bytes_per_token AS kvBytesPerToken,
             architecture,
             active_params AS activeParams,
             mmproj,
             disk_backed_gb AS diskBackedGB,
             kv_fixed_gb AS kvFixedGB
        FROM model_facts
       ORDER BY alias
    `).all();
  }

}
