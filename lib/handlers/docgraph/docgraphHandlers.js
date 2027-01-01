// lib/handlers/docgraph/docgraphHandlers.js
// MCP / HTTP handlers for the document graph. Dispatches to the SQLite backend;
// other backends return a clean "not available" message. Mirrors the codegraph
// handler shape: safeHandler wrapping, asText success, stale-file fallback.

import { configOn } from "../../../lib/config.js";
import { pickBackend, deleteRepo, documentExists } from '../../docgraph/indexer.js';
import { composeMemoryFromDoc, buildDocumentHighlights, clearSessionFacts } from '../../docgraph/retrieval.js';
import { aggregateDocuments } from '../../docgraph/facts/index.js';
import { bridgeTag } from '../../docgraph/memory-bridge.js';
import path from 'path';
import { logError } from '../../helpers/logger.js';
import { asText } from '../toolText.js';
import { createGraphHandlerKit } from '../graphHandlerKit.js';
import { embedForStore } from "../../helpers/vecMeta.js";

const { notAvailable: NOT_AVAILABLE, backendOf, readerOf, safeHandler, search: _search, repos: _repos } =
  createGraphHandlerKit({ graph: 'docgraph', pickBackend });


async function _manifest(ctx, args) {
  const reader = await readerOf(ctx);
  if (!reader) return NOT_AVAILABLE;
  if (!args.query) { const e = new Error('query is required'); e.userFacing = true; throw e; }
  return asText(await reader.mod.manifest(ctx.store, { ...args, visible: reader.visible }));
}

const BRIDGE_TIER = 2;

async function documentGone(ctx, doc) {
  return Boolean(doc.root_path && doc.rel_path && !(await documentExists(ctx.store, doc.root_path, doc.rel_path)));
}

async function keepBridgeRow(ctx, doc, row, memory, { embedding, deferred }) {
  if (!embedding && !deferred) ctx.embeddingQueue?.enqueue(row.id, `${memory.title}. ${memory.content}`, BRIDGE_TIER);
  if (!(await documentGone(ctx, doc))) return true;
  await ctx.store.delete(row.id);
  return false;
}

