import { existsSync, mkdirSync } from 'fs';
import { dirname } from 'path';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { normalizeAgentJobDefinition } from '../../lib/agent/job-spec.js';
import { isLite } from '../../lib/config.js';
import logger from '../../lib/helpers/logger.js';
import { precreateSecureFile, restrictFileMode } from '../../lib/helpers/secureFile.js';
import { AGENT_JOB_SEED } from '../agent-job-seed.js';
import { getOrCreateKey, isEncryptionEnabled, isPlaintextSqlite } from '../encrypt.js';
import { MEMORY_SEED_LITE } from '../memory-seed-lite.js';
import { MEMORY_SEED } from '../memory-seed.js';
import { MEMORY_CORRECTIONS, WIKI_CORRECTIONS } from '../seed-corrections.js';
import { runSqliteMigrations } from '../migrate-sqlite.js';
import { SELF_MEMORY_SEED } from '../self-memory-seed.js';
import { WIKI_SEED } from '../wiki-seed.js';
import { decryptDbFileInPlace } from './encryption.js';
import { nowIso, vecBuf } from './mappers.js';
import { sqlitePath } from './path.js';
import { joinSharedCopy, lockDatabase } from './sharedCopy.js';
import { loadVectorExtension, reconcileVecSidecars } from './vecSupport.js';

const EMBED_DIMS = parseInt(process.env.EMBEDDING_DIMS || '1024', 10);
const DB_PATH = sqlitePath();
const DB_FILE_SUFFIXES = ['', '-wal', '-shm', '-journal'];

export function _hardenDbFiles(...roots) {
  for (const root of new Set(roots.filter(Boolean))) {
    for (const suffix of DB_FILE_SUFFIXES) restrictFileMode(root + suffix);
  }
}

function prepareFile(dbPath) {
  if (!isEncryptionEnabled() && existsSync(dbPath) && !isPlaintextSqlite(dbPath)) {
    decryptDbFileInPlace(dbPath);
  }

  const key = getOrCreateKey([dbPath]);
  const sharedCopy = key ? { dbPath, key, ...joinSharedCopy(dbPath, key) } : null;
  const isFresh = !existsSync(dbPath);
  const openPath = sharedCopy?.copyPath ?? dbPath;
  const harden = () => _hardenDbFiles(openPath, dbPath);

  precreateSecureFile(openPath);
  harden();
  let rebuiltVectorStores = [];
  try {
    if (!isFresh && existsSync(openPath)) rebuiltVectorStores = reconcileVecSidecars(openPath).rebuilt;
  } catch (err) {
    sharedCopy?.leave();
    throw err;
  } finally {
    harden();
  }
  return { openPath, sharedCopy, isFresh, rebuiltVectorStores, harden };
}

const inMemory = () => ({
  openPath: ':memory:', sharedCopy: null, isFresh: true, rebuiltVectorStores: [], harden: () => {},
});

