// db/sqlite/portability.js
// Export / import of the whole store as one JSON document (SQLite half).
//
// Split out of db/sqlite/store.js by S3.2 (aperio-reset) — the method bodies
// moved verbatim. The Postgres twin is db/postgres/portability.js and the two
// are expected to stay surface-identical; see db/mixins.js for the pattern and
// tests/integration/db/contract/import-export.test.js for the shared contract.
import { randomUUID } from 'node:crypto';
import { normalizeAgentJobDefinition } from '../../lib/agent/job-spec.js';
import { nowIso } from './mappers.js';
import { emptyImportResult } from '../storeShared.js';
import { savedTier } from '../../lib/privacy/tiers.js';
import { localeToPgConfig } from '../postgres/mappers.js';
import { memoryImportProblem, wikiImportProblem, rejectRow, importDates, assertImportCounts } from '../importRules.js';

export const withPortability = (Base) => class extends Base {
  // ── Data portability (export / import) ─────────────────────────────────────

  async exportAll() {
    const memories = this.db.prepare(`
      SELECT id, type, title, content, tags, importance,
             tier, expires_at, source, pinned, lang, confidence, created_at, updated_at
        FROM memories
       WHERE valid_until IS NULL
       ORDER BY pinned DESC, importance DESC
    `).all().map(m => ({
      id:         m.id,
      type:       m.type,
      title:      m.title,
      content:    m.content,
      tags:       JSON.parse(m.tags || '[]'),
      importance: Number(m.importance),
      tier:       Number(m.tier),
      expires_at: m.expires_at || null,
      source:     m.source,
      pinned:     !!m.pinned,
      lang:       m.lang ?? 'english',
      confidence: m.confidence !== null ? Number(m.confidence) : 1.0,
      created_at: m.created_at,
      updated_at: m.updated_at,
    }));

    const articles = this.db.prepare(`
      SELECT a.id, a.slug, a.title, a.summary, a.body_md, a.tags,
             a.generated_by, a.revision, a.status
        FROM wiki_articles a
       WHERE a.status != 'archived'
       ORDER BY a.generated_at DESC
    `).all();

    const getSources = this.db.prepare(
      `SELECT memory_id FROM wiki_article_sources WHERE article_id = ?`
    );

    const wiki_articles = articles.map(a => ({
      slug:              a.slug,
      title:             a.title,
      summary:           a.summary,
      body_md:           a.body_md,
      tags:              JSON.parse(a.tags || '[]'),
      generated_by:      a.generated_by,
      revision:          a.revision,
      status:            a.status,
      source_memory_ids: getSources.all(a.id).map(r => r.memory_id),
    }));

    // ── Agent jobs + recent runs ─────────────────────────────────
    const agentRows = this.db.prepare(`
      SELECT * FROM agent_jobs ORDER BY updated_at DESC
    `).all();
    const agent_jobs = agentRows.map(r => this._rowToJob(r));

    const getRuns = this.db.prepare(`
      SELECT job_id, started_at, finished_at, duration_ms, verdict, mode, trigger, model, error, tools, answer
        FROM agent_runs
       WHERE job_id = ?
       ORDER BY started_at DESC
       LIMIT 10
    `);
    const agent_runs = [];
    for (const job of agentRows) {
      agent_runs.push(...getRuns.all(job.id));
    }

    const self_memories = this.db.prepare(`
      SELECT id, title, content, tags, importance, source, lang, confidence
        FROM self_memories
       ORDER BY importance DESC, created_at DESC
    `).all().map(sm => ({
      id:         sm.id,
      title:      sm.title,
      content:    sm.content,
      tags:       JSON.parse(sm.tags || '[]'),
      importance: Number(sm.importance),
      source:     sm.source,
      lang:       sm.lang ?? 'english',
      confidence: sm.confidence !== null ? Number(sm.confidence) : 1.0,
    }));

    return { memories, wiki_articles, agent_jobs, agent_runs, self_memories };
  }

  async importAll({ memories = [], wiki_articles = [], agent_jobs = [], agent_runs = [], self_memories = [] }) {
    const result = emptyImportResult();

    const tx = this.db.transaction(() => {
      const now = nowIso();
      const memoryExists = this.db.prepare(`SELECT 1 FROM memories WHERE id = ?`);
      const insertMem = this.db.prepare(`
        INSERT INTO memories
          (id, type, title, content, tags, importance, tier, expires_at, source, pinned, lang, confidence, valid_from, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const m of memories) {
        if (rejectRow(result, 'memories', m?.id, memoryImportProblem(m))) continue;
        if (memoryExists.get(m.id)) { result.skipped.memories++; continue; }
        const dates = importDates(m, now);
        insertMem.run(
          m.id, m.type, m.title, m.content, JSON.stringify(m.tags ?? []),
          m.importance ?? 3, savedTier(m.tier, m.tags), m.expires_at ? new Date(m.expires_at).toISOString() : null, m.source ?? 'import',
          m.pinned ? 1 : 0, localeToPgConfig(m.lang), m.confidence ?? 1.0,
          dates.valid_from, dates.created_at, dates.updated_at,
        );
        result.imported.memories++;
        result.importedIds.push(m.id);
      }
      assertImportCounts('memories', memories, result);

      const wikiExists = this.db.prepare(`SELECT 1 FROM wiki_articles WHERE slug = ?`);
      const insertWiki = this.db.prepare(`
        INSERT INTO wiki_articles
          (id, slug, title, summary, body_md, tags, generated_by, revision, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertSource = this.db.prepare(
        `INSERT OR IGNORE INTO wiki_article_sources (article_id, memory_id) VALUES (?, ?)`
      );

      for (const a of wiki_articles) {
        if (rejectRow(result, 'wiki', a?.slug, wikiImportProblem(a))) continue;
        if (wikiExists.get(a.slug)) { result.skipped.wiki++; continue; }
        const wikiId = randomUUID();
        insertWiki.run(
          wikiId, a.slug, a.title, a.summary ?? null, a.body_md,
          JSON.stringify(a.tags ?? []), a.generated_by ?? 'import', a.revision ?? 1, a.status ?? 'fresh'
        );
        result.imported.wiki++;
        for (const memId of (a.source_memory_ids ?? [])) {
          if (!memoryExists.get(memId)) {
            result.rejected.push({ kind: 'wiki_sources', id: a.slug, field: 'source_memory_ids', why: `memory ${memId} not found` });
            continue;
          }
          insertSource.run(wikiId, memId);
        }
      }
      assertImportCounts('wiki', wiki_articles, result);

      if (agent_jobs.length) {
        const upsertJob = this.db.prepare(`
          INSERT OR IGNORE INTO agent_jobs (id, enabled, definition, updated_at)
          VALUES (?, ?, ?, ?)
        `);
        for (const j of agent_jobs) {
          const def = normalizeAgentJobDefinition(j);
          delete def.id; delete def.enabled; delete def.created_at; delete def.updated_at;
          const info = upsertJob.run(j.id, j.enabled ? 1 : 0, JSON.stringify(def), j.updated_at ?? nowIso());
          info.changes > 0 ? result.imported.jobs++ : result.skipped.jobs++;
        }
      }

      if (agent_runs.length) {
        const upsertRun = this.db.prepare(`
          INSERT OR IGNORE INTO agent_runs
            (job_id, started_at, finished_at, duration_ms, verdict, mode, trigger, model,
             error, tools, answer, artifact_count, artifact_bytes)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const r of agent_runs) {
          const info = upsertRun.run(
            r.job_id, r.started_at, r.finished_at ?? null, r.duration_ms ?? null,
            r.verdict ?? null, r.mode ?? null, r.trigger ?? null, r.model ?? null,
            r.error ?? null, r.tools ?? null, r.answer ?? null,
            r.artifact_count ?? 0, r.artifact_bytes ?? 0
          );
          info.changes > 0 ? result.imported.runs++ : result.skipped.runs++;
        }
      }

      if (self_memories.length) {
        const insertSelfMem = this.db.prepare(`
          INSERT OR IGNORE INTO self_memories
            (id, title, content, tags, importance, source, lang, confidence, generated_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const sm of self_memories) {
          const info = insertSelfMem.run(
            sm.id, sm.title, sm.content, JSON.stringify(sm.tags ?? []),
            sm.importance ?? 3, sm.source ?? 'import', sm.lang ?? 'english', sm.confidence ?? 1.0,
            sm.generated_by ?? null
          );
          info.changes > 0 ? result.imported.self_memories++ : result.skipped.self_memories++;
        }
      }
    });

    tx();
    return result;
  }
};