// `signal` is the MCP request's own AbortSignal (RequestHandlerExtra#signal),
// threaded in by the tool registration's callback — never ctx.signal. ctx is
// one shared, process-lifetime object (see mcp/index.js's createContext);
// it has no per-request fields, so ctx.signal is always undefined and every
// abort check downstream was silently dead in real tool calls.
async function _batch(ctx, args, signal, sessionId) {
  const reader = await readerOf(ctx);
  if (!reader) return NOT_AVAILABLE;
  if (!Array.isArray(args.candidates)) { const e = new Error('candidates must be an array from doc_manifest'); e.userFacing = true; throw e; }

  // deferCommit:true — the session dedup cache's commit is deliberately
  // held back until just before we actually return (see below), not done
  // inside retrieveInBatches itself. Highlights/aggregation/the memory
  // bridge below all run AFTER this call returns and can themselves take a
  // while (embedding calls, DB writes); if the request is aborted/times out
  // during THAT window, the model never receives this result at all, so
  // committing the read as "already seen" here would leave a phantom dedup
  // entry for a document the conversation never actually got (llamacpp-
  // multiturn-latency.md Step 3 review, round 5, P1).
  const result = await reader.mod.batch(ctx.store, { ...args, visible: reader.visible, signal, sessionId, deferCommit: true });

  // Doc_batch highlights (T-R5 model-aid #313): inject a plain-text summary
  // listing every document with a terminal-labeled amount (amount_due /
  // grand_total) so a small model can orient itself before parsing the full
  // JSON. The highlights include category hints derived from filename patterns.
  if (Array.isArray(result?.documents)) {
    try {
      result.highlights = buildDocumentHighlights(result.documents);
    } catch (hlErr) {
      logError("[docgraph] highlights generation failed", hlErr);
    }
  }

  // Deterministic aggregation (facts pipeline, issue #250): application code —
  // never the model — adds, deduplicates and totals. Computed over the
  // documents this batch actually read; skipped documents are already
  // accounted for by `coverage` and would only surface here as misleading
  // no_text exclusions. The batch records carry the extractor's per-document
  // `amounts`/`dates`, so this is a pure second pass over already-fetched
  // text with no provider calls. The optional `aggregate_period` ("YYYY-MM")
  // restricts the totals to one month; documents whose resolved period
  // differs are reported under `aggregate.excluded` rather than counted.
  if (Array.isArray(result?.documents)) {
    try {
      const read = result.documents.filter(d => d.status === "read");
      result.aggregate = aggregateDocuments(read, { period: args.aggregate_period ?? null });
    } catch (aggErr) {
      logError("[docgraph] deterministic aggregation failed", aggErr);
    }
  }

  // Docgraph → Memory bridge (#314): auto-promote high-confidence terminal
  // facts into the memory store for trend-question recall. Gated behind
  // DOCGRAPH_AUTO_MEMORY=on, off by default — deciding whether to flip that
  // default is a separate call from fixing the bridge's correctness, and is
  // tracked in the issue rather than made here.
  // NOTE: This per-batch pass processes only documents that were actually
  // returned in the current batch. A renamed or deleted document never
  // appears here, so THIS path alone would leave its promoted memory behind
  // indefinitely. That gap is covered separately: removeFile/sweepMissing/
  // deleteRepo (lib/docgraph/indexer.js) retire the corresponding bridge
  // memory at the moment a document actually leaves the index — reindex.js's
  // sweepMissing on watcher startup, live unlink/rename events, and explicit
  // repo deletion, so no reindex/delete path can end its life orphaned (#360).

  if (configOn("DOCGRAPH_AUTO_MEMORY") && Array.isArray(result?.documents)) {
    for (const doc of result.documents) {
      if (!Array.isArray(doc.dates) || !Array.isArray(doc.amounts)) continue;
      if (doc.status !== "read") continue;

      // Respect request cancellation — skip remaining documents when the
      // caller has disconnected, avoiding unnecessary embedding calls and
      // database writes after the result is already discarded (#314).
      if (signal?.aborted) break;

      // Stable path — computed before composeMemoryFromDoc so it is
      // available even when the document no longer qualifies for promotion
      // (the old memory must still be retired). Converted to an opaque,
      // namespaced dedup tag so filesystem paths never reach model context
      // and bridge tags can never collide with user memories.
      const stablePath = doc.root_path && doc.rel_path
        ? `${doc.root_path}/${doc.rel_path}`
        : doc.sha256 ?? doc.rel_path ?? "unknown";
      const dedupTag = bridgeTag(stablePath);

      const memory = composeMemoryFromDoc(doc.dates, doc.amounts, {
        sha256: doc.sha256,
        title: doc.title,
        rel_path: doc.rel_path,
        root_path: doc.root_path,
      });

      try {
        // Look up the existing bridge memory by its namespaced dedup tag.
        // Ownership guard: only memories with source === "docgraph" are
        // bridge-owned. A manually created memory that happens to carry a
        // matching dag:* tag must never be mutated (#314).
        // Fetch several candidates so the source filter below still finds the
        // real bridge memory even if a user-created memory with a coincidental
        // dag:* tag ranks higher (#314).
        const candidates = await ctx.store.recall({
          tags: [dedupTag],
          limit: 5,
        });
        const bridgeOwned = candidates.filter(m => m.source === "docgraph");

        // Reconcile stale duplicates before any mutation path. If concurrent
        // doc_batch calls created more than one bridge memory for this
        // document, retire all but the first to guarantee a single current
        // copy regardless of which path is taken below (#314).
        if (bridgeOwned.length > 1) {
          for (let i = 1; i < bridgeOwned.length; i++) {
            await ctx.store.delete(bridgeOwned[i].id);
          }
        }
        const existing = bridgeOwned.slice(0, 1);

        if (signal?.aborted) break;

        if (!memory) {
          // Document no longer contains qualifying facts — retire every
          // remaining bridge-owned memory so trend recall never returns
          // stale data that was removed from its source (#314).
          for (const mem of existing) {
            await ctx.store.delete(mem.id);
          }
          continue;
        }

        // ── Check for no-op BEFORE embedding or mutation ──────────────
        // Avoids unnecessary embedding work (paid Voyage calls) and
        // prevents version churn when nothing changed (#314).
        if (existing.length) {
          const o = existing[0];
          const inputTags = [...memory.tags, "docgraph", dedupTag];
          if (o.title === memory.title && o.content === memory.content
            && JSON.stringify(o.tags) === JSON.stringify(inputTags)
            && o.importance === memory.importance
            && Number(o.tier) === BRIDGE_TIER) {
            // All content fields match, but the stored memory may lack an
            // embedding if the initial attempt failed and the retry queue
            // was lost across restart. When embeddings are enabled, requeue
            // the EXISTING memory's ID without versioning it — avoids
            // unbounded tombstone churn during an outage (#314).
            if (ctx.vectorEnabled?.() && !(await ctx.store.hasEmbedding(o.id))) {
              ctx.embeddingQueue?.enqueue(o.id, `${memory.title}. ${memory.content}`, BRIDGE_TIER);
            }
            continue;
          }
        }

        if (signal?.aborted) break;

        // Generate the embedding. This happens AFTER the no-op check so
        // repeated reads of unchanged documents pay zero embedding cost.
        // A failed embedding (null) is handled below — the memory is
        // still written and queued for retry.
        // These land in the `memories` store, not `docgraph`, so they gate on
        // that store's status (issue #340): while it is stale/reindexing, the
        // memory is written without a vector and its reindex driver fills it.
        const { embedding, deferred } = ctx.generateEmbedding
          ? await embedForStore(ctx.store, "memories",
              () => ctx.generateEmbedding(`${memory.title}. ${memory.content}`), { tier: BRIDGE_TIER })
          : { embedding: null, deferred: false };

        // Recheck cancellation after the (potentially slow) embedding call —
        // the caller may have disconnected during a Voyage or local-transform
        // inference, and proceeding to a DB mutation would be wasted work.
        if (signal?.aborted) break;

        if (await documentGone(ctx, doc)) {
          for (const mem of existing) await ctx.store.delete(mem.id);
          continue;
        }

        const input = {
          type: "fact", title: memory.title, content: memory.content,
          tags: [...memory.tags, "docgraph", dedupTag],
          importance: memory.importance,
          tier: BRIDGE_TIER,
          source: "docgraph", confidence: 1.0,
        };

        if (existing.length) {
          const updated = await ctx.store.update(existing[0].id, input, embedding);
          if (!(await keepBridgeRow(ctx, doc, updated, memory, { embedding, deferred }))) continue;
          if (signal?.aborted) break;
        } else {
          const created = await ctx.store.insert(input, embedding);
          if (!(await keepBridgeRow(ctx, doc, created, memory, { embedding, deferred }))) continue;
          if (signal?.aborted) break;

          const allWithTag = (await ctx.store.recall({
            tags: [dedupTag],
            limit: 10,
          })).filter(m => m.source === "docgraph");
          if (allWithTag.length > 1) {
            for (let i = 1; i < allWithTag.length; i++) {
              await ctx.store.delete(allWithTag[i].id);
            }
          }
        }
      } catch (err) {
        logError("[docgraph] auto-memory update failed", err, { rel_path: doc.rel_path });
      }
    }
  }

  // Shrink dedup'd documents to their short pointer LAST, only in the
  // model-facing payload — highlights, aggregation, and the memory bridge
  // above have already consumed the REAL cached text retrieveInBatches
  // returned for a dedup hit (see lib/docgraph/retrieval.js), so a repeat
  // read still contributes correctly to deterministic totals/classification
  // instead of looking like a document with no recognizable content.
  if (Array.isArray(result?.documents)) {
    result.documents = result.documents.map(doc => {
      if (!doc.dedup) return doc;
      const { dedupPointerText, ...rest } = doc;
      return { ...rest, text: dedupPointerText };
    });
  }

  // Commit the session dedup cache now, at the last possible moment before
  // the result is actually handed back — everything that could plausibly
  // take a while (highlights, aggregation, the memory-bridge's embedding/DB
  // calls) has already finished. If the request was aborted/cancelled
  // anywhere along the way, skip the commit entirely: the model never
  // received this text, so recording it as "already read" would silently
  // withhold it on a retry (round 5, P1). `commitSessionFacts` is only
  // present when a sessionId was actually supplied (see retrieveInBatches).
  // NOTE: this commits inside the MCP child process, unconditional on the
  // eventual DELIVERED size of `result` — the main agent process's tool-
  // result offloader (lib/context/toolResultOffload.js, wired through
  // createToolResultOffloadMiddleware in lib/agent/model-context-middleware.js)
  // may still shrink this JSON to a head/tail preview if it is large, AFTER
  // this commit has already happened and this call has already returned. That
  // middleware is responsible for invalidating this same session's dedup
  // cache when it offloads (round 14, P1) — if you are changing either side
  // of that contract, keep both in sync.
  if (!signal?.aborted) result.commitSessionFacts?.();
  delete result.commitSessionFacts;

  return asText(result);
}