function applyPragmas(db, encrypted) {
  db.pragma(encrypted ? 'journal_mode = DELETE' : 'journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
}

function probeVectorDims(db, dbPath) {
  try {
    const probe = db.prepare(`SELECT vec_length(?) AS d`).get(vecBuf(new Array(EMBED_DIMS).fill(0)));
    if (probe.d !== EMBED_DIMS) {
      throw new Error(`vector dim mismatch — set EMBEDDING_DIMS=${probe.d} or delete ${dbPath}`);
    }
  } catch (err) {
    logger.debug(`[sqlite] dim probe skipped: ${err.message}`);
  }
}

async function openPrepared(dbPath, { openPath, sharedCopy, isFresh, rebuiltVectorStores, harden }) {
  const db = new Database(openPath);
  try {
    harden();
    applyPragmas(db, sharedCopy !== null);

    const vectorSupported = loadVectorExtension(db);
    if (!isFresh && vectorSupported) probeVectorDims(db, dbPath);

    await runSqliteMigrations(db, { vectorSupported });
    harden();
    return { db, dbPath, sharedCopy, vectorSupported, rebuiltVectorStores };
  } catch (err) {
    db.close();
    sharedCopy?.leave();
    throw err;
  }
}

export async function openDatabase(dbPath = DB_PATH) {
  if (dbPath === ':memory:') return openPrepared(dbPath, inMemory());
  mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  const release = isEncryptionEnabled() ? await lockDatabase(dbPath) : null;
  try {
    return await openPrepared(dbPath, prepareFile(dbPath));
  } finally {
    release?.();
  }
}

function seedWhenEmpty(db, { table, insert, rows, values, label }) {
  if (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n > 0) return;
  const statement = db.prepare(insert);
  db.transaction(() => {
    for (const row of rows) statement.run(...values(row));
  })();
  logger.info(`[sqlite] Seeded ${rows.length} baseline ${label}.`);
}

function correctOldSeeds(db) {
  const findMemories = (retired) => db.prepare(`
    SELECT id, rowid FROM memories
     WHERE source = 'system' AND valid_until IS NULL AND title = ? AND content IN (${retired.map(() => '?').join(', ')})
  `);
  const fixMemory = db.prepare('UPDATE memories SET content = ? WHERE id = ?');
  const dropVector = db.prepare('DELETE FROM vec_memories WHERE rowid = ?');
  const fixArticle = db.prepare(`
    UPDATE wiki_articles SET body_md = replace(body_md, ?, ?), revision = revision + 1
     WHERE slug = ? AND generated_by = 'system' AND revision = 1 AND instr(body_md, ?) > 0
  `);
  db.transaction(() => {
    for (const { title, content, retired } of MEMORY_CORRECTIONS) {
      for (const { id, rowid } of findMemories(retired).all(title, ...retired)) {
        fixMemory.run(content, id);
        dropVector.run(BigInt(rowid));
      }
    }
    for (const { slug, was, now } of WIKI_CORRECTIONS) fixArticle.run(was, now, slug, was);
  })();
}

const tagsJson = (row) => JSON.stringify(row.tags ?? []);

function agentJobValues(job) {
  const { id, enabled, created_at, updated_at, ...definition } = normalizeAgentJobDefinition(job);
  return [id, enabled ? 1 : 0, JSON.stringify(definition), nowIso()];
}

export function seedDatabase(db) {
  seedWhenEmpty(db, {
    table: 'memories',
    insert: `
      INSERT INTO memories (id, type, title, content, tags, importance, source, pinned)
      VALUES (?, ?, ?, ?, ?, ?, 'system', ?)
    `,
    rows: isLite() ? MEMORY_SEED_LITE : MEMORY_SEED,
    values: (m) => [randomUUID(), m.type, m.title, m.content, tagsJson(m), m.importance ?? 3, m.pinned ? 1 : 0],
    label: 'memories',
  });
  seedWhenEmpty(db, {
    table: 'wiki_articles',
    insert: `
      INSERT INTO wiki_articles (id, slug, title, summary, body_md, tags, generated_by, source_hash, revision)
      VALUES (?, ?, ?, ?, ?, ?, 'system', NULL, 1)
    `,
    rows: WIKI_SEED,
    values: (a) => [randomUUID(), a.slug, a.title, a.summary ?? null, a.body_md, tagsJson(a)],
    label: 'wiki articles',
  });
  seedWhenEmpty(db, {
    table: 'self_memories',
    insert: `
      INSERT INTO self_memories (id, title, content, tags, importance, source, lang, confidence, generated_by)
      VALUES (?, ?, ?, ?, ?, 'system', 'english', 1.0, 'seed')
    `,
    rows: SELF_MEMORY_SEED,
    values: (s) => [randomUUID(), s.title, s.content, tagsJson(s), s.importance ?? 3],
    label: 'self-memories',
  });
  seedWhenEmpty(db, {
    table: 'agent_jobs',
    insert: 'INSERT INTO agent_jobs (id, enabled, definition, updated_at) VALUES (?, ?, ?, ?)',
    rows: AGENT_JOB_SEED,
    values: agentJobValues,
    label: 'background-agent job(s)',
  });
  correctOldSeeds(db);
}
