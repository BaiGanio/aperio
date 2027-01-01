export function assertJsonPersistable(value, field) {
  if (value === undefined) return null;
  const seen = new WeakSet();
  const visit = v => {
    if (typeof v === 'function' || typeof v === 'symbol' || v === undefined) {
      throw new Error(`${field} must be JSON-serializable`);
    }
    if (!v || typeof v !== 'object') return;
    if (seen.has(v)) throw new Error(`${field} must be JSON-serializable`);
    seen.add(v);
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    for (const item of Object.values(v)) visit(item);
  };
  visit(value);
  return JSON.stringify(value);
}

export function mergeMemoryUpdate(input, existing) {
  return {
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
    pinned:     existing.pinned,
  };
}

export const sameText = (a, b) => a.title === b.title && a.content === b.content;

export function mergeSelfUpdate(input, existing) {
  return {
    title:      input.title      ?? existing.title,
    content:    input.content    ?? existing.content,
    tags:       input.tags       ?? existing.tags,
    importance: input.importance ?? existing.importance,
    confidence: input.confidence ?? existing.confidence,
  };
}

export function emptyImportResult() {
  return {
    imported: { memories: 0, wiki: 0, jobs: 0, runs: 0, self_memories: 0 },
    skipped:  { memories: 0, wiki: 0, jobs: 0, runs: 0, self_memories: 0 },
    rejected: [],
    importedIds: [],
  };
}

function joinTexts(a, b) {
  if (a.includes(b)) return a;
  if (b.includes(a)) return b;
  return `${a} | ${b}`;
}

export function mergeDuplicateText(a, b) {
  if (!a || !b || a.id === b.id) return null;
  if (a.type !== b.type || Number(a.tier) !== Number(b.tier)) return null;
  const content = joinTexts(a.content, b.content);
  return { id: a.id, title: a.title, content, tier: Number(a.tier), changed: content !== a.content };
}

export async function deleteInTagBatches(tags, batchSize, deleteBatch) {
  if (!tags?.length) return 0;
  let deleted = 0;
  for (let i = 0; i < tags.length; i += batchSize) {
    deleted += await deleteBatch(tags.slice(i, i + batchSize));
  }
  return deleted;
}

const VEC_META_PATCH_COLUMNS = ["signature", "dims", "status", "vectors_cleared", "reindex_owner", "reindex_expires_at"];

export function vecMetaPatchColumns(patch) {
  return VEC_META_PATCH_COLUMNS.filter(k => Object.hasOwn(patch, k));
}

export function agentInterruptPayloads(input) {
  if (!input.sessionId && !input.runId) throw new Error("agent interrupt requires a sessionId or runId");
  if (!input.toolName) throw new Error("agent interrupt requires a toolName");
  if (!input.digest) throw new Error("agent interrupt requires a digest");
  if (!Array.isArray(input.allowedDecisions) || input.allowedDecisions.length === 0) {
    throw new Error("agent interrupt requires allowedDecisions");
  }
  const canonicalArguments = assertJsonPersistable(input.canonicalArguments, "canonicalArguments");
  const protectedPayloadRef = assertJsonPersistable(input.protectedPayloadRef, "protectedPayloadRef");
  if (canonicalArguments == null && protectedPayloadRef == null) {
    throw new Error("agent interrupt requires canonicalArguments or protectedPayloadRef");
  }
  const allowedDecisions = assertJsonPersistable(input.allowedDecisions, "allowedDecisions");
  return { canonicalArguments, protectedPayloadRef, allowedDecisions };
}

export function rowToAgentInterrupt(row, { json, time }) {
  if (!row) return null;
  return {
    id: row.id,
    session_id: row.session_id ?? null,
    run_id: row.run_id ?? null,
    tool_name: row.tool_name,
    canonical_arguments: json(row.canonical_arguments),
    protected_payload_ref: json(row.protected_payload_ref),
    digest: row.digest,
    allowed_decisions: json(row.allowed_decisions),
    decision: row.decision ?? null,
    decision_payload: json(row.decision_payload),
    claim_id: row.claim_id ?? null,
    status: row.status,
    created_at: time(row.created_at),
    updated_at: time(row.updated_at),
    decided_at: time(row.decided_at) ?? null,
    claimed_at: time(row.claimed_at) ?? null,
    completed_at: time(row.completed_at) ?? null,
    expires_at: time(row.expires_at) ?? null,
  };
}

export const agentRunValues = (run) => [
  run.jobId, run.startedAt, run.finishedAt ?? null, run.durationMs ?? null,
  run.verdict, run.mode ?? null, run.trigger ?? null, run.model ?? null, run.error ?? null,
  run.tools != null ? JSON.stringify(run.tools) : null, run.answer ?? null,
  run.artifactOwner ?? null, run.artifactCount ?? 0, run.artifactBytes ?? 0,
];

export const AGENT_RUN_COLUMNS = [
  "job_id", "started_at", "finished_at", "duration_ms", "verdict", "mode", "trigger", "model", "error",
  "tools", "answer", "artifact_owner", "artifact_count", "artifact_bytes",
];

export const storeBackend = (store) => (store?.pool ? "postgres" : "sqlite");

export const wikiChanged = (slug) => new Error(`the article "${slug}" changed in the meantime, so nothing was saved`);

export function wikiTierClause(articleAlias, maxTier = 3) {
  if (!Number.isInteger(maxTier)) throw new TypeError('maxTier must be a whole number');
  if (maxTier >= 3) return '1 = 1';
  return `NOT EXISTS (
    SELECT 1 FROM wiki_article_sources src JOIN memories mem ON mem.id = src.memory_id
     WHERE src.article_id = ${articleAlias}.id AND mem.tier > ${maxTier})`;
}