async function _outline(ctx, args) {
  const reader = await readerOf(ctx);
  if (!reader) return NOT_AVAILABLE;
  const result = await reader.mod.outline(ctx.store, { ...args, visible: reader.visible });
  if (!result) return { content: [{ type: "text", text: `No indexed document matches path='${args.path}'` }], isError: true };
  return asText(result);
}

async function _context(ctx, { path: docPath, section_id, chunk_id, folder }) {
  const reader = await readerOf(ctx);
  if (!reader) return NOT_AVAILABLE;
  const ref = await reader.mod.context(ctx.store, { path: docPath, section_id, chunk_id, folder, visible: reader.visible });
  if (!ref) {
    const key = chunk_id != null ? `chunk_id=${chunk_id}` : `section_id=${section_id}`;
    return { content: [{ type: "text", text: `No match for path='${docPath}' ${key}` }], isError: true };
  }
  return asText({
    path: ref.rel_path, repo: path.basename(ref.root_path), root_path: ref.root_path,
    heading: ref.heading, text: ref.text,
  });
}

async function _refs(ctx, args) {
  const reader = await readerOf(ctx);
  if (!reader) return NOT_AVAILABLE;
  if (!args.ref) { const e = new Error('ref is required'); e.userFacing = true; throw e; }
  return asText(await reader.mod.refs(ctx.store, { ...args, visible: reader.visible }));
}

