import { runtimeRoot } from "../../helpers/runtimeRoot.js";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync, unlinkSync, readdirSync, statSync, chmodSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hasPlaceholder, PLACEHOLDER_REFUSED, redact } from "../../privacy/redact.js";
import { mayShow, savedTier } from "../../privacy/tiers.js";
import logger from "../../helpers/logger.js";
import { localeToPgConfig } from "../../../db/postgres.js";
import { isVectorSearchable, embedForStore } from "../../helpers/vecMeta.js";
import { embeddableTierLimit } from "../../helpers/embeddings.js";
import { hasSecret } from "../../helpers/redactSecrets.js";
import { configNumber } from "../../config.js";
import { modelTag } from "../../providers/index.js";
import { UUID } from "../../../db/importRules.js";
import { formatRecallRow } from "../../memory/recallFormat.js";
import { definedFields } from "../../helpers/objects.js";

// mcp/handlers/memoryHandlers.js
// Pure async handler functions for all memory-related MCP tools.
//
// Each function accepts a "ctx" object as its first argument — containing
// the dependencies it needs (store, generateEmbedding, vectorEnabled) —
// followed by the tool's own input arguments.
//
// This makes every handler independently importable and testable without
// booting the MCP server or touching a real database.

// ── Privacy Shield redact-mode side channel (issue #531 review round 2) ────
//
// recallHandler's redaction map must NEVER travel in the public CallToolResult:
// a standalone cloud-backed MCP client (Claude Desktop, Cursor, or anything
// else talking to this server directly — see createContext()'s
// providerIsLocal comment) receives that result verbatim, including
// structuredContent, which would hand it every original email/phone/card/IBAN
// the visible text deliberately redacted. Instead recallHandler stores the map
// server-side, keyed by a random single-use correlation id, and returns only
// that opaque id in the public result. Only our own agent process knows to
// exchange it — via the "aperio/takeRedactionMap" custom protocol method
// registered in mcp/index.js, outside the Tools capability entirely and so
// invisible to tools/list() (same reasoning as clearDocSessionCache) — and
// takeRedactionMap() below deletes the entry the moment it is read, so a
// leaked/replayed id is worthless a second time.
//
// Abandoned entries (a standalone client that ignores the id, or the agent
// process crashing/erroring before it ever redeems one) must not just sit on
// real PII forever — this is the sensitive-data-lifecycle case AGENTS.md
// calls out directly. Every entry is swept the moment it's older than its
// TTL: proactively by the writer's own timer (review round 3, P2) AND
// opportunistically by every reader/writer touching the directory
// afterwards (sweepExpiredRedactionMaps() below) — so a file survives even a
// hard process kill only until the next unrelated recall call anywhere, not
// forever.
//
// 20 minutes, not a short number: this must outlive the whole provider turn,
// not just the recall call — reasoning/tool work after recall returns can run
// long, and the on-demand redemption path (redaction-relay.js) only reads the
// map once the model's final answer streams. Matches CODEX_TURN_TIMEOUT_MS
// (lib/config.js), the documented ceiling on how long one turn may run —
// there is no reason for this entry to expire before that turn could.
const REDACTION_MAP_TTL_MS = 20 * 60_000;

