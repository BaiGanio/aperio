import { randomUUID } from 'node:crypto';
import { agentInterruptPayloads, assertJsonPersistable, rowToAgentInterrupt } from '../storeShared.js';
import { toIso } from './mappers.js';

const PG_INTERRUPT_COLUMNS = { json: v => v ?? null, time: toIso };

export const withAgentInterrupts = (Base) => class extends Base {
  _rowToAgentInterrupt(row) {
    return rowToAgentInterrupt(row, PG_INTERRUPT_COLUMNS);
  }

  async createAgentInterrupt(input) {
    const id = input.id ?? randomUUID();
    const { canonicalArguments, protectedPayloadRef, allowedDecisions } = agentInterruptPayloads(input);
    const { rows } = await this.pool.query(
      `INSERT INTO agent_interrupts
         (id, session_id, run_id, tool_name, canonical_arguments, protected_payload_ref,
          digest, allowed_decisions, status, created_at, updated_at, expires_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8::jsonb, $9, $10, $11, $12)
       RETURNING *`,
      [
        id,
        input.sessionId ?? null,
        input.runId ?? null,
        input.toolName,
        canonicalArguments,
        protectedPayloadRef,
        input.digest,
        allowedDecisions,
        input.status ?? "pending",
        input.createdAt ?? new Date().toISOString(),
        input.updatedAt ?? input.createdAt ?? new Date().toISOString(),
        input.expiresAt ?? null,
      ]
    );
    return this._rowToAgentInterrupt(rows[0]);
  }

  async getAgentInterrupt(id) {
    const { rows } = await this.pool.query(`SELECT * FROM agent_interrupts WHERE id = $1`, [id]);
    return this._rowToAgentInterrupt(rows[0]);
  }

  async listAgentInterrupts({ sessionId, runId, status = "pending", includeExpired = false, limit = 50 } = {}) {
    const where = [];
    const values = [];
    const push = value => {
      values.push(value);
      return `$${values.length}`;
    };
    if (sessionId) where.push(`session_id = ${push(sessionId)}`);
    if (runId) where.push(`run_id = ${push(runId)}`);
    if (status) where.push(`status = ${push(status)}`);
    if (!includeExpired) where.push(`(expires_at IS NULL OR expires_at > ${push(new Date().toISOString())})`);
    values.push(Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200));
    const sql = `
      SELECT * FROM agent_interrupts
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY created_at DESC, id DESC
       LIMIT $${values.length}
    `;
    const { rows } = await this.pool.query(sql, values);
    return rows.map(r => this._rowToAgentInterrupt(r));
  }

  async updateAgentInterruptStatus(id, status) {
    const { rows } = await this.pool.query(
      `UPDATE agent_interrupts
          SET status = $2, updated_at = now()
        WHERE id = $1
        RETURNING *`,
      [id, status]
    );
    return this._rowToAgentInterrupt(rows[0]);
  }

  async expireAgentInterrupts(now = new Date().toISOString()) {
    const { rowCount } = await this.pool.query(
      `UPDATE agent_interrupts
          SET status = 'expired', updated_at = $1
        WHERE status IN ('pending', 'approved', 'edited')
          AND expires_at IS NOT NULL
          AND expires_at <= $1`,
      [now]
    );
    return rowCount;
  }

  async failLostAgentInterrupts(claimedBefore) {
    const { rows } = await this.pool.query(
      `UPDATE agent_interrupts
          SET status = 'failed', updated_at = now()
        WHERE status = 'claimed'
          AND claimed_at < $1
        RETURNING id, tool_name`,
      [claimedBefore]
    );
    return rows;
  }

  async pruneAgentInterrupts(finishedBefore) {
    const { rowCount } = await this.pool.query(
      `DELETE FROM agent_interrupts
        WHERE status IN ('rejected', 'responded', 'expired', 'executed', 'failed')
          AND updated_at < $1`,
      [finishedBefore]
    );
    return rowCount;
  }

  async decideAgentInterrupt(id, { decision, status, decisionPayload = null, now = new Date().toISOString() }) {
    const payload = assertJsonPersistable(decisionPayload, "decisionPayload");
    const { rows } = await this.pool.query(
      `UPDATE agent_interrupts
          SET decision = $2, decision_payload = $3::jsonb, status = $4, decided_at = $5, updated_at = $5
        WHERE id = $1
          AND status = 'pending'
          AND (expires_at IS NULL OR expires_at > $5)
        RETURNING *`,
      [id, decision, payload, status, now]
    );
    return this._rowToAgentInterrupt(rows[0]);
  }

  async claimAgentInterrupt(id, { claimId, now = new Date().toISOString() }) {
    const { rows } = await this.pool.query(
      `UPDATE agent_interrupts
          SET status = 'claimed', claim_id = $2, claimed_at = $3, updated_at = $3
        WHERE id = $1
          AND status IN ('approved', 'edited')
          AND (expires_at IS NULL OR expires_at > $3)
        RETURNING *`,
      [id, claimId, now]
    );
    return this._rowToAgentInterrupt(rows[0]);
  }

  async completeAgentInterrupt(id, { status = "executed", claimId = null, now = new Date().toISOString() } = {}) {
    const { rows } = await this.pool.query(
      `UPDATE agent_interrupts
          SET status = $2, completed_at = $3, updated_at = $3
        WHERE id = $1
          AND status = 'claimed'
          AND ($4::text IS NULL OR claim_id::text = $4::text)
        RETURNING *`,
      [id, status, now, claimId]
    );
    return this._rowToAgentInterrupt(rows[0]);
  }
};
