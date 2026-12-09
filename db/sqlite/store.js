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
//   • Postgres pgvector returns cosine *distance* (0=same); sqlite-vec returns
//     the same. We expose `similarity = 1 - distance` so callers see the same
//     range as before.
//   • FTS5 BM25 returns *negative* scores (smaller = better). We negate so
//     "higher = better" matches Postgres' ts_rank.

import { isLite } from '../../lib/config.js';
import Database from 'better-sqlite3';
import { loadVectorExtension, fallbackVecTableSql, reconcileVecSidecars } from './vecSupport.js';
import { randomUUID } from 'node:crypto';
import { mkdirSync, existsSync } from 'fs';
import { dirname, resolve } from 'path';
import { runSqliteMigrations } from '../migrate-sqlite.js';
import logger, { logError } from '../../lib/helpers/logger.js';
import { recordRebuiltVectorStores } from '../../lib/helpers/vecMeta.js';
import { getOrCreateKey, prepareDatabase, finalizeDatabase, isEncryptionEnabled, isPlaintextSqlite } from '../encrypt.js';
import { WIKI_SEED } from '../wiki-seed.js';
import { MEMORY_SEED } from '../memory-seed.js';
import { MEMORY_SEED_LITE } from '../memory-seed-lite.js';
import { SELF_MEMORY_SEED } from '../self-memory-seed.js';
import { AGENT_JOB_SEED } from '../agent-job-seed.js';
import { normalizeAgentJobDefinition } from '../../lib/agent/job-spec.js';
import { DB_TABLES, isAllowedTable } from '../tables.js';
import { decryptDbFileInPlace } from './encryption.js';
import { restrictFileMode, precreateSecureFile } from '../../lib/helpers/secureFile.js';
import { SqliteWiki, SELF_WIKI_TABLES } from './wiki.js';
import { recallMemories, recallSelfMemories } from './search.js';
import {
  assertJsonPersistable,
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

const SqliteStoreBase = composeStore(
  withPortability,
  withVectorMeta,
  withSelfMemories,
  withAgentJobs,
  withAgentInterrupts,
  withIssueTriage,
);

const EMBED_DIMS = parseInt(process.env.EMBEDDING_DIMS || '1024', 10);
const DEFAULT_PATH = process.env.SQLITE_PATH || './.sqlite/aperio.db';
// The database file plus every sidecar SQLite may put beside it. All of them
// carry the same rows, so all of them get the same 0600 treatment.
const DB_FILE_SUFFIXES = ['', '-wal', '-shm', '-journal'];

// Tighten a database file and every sidecar that can hold the same rows, for each
// given root path. Two roots matter when encryption is on: openPath is the
// decrypted temp copy we actually read/write, while dbPath holds the encrypted
// blob — but a pre-#466 unclean shutdown in WAL mode can have left *plaintext*
// -wal/-shm next to dbPath, and nothing else ever revisits them.
export function _hardenDbFiles(...roots) {
  for (const root of new Set(roots.filter(Boolean))) {
    for (const suffix of DB_FILE_SUFFIXES) restrictFileMode(root + suffix);
  }
}

// Logical vector store name → its vec0 sidecar table. Single source for
// clearing (all or one) and resizing, so a new store can't be added to one
// path and forgotten in the other. Keys must match VECTOR_STORES in
// lib/helpers/vecMeta.js — a test asserts that.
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
    const memory = DEFAULT_PATH === ':memory:';
    const dbPath = memory ? ':memory:' : resolve(DEFAULT_PATH);
    if (!memory) mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });

    if (!memory && !isEncryptionEnabled() && existsSync(dbPath) && !isPlaintextSqlite(dbPath)) {
      decryptDbFileInPlace(dbPath);
    }

    const encryptKey = memory ? null : getOrCreateKey();
    const tempDbPath = encryptKey ? prepareDatabase(dbPath, encryptKey) : null;
    const encrypted = tempDbPath !== null;
    const isFresh = encrypted
      ? !existsSync(dbPath)
      : (memory ? true : !existsSync(dbPath));

    const openPath = encrypted ? tempDbPath : dbPath;
    if (!memory) precreateSecureFile(openPath);

    if (!memory) _hardenDbFiles(openPath, dbPath);

    let rebuiltVectorStores = [];
    try {
      if (!memory && !isFresh && existsSync(openPath)) {
        rebuiltVectorStores = reconcileVecSidecars(openPath).rebuilt;
      }
    } finally {
      if (!memory) _hardenDbFiles(openPath, dbPath);
    }

    const db = new Database(openPath);
    if (!memory) _hardenDbFiles(openPath, dbPath);
    db.pragma(encrypted ? 'journal_mode = DELETE' : 'journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('synchronous = NORMAL');
    db.pragma('busy_timeout = 5000');

    const vectorSupported = loadVectorExtension(db);
    if (!isFresh && vectorSupported) {
      try {
        const probe = db.prepare(`SELECT vec_length(?) AS d`).get(vecBuf(new Array(EMBED_DIMS).fill(0)));
        if (probe.d !== EMBED_DIMS) {
          throw new Error(`vector dim mismatch — set EMBEDDING_DIMS=${probe.d} or delete ${dbPath}`);
        }
      } catch (err) {
        logger.debug(`[sqlite] dim probe skipped: ${err.message}`);
      }
    }

    await runSqliteMigrations(db, { vectorSupported });
    if (!memory) _hardenDbFiles(openPath, dbPath);
    const store = new SqliteStore(db);
    store._vectorSupported = vectorSupported;
    store._rebuiltVectorStores = rebuiltVectorStores;
    if (rebuiltVectorStores.length) await recordRebuiltVectorStores(store, rebuiltVectorStores);
    store._encrypted        = encrypted;
    store._encryptKey       = encryptKey;
    store._encryptTempPath  = tempDbPath;
    store._encryptSourcePath = dbPath;

    const memorySeed = isLite() ? MEMORY_SEED_LITE : MEMORY_SEED;
    const memoryCount = db.prepare(`SELECT COUNT(*) AS n FROM memories`).get().n;
    if (memoryCount === 0) {
      const insMem = db.prepare(`
        INSERT INTO memories (id, type, title, content, tags, importance, source, pinned)
        VALUES (?, ?, ?, ?, ?, ?, 'system', ?)
      `);
      const txMem = db.transaction(() => {
        for (const m of memorySeed) {
          insMem.run(
            randomUUID(), m.type, m.title, m.content,
            JSON.stringify(m.tags ?? []),
            m.importance ?? 3,
            m.pinned ? 1 : 0,
          );
        }
      });
      txMem();
      logger.info(`[sqlite] Seeded ${memorySeed.length} baseline memories.`);
    }

    const articleCount = db.prepare(`SELECT COUNT(*) AS n FROM wiki_articles`).get().n;
    if (articleCount === 0) {
      const ins = db.prepare(`
        INSERT INTO wiki_articles (id, slug, title, summary, body_md, tags, generated_by, source_hash, revision)
        VALUES (?, ?, ?, ?, ?, ?, 'system', NULL, 1)
      `);
      const tx = db.transaction(() => {
        for (const a of WIKI_SEED) {
          ins.run(randomUUID(), a.slug, a.title, a.summary ?? null, a.body_md,
                  JSON.stringify(a.tags ?? []));
        }
      });
      tx();
      logger.info(`[sqlite] Seeded ${WIKI_SEED.length} baseline wiki articles.`);
    }

    const selfCount = db.prepare(`SELECT COUNT(*) AS n FROM self_memories`).get().n;
    if (selfCount === 0) {
      const insSelf = db.prepare(`
        INSERT INTO self_memories (id, title, content, tags, importance, source, lang, confidence, generated_by)
        VALUES (?, ?, ?, ?, ?, 'system', 'english', 1.0, 'seed')
      `);
      const txSelf = db.transaction(() => {
        for (const s of SELF_MEMORY_SEED) {
          insSelf.run(randomUUID(), s.title, s.content, JSON.stringify(s.tags ?? []), s.importance ?? 3);
        }
      });
      txSelf();
      logger.info(`[sqlite] Seeded ${SELF_MEMORY_SEED.length} baseline self-memories.`);
    }

    const jobCount = db.prepare(`SELECT COUNT(*) AS n FROM agent_jobs`).get().n;
    if (jobCount === 0) {
      const insJob = db.prepare(`
        INSERT INTO agent_jobs (id, enabled, definition, updated_at)
        VALUES (?, ?, ?, ?)
      `);
      const txJobs = db.transaction(() => {
        for (const job of AGENT_JOB_SEED) {
          const { id, enabled, created_at, updated_at, ...definition } = normalizeAgentJobDefinition(job);
          insJob.run(id, enabled ? 1 : 0, JSON.stringify(definition), nowIso());
        }
      });
      txJobs();
      logger.info(`[sqlite] Seeded ${AGENT_JOB_SEED.length} baseline background-agent job(s).`);
    }

    return store;
  }

  async close() {
    // When encryption is enabled, checkpoint writes and re-encrypt the
    // temp DB back to the source path before closing.
    if (this._encrypted) {
      try {
        // wal_checkpoint is a no-op in DELETE journal mode (our default
        // for encrypted DBs), but safe to call either way.
        this.db.pragma('wal_checkpoint(TRUNCATE)');
      } catch { /* DELETE mode — no WAL to checkpoint */ }
      finalizeDatabase(this._encryptSourcePath, this._encryptTempPath, this._encryptKey);
    }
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

  // ── Insert / bulkInsert ───────────────────────────────────────────────────
  // Synchronous core of insert() — just the row write. Split
  // out so approvePending() can compose it into ITS OWN db.transaction() (the
  // pending-row status check and the memory insert must commit atomically, or
  // two concurrent approvals of the same pending id can both pass the
  // status='pending' check and each create a promoted memory).
  _insertRowSync(input, embedding) {
    const id = randomUUID();
    const info = this.db.prepare(`
      INSERT INTO memories (id, type, title, content, tags, importance, tier, expires_at, source, lang, confidence)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, input.type, input.title, input.content,
      JSON.stringify(input.tags ?? []),
      input.importance ?? 3,
      input.tier ?? 1,
      input.expires_at ? new Date(input.expires_at).toISOString() : null,
      input.source ?? 'manual',
      input.lang ?? 'english',
      input.confidence ?? 1.0,
    );
    if (embedding) {
      this.db.prepare(`INSERT INTO vec_memories (rowid, embedding) VALUES (?, ?)`)
        .run(BigInt(info.lastInsertRowid), vecBuf(embedding));
    }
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
    const insMem = this.db.prepare(`
      INSERT INTO memories (id, type, title, content, tags, importance, tier, expires_at, source, lang, confidence)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const tx = this.db.transaction(() => {
      for (const input of inputs) {
        const id = randomUUID();
        insMem.run(
          id, input.type, input.title, input.content,
          JSON.stringify(input.tags ?? []),
          input.importance ?? 3,
          input.tier ?? 1,
          input.expires_at ? new Date(input.expires_at).toISOString() : null,
          input.source ?? 'import',
          input.lang ?? 'english',
          input.confidence ?? 1.0,
        );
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
        tier: row.tier, source: row.source, lang: row.lang,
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
  async listWithoutEmbeddings({ limit = null, offset = 0 } = {}) {
    return this.db.prepare(`
      SELECT m.id, m.title, m.content FROM memories m
       LEFT JOIN vec_memories v ON v.rowid = m.rowid
       WHERE v.rowid IS NULL AND m.valid_until IS NULL
       ORDER BY m.rowid
       LIMIT ? OFFSET ?
    `).all(limit ?? -1, offset);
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

    const merged = {
      type:       input.type       ?? existing.type,
      title:      input.title      ?? existing.title,
      content:    input.content    ?? existing.content,
      tags:       input.tags       ?? existing.tags,
      importance: input.importance ?? existing.importance,
      tier:       input.tier       ?? existing.tier,
      expires_at: existing.expires_at ?? null,
      source:     existing.source,
      lang:       existing.lang,
      confidence: input.confidence ?? existing.confidence,
    };

    const newId = randomUUID();
    const tx = this.db.transaction(() => {
      this.db.prepare(`UPDATE memories SET valid_until = ? WHERE id = ?`).run(nowIso(), id);
      const info = this.db.prepare(`
        INSERT INTO memories (id, type, title, content, tags, importance, tier, expires_at, source, lang, confidence)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        newId, merged.type, merged.title, merged.content,
        JSON.stringify(merged.tags ?? []),
        merged.importance,
        merged.tier ?? 1,
        merged.expires_at ? new Date(merged.expires_at).toISOString() : null,
        merged.source, merged.lang, merged.confidence,
      );
      if (embedding) {
        this.db.prepare(`INSERT INTO vec_memories (rowid, embedding) VALUES (?, ?)`)
          .run(BigInt(info.lastInsertRowid), vecBuf(embedding));
      }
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
    this.db.prepare(`DELETE FROM vec_memories WHERE rowid = ?`).run(BigInt(row.rowid));
    this.db.prepare(`INSERT INTO vec_memories (rowid, embedding) VALUES (?, ?)`)
      .run(BigInt(row.rowid), vecBuf(embedding));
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
    if (!tags?.length) return 0;
    let deleted = 0;
    for (let i = 0; i < tags.length; i += batchSize) {
      const batch = tags.slice(i, i + batchSize);
      const tagPlaceholders = batch.map(() => '?').join(',');
      const rows = this.db.prepare(`
        SELECT id FROM memories m
         WHERE m.source = ?
           AND EXISTS (SELECT 1 FROM json_each(m.tags) je WHERE je.value IN (${tagPlaceholders}))
      `).all(source, ...batch);
      if (!rows.length) continue;
      const ids = rows.map(r => r.id);
      const idPlaceholders = ids.map(() => '?').join(',');
      this.db.prepare(`
        UPDATE wiki_articles SET status = 'stale'
         WHERE status = 'fresh'
           AND id IN (SELECT article_id FROM wiki_article_sources WHERE memory_id IN (${idPlaceholders}))
      `).run(...ids);
      this.db.prepare(`DELETE FROM memories WHERE id IN (${idPlaceholders})`).run(...ids);
      deleted += ids.length;
    }
    return deleted;
  }

  // ── Recall (hybrid / semantic / fulltext) ─────────────────────────────────
  async recall(args) {
    return recallMemories(this.db, args);
  }

  // ── Duplicates ────────────────────────────────────────────────────────────
  async findDuplicates(threshold) {
    // Brute-force pairwise cosine over the current rows.
    const rows = this.db.prepare(`
      SELECT m.id, m.title, m.type, v.embedding
        FROM memories m
        JOIN vec_memories v ON v.rowid = m.rowid
       WHERE m.valid_until IS NULL
    `).all();
    // Decode embeddings (sqlite-vec returns BLOB → Buffer; reinterpret as Float32).
    const decoded = rows.map(r => ({
      id: r.id, title: r.title, type: r.type,
      vec: new Float32Array(r.embedding.buffer, r.embedding.byteOffset, r.embedding.byteLength / 4),
    }));
    const out = [];
    for (let i = 0; i < decoded.length; i++) {
      for (let j = i + 1; j < decoded.length; j++) {
        const a = decoded[i], b = decoded[j];
        if (a.vec.length !== b.vec.length) continue;
        let dot = 0, na = 0, nb = 0;
        for (let k = 0; k < a.vec.length; k++) {
          dot += a.vec[k] * b.vec[k];
          na  += a.vec[k] * a.vec[k];
          nb  += b.vec[k] * b.vec[k];
        }
        const sim = dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
        if (sim >= threshold) {
          out.push({
            id_a: a.id, title_a: a.title, type_a: a.type,
            id_b: b.id, title_b: b.title, type_b: b.type,
            similarity: sim,
          });
        }
      }
    }
    return out.sort((x, y) => y.similarity - x.similarity).slice(0, 20);
  }

  async mergeDuplicate(id_a, id_b) {
    const tx = this.db.transaction(() => {
      const a = this._getByIdSync(id_a);
      const b = this._getByIdSync(id_b);
      if (a && b && !a.content.includes(b.content.slice(0, 40))) {
        this.db.prepare(`UPDATE memories SET content = content || ' | ' || ? WHERE id = ?`)
          .run(b.content, id_a);
      }
      this.db.prepare(`
        UPDATE wiki_articles SET status = 'stale'
         WHERE status = 'fresh'
           AND id IN (SELECT article_id FROM wiki_article_sources WHERE memory_id = ?)
      `).run(id_b);
      this.db.prepare(`UPDATE OR IGNORE wiki_article_sources SET memory_id = ? WHERE memory_id = ?`)
        .run(id_a, id_b);
      this.db.prepare(`DELETE FROM memories WHERE id = ?`).run(id_b);
    });
    tx();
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
             mmproj
        FROM model_facts
       ORDER BY alias
    `).all();
  }

}
