function nowIso() { return new Date().toISOString(); }

export function makeMemoryInterruptStore() {
  const rows = new Map();
  const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
  const get = id => clone(rows.get(id) ?? null);
  const sweep = (now) => {
    let expired = 0;
    for (const [id, row] of rows) {
      const pastDeadline = row.expires_at && row.expires_at <= now;
      if (pastDeadline && row.status === "pending") expired++;
      if ((pastDeadline && row.status !== "claimed") || row.status === "expired") rows.delete(id);
    }
    return expired;
  };
  return {
    get size() { return rows.size; },
    async createAgentInterrupt(input) {
      const row = {
        id: input.id,
        session_id: input.sessionId ?? null,
        run_id: input.runId ?? null,
        tool_name: input.toolName,
        canonical_arguments: clone(input.canonicalArguments ?? null),
        protected_payload_ref: clone(input.protectedPayloadRef ?? null),
        digest: input.digest,
        allowed_decisions: clone(input.allowedDecisions),
        decision: null,
        decision_payload: null,
        claim_id: null,
        status: "pending",
        created_at: nowIso(),
        updated_at: nowIso(),
        decided_at: null,
        claimed_at: null,
        completed_at: null,
        expires_at: input.expiresAt ?? null,
      };
      sweep(row.created_at);
      rows.set(row.id, row);
      return get(row.id);
    },
    async getAgentInterrupt(id) { return get(id); },
    async listAgentInterrupts({ sessionId, status = "pending" } = {}) {
      return [...rows.values()]
        .filter(row => !sessionId || row.session_id === sessionId)
        .filter(row => !status || row.status === status)
        .map(row => clone(row));
    },
    async updateAgentInterruptStatus(id, status) {
      const row = rows.get(id);
      if (!row) return null;
      row.status = status;
      row.updated_at = nowIso();
      return get(id);
    },
    async expireAgentInterrupts(now = nowIso()) {
      return sweep(now);
    },
    async decideAgentInterrupt(id, { decision, status, decisionPayload = null, now = nowIso() }) {
      const row = rows.get(id);
      if (!row || row.status !== "pending" || (row.expires_at && row.expires_at <= now)) return null;
      row.decision = decision;
      row.decision_payload = clone(decisionPayload);
      row.status = status;
      row.decided_at = now;
      row.updated_at = now;
      return get(id);
    },
    async claimAgentInterrupt(id, { claimId, now = nowIso() }) {
      const row = rows.get(id);
      if (!row || !["approved", "edited"].includes(row.status) || (row.expires_at && row.expires_at <= now)) return null;
      row.status = "claimed";
      row.claim_id = claimId;
      row.claimed_at = now;
      row.updated_at = now;
      return get(id);
    },
    async completeAgentInterrupt(id, { status = "executed", claimId = null, now = nowIso() } = {}) {
      const row = rows.get(id);
      if (!row || row.status !== "claimed" || (claimId && row.claim_id !== claimId)) return null;
      row.status = status;
      row.completed_at = now;
      row.updated_at = now;
      return get(id);
    },
  };
}

const fallbackInterruptStore = makeMemoryInterruptStore();

export function interruptStoreFor(ctx) {
  const store = ctx?.store;
  return store?.createAgentInterrupt && store?.decideAgentInterrupt && store?.claimAgentInterrupt
    ? store
    : fallbackInterruptStore;
}