async function _deleteRepo(ctx, { path: rootPath }) {
  const backend = backendOf(ctx);
  if (!backend) return NOT_AVAILABLE;
  if (!rootPath) { const e = new Error('path is required'); e.userFacing = true; throw e; }
  return asText(await deleteRepo(ctx.store, rootPath));
}

// Internal-only, never model-facing (see the tool registration comment in
// mcp/tools/docgraph.js): releases one session's doc_batch dedup cache
// (lib/docgraph/retrieval.js's sessionReadFacts), which lives ONLY inside
// this MCP child process — a doc_batch/retrieveInBatches call never runs
// anywhere else. The main server process cannot clear it directly; it must
// go through a real MCP round trip like this one (llamacpp-multiturn-
// latency.md Step 3 review, round 3, P1: an earlier fix that called
// clearSessionFacts() from the main process's own copy of retrieval.js was a
// no-op — a completely separate module instance in a completely separate
// OS process).
async function _clearSessionCache(ctx, { sessionId } = {}) {
  if (sessionId) clearSessionFacts(sessionId);
  return asText({ ok: true });
}

// ─── Public exports ───────────────────────────────────────────────────────────
export const searchHandler     = safeHandler('search',     _search);
export const reposHandler      = safeHandler('repos',      _repos);
export const manifestHandler   = safeHandler('manifest',   _manifest);
export const batchHandler      = safeHandler('batch',      _batch);
export const outlineHandler    = safeHandler('outline',    _outline);
export const contextHandler    = safeHandler('context',    _context);
export const refsHandler       = safeHandler('refs',       _refs);
export const deleteRepoHandler = safeHandler('deleteRepo', _deleteRepo);
export const clearSessionCacheHandler = safeHandler('clearSessionCache', _clearSessionCache);