// Codex runs recall inside its OWN mcp/index.js child process — spawned
// directly by the `codex` CLI (lib/agent/providers/codex.js's
// buildCodexArgs) — a different OS process from the one lib/agent/
// mcp-connect.js spawns for every other provider's tool calls and for
// takeRedactionMap() itself. An in-memory Map is invisible across that
// boundary: a map written by Codex's process could never be read by
// takeRedactionMap() running in the app's own process (review round 4, P1).
//
// Both spawn sites now forward APERIO_RUNTIME_ROOT (lib/agent/mcp-connect.js,
// lib/agent/providers/codex.js) — the same configured mutable-runtime-state
// directory lib/server.js resolves as RUNTIME_ROOT, which need not be the
// code checkout (a separate writable runtimeRoot, or a read-only source
// install). Writing under the checkout unconditionally could fail with
// EACCES there, or leave PII outside the configured runtime-state boundary
// (review round 6, P2). Falling back to a path derived from THIS FILE's own
// location — never cwd — preserves the old behavior for anything that
// doesn't set the env var: a standalone `npm run mcp` deployment with no
// spawner to set it, or a test that imports this module directly.
const REDACTION_MAP_DIR = join(
  runtimeRoot(resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..")),
  "var", "redaction-maps",
);

function redactionMapPath(correlationId) {
  return join(REDACTION_MAP_DIR, `${correlationId}.json`);
}

/** Best-effort: deletes any entry older than the TTL, regardless of which
 *  process (or which now-dead process) wrote it. Safe to call from either
 *  process at any time — a raced unlink against another sweeper or a
 *  redeeming reader just throws ENOENT, which is exactly "already gone".
 *
 *  Exported so a long-lived process can run this on a timer (review round 5,
 *  P1): the writer's own setTimeout below is not enough on its own — Codex
 *  runs recall inside its own short-lived, unref'd MCP child (see the
 *  REDACTION_MAP_DIR comment above), which can exit well before its 20-minute
 *  callback ever fires, orphaning that timer along with it. This directory is
 *  shared by file path, not by process, so any long-lived owner sweeping it
 *  periodically — lib/workers/redaction-map-prune.js, wired into the main
 *  server's background workers — cleans up entries no writer process
 *  survived long enough to expire itself. */
export function sweepExpiredRedactionMaps() {
  let names;
  try { names = readdirSync(REDACTION_MAP_DIR); } catch { return 0; }
  const cutoff = Date.now() - REDACTION_MAP_TTL_MS;
  let removed = 0;
  for (const name of names) {
    const path = join(REDACTION_MAP_DIR, name);
    try {
      if (statSync(path).mtimeMs < cutoff) { unlinkSync(path); removed++; }
    } catch { /* raced — already gone */ }
  }
  return removed;
}

function writeRedactionMap(correlationId, redactionMap) {
  sweepExpiredRedactionMaps();
  // Owner-only: these files hold restored PII (email/phone/card/IBAN). On a
  // typical 022 umask, mkdir/writeFile default modes (0755/0644) let any
  // other local user list and read them (review round 5, P2). Neither mode
  // below has group/other bits set, so no umask can add them back.
  mkdirSync(REDACTION_MAP_DIR, { recursive: true, mode: 0o700 });
  try { chmodSync(REDACTION_MAP_DIR, 0o700); } catch { /* best-effort for a pre-existing dir */ }
  writeFileSync(redactionMapPath(correlationId), JSON.stringify(Object.fromEntries(redactionMap)), { encoding: "utf-8", mode: 0o600 });
  const timer = setTimeout(() => {
    try { unlinkSync(redactionMapPath(correlationId)); } catch { /* already redeemed */ }
  }, REDACTION_MAP_TTL_MS);
  timer.unref?.();
}

export function takeRedactionMap(correlationId) {
  if (typeof correlationId !== "string" || !UUID.test(correlationId)) return null;
  const path = redactionMapPath(correlationId);
  try {
    const raw = readFileSync(path, "utf-8");
    unlinkSync(path);
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const FIND_ID = "Call recall to find the id (recall with no query lists your memories).";
const SECRET_REFUSED = "❌ Refused: this looks like a secret (a key, token or password). Secrets are never stored. If it is a commit id or checksum, save a short form (the first 8 characters).";
const UPDATE_FIELDS = ["title", "content", "tags", "importance", "tier"];

const textResult = (text, extra = {}) => ({ content: [{ type: "text", text }], ...extra });
const refusedText = (...texts) => {
  if (texts.some(hasSecret)) return textResult(SECRET_REFUSED);
  return hasPlaceholder(...texts) ? textResult(PLACEHOLDER_REFUSED) : null;
};
const badId = (id) => (typeof id === "string" && UUID.test(id) ? null : textResult(`❌ id: must be a memory UUID. ${FIND_ID}`));
const notFound = (id) => textResult(`❌ No memory found: ${id}. ${FIND_ID}`);

async function findDuplicate(store, embedding) {
  const [nearest] = await store.recall({ queryEmbedding: embedding, mode: "semantic", limit: 1 });
  return nearest && nearest.similarity >= configNumber("APERIO_REMEMBER_DUP_SCORE", { max: 1 }) ? nearest : null;
}

export async function rememberHandler(ctx, { type, title, content, tags, importance, tier, expires_at, lang, confidence, source: sourceOverride }) {
  const { store, generateEmbedding } = ctx;
  const refused = refusedText(title, content);
  if (refused) return refused;

  const resolvedTier = savedTier(tier, tags);

  const embedText = `${title}. ${content}`;
  const { embedding, deferred, withheld } = await embedForStore(store, "memories", () => generateEmbedding(embedText), { tier: resolvedTier });
  if (embedding) {
    const dup = await findDuplicate(store, embedding);
    if (dup && !mayShow(ctx, dup.tier)) {
      return textResult("↩️ Already saved as a private memory. Nothing new was saved.", { structuredContent: { duplicate: true } });
    }
    if (dup) {
      return textResult(
        `↩️ Already saved [${dup.type}] "${dup.title}" (id: ${dup.id}, duplicate: true). Nothing new was saved. To change it, call update_memory with this id.`,
        { structuredContent: { id: dup.id, duplicate: true } },
      );
    }
  }
  const source = sourceOverride || modelTag();

  let validExpiry = undefined;
  if (expires_at) {
    const expiryDate = new Date(expires_at);
    if (!Number.isNaN(expiryDate.getTime()) && expiryDate > new Date(Date.now() + 3600_000)) {
      validExpiry = expiryDate;
    } else {
      logger.warn(`[remember] ignoring expires_at "${expires_at}" — date is in the past or < 1h from now`);
    }
  }

  const mem = await store.insert(
    { type: type ?? "fact", title, content, tags: tags ?? [], importance: importance ?? 3,
      tier: resolvedTier,
      expires_at: validExpiry, source,
      lang: localeToPgConfig(lang), confidence: confidence ?? 1.0 },
    embedding
  );

  if (deferred) {
    logger.info(`[remember] id=${mem.id} saved without an embedding — the memories store is being reindexed; its reindex driver will embed this row.`);
  } else if (!embedding && !withheld) {
    logger.warn(`⚠️  Embedding unavailable for memory id=${mem.id} — queued for retry`);
    ctx.embeddingQueue?.enqueue(mem.id, embedText, resolvedTier);
  }
  const embeddingNote = embedding
    ? " (with semantic embedding)"
    : deferred
      ? " (no embedding yet — memory embeddings are being reindexed; semantic search returns to this row when that finishes)"
      : withheld
        ? " (private: not sent to the cloud embedding service; word search still finds it)"
        : " (no embedding — semantic search unavailable until backfill)";
  return textResult(`✅ Memory saved [${mem.type}] "${mem.title}"${embeddingNote} (id: ${mem.id})`);
}

export async function recallHandler(ctx, { query, type, tags, limit: _limit, maxTier, search_mode = "auto", lang, as_of, order = "importance", min_score }) {
  const { store, generateEmbedding, vectorEnabled } = ctx;

  const limit = _limit !== undefined ? Number.parseInt(_limit, 10) : 10;
  const resolvedMaxTier = maxTier ?? 3;

  const vectorOk = vectorEnabled() && await isVectorSearchable(store, "memories");
  const effectiveMode = vectorOk ? search_mode : "fulltext";
  const queryEmbedding = (query && vectorOk && effectiveMode !== "fulltext")
    ? await generateEmbedding(query, "query")
    : null;

  const foundRows = await store.recall({ query, queryEmbedding, type, tags, limit, mode: effectiveMode, lang: localeToPgConfig(lang), asOf: as_of, order, maxTier: resolvedMaxTier });
  const rawRows = min_score !== undefined && queryEmbedding && effectiveMode === "semantic"
    ? foundRows.filter(row => row.similarity >= min_score)
    : foundRows;

  const sensitiveMode = process.env.APERIO_CLOUD_SENSITIVE_MODE || "withhold";
  let correlationId = null;
  const redactionMap = new Map();
  const scrub = (original, slot) => {
    const { text, map } = redact(original);
    let scrubbed = text;
    for (const [token, value] of map) {
      const uniqueToken = `«${correlationId}_${slot}_${token.slice(1)}`;
      scrubbed = scrubbed.split(token).join(uniqueToken);
      redactionMap.set(uniqueToken, value);
    }
    return scrubbed;
  };
  const rows = ctx.providerIsLocal === false
    ? rawRows.filter(m => {
        const t = m.tier ?? 1;
        if (t >= 3) return false;
        if (t === 2 && sensitiveMode !== "redact") return false;
        return true;
      }).map((m, idx) => {
        if ((m.tier ?? 1) >= 2 && sensitiveMode === "redact") {
          if (!correlationId) correlationId = randomUUID();
          return {
            ...m,
            title: scrub(m.title, rawRows.length + idx),
            content: scrub(m.content, idx),
          };
        }
        return m;
      })
    : rawRows;

  if (!rows.length)
    return { content: [{ type: "text", text: "No memories found." }] };

  const formatted = rows.map(formatRecallRow).join("\n---\n");

  let footer = "";
  if (!query) {
    try {
      const { current } = await store.counts();
      if (current > rows.length) {
        footer = `\n\n— Preview only: showing the ${rows.length} highest-priority of ${current} stored memories. Call recall with a query to search the rest.`;
      }
    } catch { footer = ""; }
  }

  if (redactionMap.size) {
    writeRedactionMap(correlationId, redactionMap);
  }

  return {
    content: [{ type: "text", text: formatted + footer }],
    ...(redactionMap.size ? { structuredContent: { redactionCorrelationId: correlationId } } : {}),
  };
}

export async function updateMemoryHandler(ctx, { id, title, content, tags, importance, tier }) {
  const { store, generateEmbedding, vectorEnabled } = ctx;
  const idError = badId(id);
  if (idError) return idError;

  const input = definedFields({ title, content, tags, importance, tier });
  if (!Object.keys(input).length) return textResult(`❌ No fields to update. Give at least one of: ${UPDATE_FIELDS.join(", ")}.`);
  const refused = refusedText(title, content);
  if (refused) return refused;

  let embedding;
  let deferred = false;
  const needsEmbedding = (title || content) && vectorEnabled();
  if (needsEmbedding || tier || tags) {
    const current = await store.getById(id);
    if (!current) return notFound(id);
    if (current.valid_until) return textResult(`❌ Memory ${id} has been superseded — use its replacement id instead. ${FIND_ID}`);
    const newTier = Math.max(savedTier(tier, tags ?? current.tags), current.tier ?? 1);
    if (tier || tags) input.tier = newTier;
    const embedText = `${title ?? current.title}. ${content ?? current.content}`;
    if (needsEmbedding) ({ embedding, deferred } = await embedForStore(store, "memories", () => generateEmbedding(embedText), { tier: newTier }));
  }

  try {
    const updated = await store.update(id, input, embedding);
    if ((title || content) && !embedding && !deferred) {
      ctx.embeddingQueue?.enqueue(updated.id, `${updated.title}. ${updated.content}`, updated.tier);
    }
    return textResult(`✅ Updated: "${updated.title}" (new id: ${updated.id})`);
  } catch (err) {
    const hint = /not found|superseded/.test(err.message) ? ` ${FIND_ID}` : "";
    return textResult(`❌ ${err.message}.${hint}`);
  }
}

export async function forgetHandler(ctx, { id }) {
  const idError = badId(id);
  if (idError) return idError;
  const title = await ctx.store.delete(id);
  if (!title) return notFound(id);
  return textResult(`🗑️ Forgotten: "${title}"`);
}

export async function backfillHandler(ctx, { limit = 20 }) {
  const { store, generateEmbedding, vectorEnabled } = ctx;

  if (!vectorEnabled()) return { content: [{ type: "text", text: "❌ Vector search not enabled." }] };

  if (!await isVectorSearchable(store, "memories"))
    return { content: [{ type: "text", text: "❌ Memory embeddings are being reindexed after an embedding-configuration change — that backfill belongs to the reindex driver (npm run embeddings:reindex)." }] };

  const pending = (await store.listWithoutEmbeddings({ maxTier: embeddableTierLimit() })).slice(0, limit);
  if (!pending.length)
    return { content: [{ type: "text", text: "✅ All memories already have embeddings!" }] };

  let success = 0, failed = 0, stopped = false;
  for (const row of pending) {
    const { embedding, deferred } = await embedForStore(store, "memories",
      () => generateEmbedding(`${row.title}. ${row.content}`));
    if (deferred) { stopped = true; break; }
    if (embedding) { await store.setEmbedding(row.id, embedding); success++; }
    else failed++;
  }

  const note = stopped
    ? " Stopped early — a reindex claimed this store; the rest is its to finish."
    : "";
  return {
    content: [{ type: "text", text: `✅ Backfill complete: ${success} embedded, ${failed} failed. ${pending.length - success - failed} remaining.${note}` }],
  };
}

export async function dedupHandler(ctx, { threshold = 0.97, dry_run = true }) {
  const { store, vectorEnabled } = ctx;

  if (!vectorEnabled())
    return { content: [{ type: "text", text: "❌ Vector search not enabled — dedup requires embeddings." }] };

  if (!await isVectorSearchable(store, "memories"))
    return { content: [{ type: "text", text: "❌ Memory embeddings are being reindexed after an embedding-configuration change — dedup is unavailable until that finishes (npm run embeddings:reindex)." }] };

  const pairs = (await store.findDuplicates(threshold)).filter(p => mayShow(ctx, p.tier_a) && mayShow(ctx, p.tier_b));
  if (!pairs.length)
    return { content: [{ type: "text", text: `✅ No duplicates found above ${(threshold * 100).toFixed(0)}% similarity.` }] };

  let report = `Found ${pairs.length} near-duplicate pair(s):\n\n`;
  let merged = 0;
  const changed = new Map();

  for (const row of pairs) {
    report += `[${(row.similarity * 100).toFixed(1)}% similar]\n`;
    report += `  A: [${row.type_a}] "${row.title_a}" (${row.id_a})\n`;
    report += `  B: [${row.type_b}] "${row.title_b}" (${row.id_b})\n\n`;
    if (dry_run) continue;
    const kept = await store.mergeDuplicate(row.id_a, row.id_b);
    if (!kept) continue;
    merged++;
    if (kept.changed) changed.set(kept.id, kept);
  }
  for (const { id, title, content, tier } of changed.values()) ctx.embeddingQueue?.enqueue(id, `${title}. ${content}`, tier);

  report += dry_run
    ? `Run with dry_run=false to merge these automatically.`
    : `\n🧹 Merged ${merged} duplicate(s).`;
  const left = pairs.length - merged;
  if (!dry_run && left) report += ` Left ${left} pair(s) as they are: a different type or privacy level, or one side was merged already.`;

  return { content: [{ type: "text", text: report }] };
}

export async function proposeMemoryHandler(ctx, { type, title, content, tags, importance, tier, confidence, lang }) {
  const { store } = ctx;
  const refused = refusedText(title, content);
  if (refused) return refused;
  const source = modelTag();

  const pending = await store.insertPending({
    type: type ?? "fact", title, content,
    tags: tags ?? [], importance: importance ?? 3,
    tier: savedTier(tier, tags), source, lang: localeToPgConfig(lang), confidence: confidence ?? 1.0
  });

  return textResult(`📥 Memory proposed for review: "${pending.title}" [${pending.type}] (id: ${pending.id})\nThe user will review it before it enters the memory store.`);
}
