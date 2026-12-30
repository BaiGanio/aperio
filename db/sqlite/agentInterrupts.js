import { randomUUID } from 'node:crypto';
import { agentInterruptPayloads, assertJsonPersistable, rowToAgentInterrupt } from '../storeShared.js';
import { nowIso, parseJsonColumn } from './mappers.js';

const SQLITE_INTERRUPT_COLUMNS = { json: parseJsonColumn, time: v => v };

export const withAgentInterrupts = (Base) => class extends Base {
  _rowToAgentInterrupt(row) {
    return rowToAgentInterrupt(row, SQLITE_INTERRUPT_COLUMNS);
  }

  async createAgentInterrupt(input) {
    const id = input.id ?? randomUUID();
    const { canonicalArguments, protectedPayloadRef, allowedDecisions } = agentInterruptPayloads(input);
    this.db.prepare(`
      INSERT INTO agent_interrupts
        (id, session_id, run_id, tool_name, canonical_arguments, protected_payload_ref,
         digest, allowed_decisions, status, created_at, updated_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      input.sessionId ?? null,
      input.runId ?? null,
      input.toolName,
      canonicalArguments,
      protectedPayloadRef,
      input.digest,
      allowedDecisions,
      input.status ?? "pending",
      input.createdAt ?? nowIso(),
      input.updatedAt ?? input.createdAt ?? nowIso(),
      input.expiresAt ?? null,
    );
    return this.getAgentInterrupt(id);
  }

  async getAgentInterrupt(id) {
    return this._rowToAgentInterrupt(this.db.prepare(`SELECT * FROM agent_interrupts WHERE id = ?`).get(id));
  }

  async listAgentInterrupts({ sessionId, runId, status = "pending", includeExpired = false, limit = 50 } = {}) {
    const where = [];
    const params = {};
    if (sessionId) { where.push(`session_id = @sessionId`); params.sessionId = sessionId; }
    if (runId) { where.push(`run_id = @runId`); params.runId = runId; }
    if (status) { where.push(`status = @status`); params.status = status; }
    if (!includeExpired) {
      where.push(`(expires_at IS NULL OR expires_at > @now)`);
      params.now = nowIso();
    }
    params.limit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
    const sql = `
      SELECT * FROM agent_interrupts
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY created_at DESC, id DESC
       LIMIT @limit
    `;
    return this.db.prepare(sql).all(params).map(r => this._rowToAgentInterrupt(r));
  }

  async updateAgentInterruptStatus(id, status) {
    const info = this.db.prepare(`
      UPDATE agent_interrupts
         SET status = ?, updated_at = ?
       WHERE id = ?
    `).run(status, nowIso(), id);
    return info.changes > 0 ? this.getAgentInterrupt(id) : null;
  }

  async expireAgentInterrupts(now = nowIso()) {
    const info = this.db.prepare(`
      UPDATE agent_interrupts
         SET status = 'expired', updated_at = ?
       WHERE status IN ('pending', 'approved', 'edited')
         AND expires_at IS NOT NULL
         AND expires_at <= ?
    `).run(now, now);
    return info.changes;
  }

  async failLostAgentInterrupts(claimedBefore) {
    return this.db.prepare(`
      UPDATE agent_interrupts
         SET status = 'failed', updated_at = ?
       WHERE status = 'claimed'
         AND claimed_at < ?
       RETURNING id, tool_name
    `).all(nowIso(), claimedBefore);
  }

  async pruneAgentInterrupts(finishedBefore) {
    const info = this.db.prepare(`
      DELETE FROM agent_interrupts
       WHERE status IN ('rejected', 'responded', 'expired', 'executed', 'failed')
         AND updated_at < ?
    `).run(finishedBefore);
    return info.changes;
  }

  async decideAgentInterrupt(id, { decision, status, decisionPayload = null, now = nowIso() }) {
    const payload = assertJsonPersistable(decisionPayload, "decisionPayload");
    const info = this.db.prepare(`
      UPDATE agent_interrupts
         SET decision = ?, decision_payload = ?, status = ?, decided_at = ?, updated_at = ?
       WHERE id = ?
         AND status = 'pending'
         AND (expires_at IS NULL OR expires_at > ?)
    `).run(decision, payload, status, now, now, id, now);
    return info.changes > 0 ? this.getAgentInterrupt(id) : null;
  }

  async claimAgentInterrupt(id, { claimId, now = nowIso() }) {
    const info = this.db.prepare(`
      UPDATE agent_interrupts
         SET status = 'claimed', claim_id = ?, claimed_at = ?, updated_at = ?
       WHERE id = ?
         AND status IN ('approved', 'edited')
         AND (expires_at IS NULL OR expires_at > ?)
    `).run(claimId, now, now, id, now);
    return info.changes > 0 ? this.getAgentInterrupt(id) : null;
  }

  async completeAgentInterrupt(id, { status = "executed", claimId = null, now = nowIso() } = {}) {
    const info = this.db.prepare(`
      UPDATE agent_interrupts
         SET status = ?, completed_at = ?, updated_at = ?
       WHERE id = ?
         AND status = 'claimed'
         AND (? IS NULL OR claim_id = ?)
    `).run(status, now, now, id, claimId, claimId);
    return info.changes > 0 ? this.getAgentInterrupt(id) : null;
  }
};
