// db/postgres/agentJobs.js
// Background-agent job definitions and their run history (Postgres half).
//
// Split out of db/postgres/store.js by S3.2 (aperio-reset) — the method bodies
// moved verbatim. The SQLite twin is db/sqlite/agentJobs.js; the shared
// contract is tests/integration/db/contract/agent-jobs.test.js.
import { normalizeAgentJobDefinition } from '../../lib/agent/job-spec.js';
import { AGENT_RUN_COLUMNS, agentRunValues } from '../storeShared.js';
import { toIso } from './mappers.js';

export const withAgentJobs = (Base) => class extends Base {
  // ── Background-agent jobs + run history (Phase 4) ─────────────────────────
  // definition is JSONB; pg parses it back to a JS object on read. _rowToJob
  // re-merges id/enabled into the flat object the scheduler and API expect.
  _rowToJob(row) {
    if (!row) return null;
    return normalizeAgentJobDefinition({
      id: row.id,
      enabled: row.enabled,
      ...row.definition,
      created_at: toIso(row.created_at),
      updated_at: toIso(row.updated_at),
    });
  }

  async listAgentJobs() {
    const { rows } = await this.pool.query(`SELECT * FROM agent_jobs ORDER BY id`);
    return rows.map(r => this._rowToJob(r));
  }

  async getAgentJob(id) {
    const { rows } = await this.pool.query(`SELECT * FROM agent_jobs WHERE id = $1`, [id]);
    return this._rowToJob(rows[0]);
  }

  async upsertAgentJob(job) {
    const normalized = normalizeAgentJobDefinition(job);
    const { id, enabled = true, created_at, updated_at, ...definition } = normalized;
    if (!id) throw new Error("agent job requires an id");
    await this.pool.query(
      `INSERT INTO agent_jobs (id, enabled, definition, updated_at)
         VALUES ($1, $2, $3::jsonb, now())
       ON CONFLICT (id) DO UPDATE
         SET enabled = EXCLUDED.enabled, definition = EXCLUDED.definition, updated_at = now()`,
      [id, !!enabled, JSON.stringify(definition)]
    );
    return this.getAgentJob(id);
  }

  async deleteAgentJob(id) {
    const { rows } = await this.pool.query(`DELETE FROM agent_jobs WHERE id = $1 RETURNING id`, [id]);
    return rows.length > 0;
  }

  async _saveRun(run) {
    const values = agentRunValues(run);
    if (run.id != null) {
      const fields = AGENT_RUN_COLUMNS.map((column, i) => `${column} = $${i + 1}`).join(', ');
      const { rowCount } = await this.pool.query(`UPDATE agent_runs SET ${fields} WHERE id = $${values.length + 1}`, [...values, run.id]);
      return rowCount ? run.id : null;
    }
    const { rows } = await this.pool.query(
      `INSERT INTO agent_runs (${AGENT_RUN_COLUMNS.join(', ')})
       VALUES (${values.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      values
    );
    return rows[0].id;
  }

  async interruptAgentRuns(why) {
    const { rowCount } = await this.pool.query(
      `UPDATE agent_runs SET verdict = 'interrupted', error = $1 WHERE verdict = 'running'`, [why]
    );
    return rowCount;
  }

  async recordAgentRun(run) {
    const runId = await this._saveRun(run);
    if (runId != null && run.interruptIds?.length) {
      await this.pool.query(`UPDATE agent_interrupts SET run_id = $1 WHERE id = ANY($2::text[])`, [String(runId), run.interruptIds]);
    }
    return runId;
  }

  _rowToRun(row) {
    return { ...row, started_at: toIso(row.started_at), finished_at: toIso(row.finished_at) };
  }

  async getAgentRun(runId) {
    const { rows } = await this.pool.query(`SELECT * FROM agent_runs WHERE id = $1`, [runId]);
    return rows[0] ? this._rowToRun(rows[0]) : null;
  }

  async listAgentRuns(jobId, limit = 20) {
    const { rows } = await this.pool.query(
      `SELECT * FROM agent_runs WHERE job_id = $1 ORDER BY started_at DESC, id DESC LIMIT $2`,
      [jobId, limit]
    );
    return rows.map(r => this._rowToRun(r));
  }

  // Delete one run by id (manual cleanup from the History view). Returns true
  // when a row was removed.
  async deleteAgentRun(runId) {
    const { rowCount } = await this.pool.query(`DELETE FROM agent_runs WHERE id = $1`, [runId]);
    return rowCount > 0;
  }

  // Garbage-collect runs older than `retentionDays` (the run-history sibling of
  // pruneOldSessions). started_at is an ISO-8601 string. Returns the count removed.
  async pruneAgentRuns(retentionDays) {
    const cutoff = new Date(Date.now() - retentionDays * 86400000).toISOString();
    const { rowCount } = await this.pool.query(`DELETE FROM agent_runs WHERE started_at < $1`, [cutoff]);
    return rowCount;
  }
};
