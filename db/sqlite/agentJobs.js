// db/sqlite/agentJobs.js
// Background-agent job definitions and their run history (SQLite half).
//
// Split out of db/sqlite/store.js by S3.2 (aperio-reset) — the method bodies
// moved verbatim. The Postgres twin is db/postgres/agentJobs.js; the shared
// contract is tests/integration/db/contract/agent-jobs.test.js.
import { normalizeAgentJobDefinition } from '../../lib/agent/job-spec.js';
import { AGENT_RUN_COLUMNS, agentRunValues } from '../storeShared.js';
import { nowIso } from './mappers.js';

export const withAgentJobs = (Base) => class extends Base {
  // ── Background-agent jobs + run history (Phase 4) ─────────────────────────
  // A job's heterogeneous shape lives in the `definition` JSON blob; id/enabled
  // are promoted columns. _rowToJob re-merges them into the flat object the
  // scheduler and API expect.
  _rowToJob(row) {
    if (!row) return null;
    const def = JSON.parse(row.definition);
    return normalizeAgentJobDefinition({
      id: row.id,
      enabled: !!row.enabled,
      ...def,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  async listAgentJobs() {
    const rows = this.db.prepare(`SELECT * FROM agent_jobs ORDER BY id`).all();
    return rows.map(r => this._rowToJob(r));
  }

  async getAgentJob(id) {
    return this._rowToJob(this.db.prepare(`SELECT * FROM agent_jobs WHERE id = ?`).get(id));
  }

  async upsertAgentJob(job) {
    const normalized = normalizeAgentJobDefinition(job);
    const { id, enabled = true, created_at, updated_at, ...definition } = normalized;
    if (!id) throw new Error("agent job requires an id");
    this.db.prepare(`
      INSERT INTO agent_jobs (id, enabled, definition, updated_at)
        VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE
        SET enabled = excluded.enabled, definition = excluded.definition, updated_at = excluded.updated_at
    `).run(id, enabled ? 1 : 0, JSON.stringify(definition), nowIso());
    return this.getAgentJob(id);
  }

  async deleteAgentJob(id) {
    const info = this.db.prepare(`DELETE FROM agent_jobs WHERE id = ?`).run(id);
    return info.changes > 0;
  }

  _saveRun(run) {
    if (run.id != null) {
      const { changes } = this.db.prepare(`UPDATE agent_runs SET ${AGENT_RUN_COLUMNS.map(c => `${c} = ?`).join(', ')} WHERE id = ?`)
        .run(...agentRunValues(run), run.id);
      return changes ? run.id : null;
    }
    return this.db.prepare(`
      INSERT INTO agent_runs (${AGENT_RUN_COLUMNS.join(', ')}) VALUES (${AGENT_RUN_COLUMNS.map(() => '?').join(', ')})
    `).run(...agentRunValues(run)).lastInsertRowid;
  }

  async interruptAgentRuns(why) {
    return this.db.prepare(`UPDATE agent_runs SET verdict = 'interrupted', error = ? WHERE verdict = 'running'`).run(why).changes;
  }

  async recordAgentRun(run) {
    const runId = this._saveRun(run);
    if (runId != null && run.interruptIds?.length) {
      this.db.prepare(`UPDATE agent_interrupts SET run_id = ? WHERE id IN (SELECT value FROM json_each(?))`)
        .run(String(runId), JSON.stringify(run.interruptIds));
    }
    return runId;
  }

  _rowToRun(row) {
    return { ...row, tools: row.tools ? JSON.parse(row.tools) : null };
  }

  async getAgentRun(runId) {
    const row = this.db.prepare(`SELECT * FROM agent_runs WHERE id = ?`).get(runId);
    return row ? this._rowToRun(row) : null;
  }

  async listAgentRuns(jobId, limit = 20) {
    const rows = this.db.prepare(
      `SELECT * FROM agent_runs WHERE job_id = ? ORDER BY started_at DESC, id DESC LIMIT ?`
    ).all(jobId, limit);
    return rows.map(r => this._rowToRun(r));
  }

  // Delete one run by id (manual cleanup from the History view). Returns true
  // when a row was removed.
  async deleteAgentRun(runId) {
    const info = this.db.prepare(`DELETE FROM agent_runs WHERE id = ?`).run(runId);
    return info.changes > 0;
  }

  // Garbage-collect runs older than `retentionDays` (the run-history sibling of
  // pruneOldSessions). started_at is an ISO-8601 string, so a lexicographic
  // compare against an ISO cutoff is correct. Returns the number removed.
  async pruneAgentRuns(retentionDays) {
    const cutoff = new Date(Date.now() - retentionDays * 86400000).toISOString();
    const info = this.db.prepare(`DELETE FROM agent_runs WHERE started_at < ?`).run(cutoff);
    return info.changes;
  }
};
