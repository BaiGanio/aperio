// lib/handlers/codegraph/codegraphHandlers.js
// MCP / HTTP handlers for the code graph. Dispatches to the Postgres or
// SQLite backend; other backends return a clean "not available" message.

import { pickBackend } from '../../codegraph/indexer.js';
import { neighbors as graphNeighbors, shortestPath } from '../../codegraph/graph.js';
import { loadCachedGraph } from '../../codegraph/graphCache.js';
import { ensureAnalysis, buildGraphPayload, importCycles } from '../../codegraph/analysisService.js';
import { gatedRead } from '../../routes/paths.js';
import path from 'path';
import { asText } from '../toolText.js';
import { createGraphHandlerKit } from '../graphHandlerKit.js';
import { userFacingError } from '../../helpers/graphBackend.js';

const { notAvailable: NOT_AVAILABLE, backendOf, readerOf, safeHandler, search: _search, repos: _repos } =
  createGraphHandlerKit({ graph: 'codegraph', pickBackend });

async function _outline(ctx, args) {
  const reader = await readerOf(ctx);
  if (!reader) return NOT_AVAILABLE;
  return asText(await reader.mod.outline(ctx.store, { ...args, visible: reader.visible }));
}

function numberedLines(text, { start_line, end_line }, padding) {
  const lines = text.split('\n');
  const start = Math.max(0, start_line - 1 - padding);
  return lines.slice(start, Math.min(lines.length, end_line + padding))
    .map((line, i) => `${String(start + i + 1).padStart(5, ' ')}  ${line}`)
    .join('\n');
}

const unreadableSource = (code) => (code === 'E_NOT_FOUND'
  ? '<file not found — repo may have moved; reindex with `node lib/codegraph/indexer.js <path>`>'
  : `<file not readable: ${code}>`);

async function _context(ctx, { qualified, padding = 2, repo }) {
  const reader = await readerOf(ctx);
  if (!reader) return NOT_AVAILABLE;
  const sym = await reader.mod.context(ctx.store, { qualified, repo, visible: reader.visible });
  if (!sym) {
    return { content: [{ type: "text", text: `No symbol matches qualified='${qualified}'` }], isError: true };
  }
  const file = await gatedRead(path.join(sym.root_path, sym.path));
  const snippet = file.ok ? numberedLines(file.text, sym, padding) : unreadableSource(file.code);
  return asText({
    qualified: sym.qualified, kind: sym.kind, name: sym.name,
    repo: path.basename(sym.root_path), root_path: sym.root_path,
    path: sym.path, lines: `${sym.start_line}-${sym.end_line}`,
    signature: sym.signature, doc: sym.doc, source: snippet,
  });
}

async function _callers(ctx, args) {
  const reader = await readerOf(ctx);
  if (!reader) return NOT_AVAILABLE;
  const result = await reader.mod.callers(ctx.store, { ...args, visible: reader.visible });
  if (result === null) return { content: [{ type: "text", text: `No symbol matches qualified='${args.qualified}'` }], isError: true };
  return asText({ qualified: args.qualified, depth: args.depth ?? 1, callers: result });
}

async function _callees(ctx, args) {
  const reader = await readerOf(ctx);
  if (!reader) return NOT_AVAILABLE;
  const result = await reader.mod.callees(ctx.store, { ...args, visible: reader.visible });
  if (result === null) return { content: [{ type: "text", text: `No symbol matches qualified='${args.qualified}'` }], isError: true };
  return asText({ qualified: args.qualified, depth: args.depth ?? 1, callees: result });
}

async function resolveTraversalRepo({ mod, visible }, store, qualifieds, repo) {
  if (repo) return mod.resolveRepoId(store, repo, visible);
  const repoSets = await Promise.all(qualifieds.map(q => mod.findReposForSymbol(store, q, visible)));
  for (let i = 0; i < repoSets.length; i++) {
    if (repoSets[i].length === 0) {
      throw Object.assign(userFacingError(`No indexed symbol matches '${qualifieds[i]}'.`), { notFound: true });
    }
    if (repoSets[i].length > 1) {
      throw userFacingError(`Ambiguous symbol '${qualifieds[i]}' — present in multiple repos; pass repo to disambiguate.`);
    }
  }
  const common = repoSets.reduce((acc, s) => acc.filter(id => s.includes(id)));
  return common.length ? common[0] : null;
}

async function _neighbors(ctx, { qualified, repo, direction = 'both', kinds, depth = 1, limit = 50 }) {
  const reader = await readerOf(ctx);
  if (!reader) return NOT_AVAILABLE;
  if (!qualified) throw userFacingError('qualified is required');
  const repoId = await resolveTraversalRepo(reader, ctx.store, [qualified], repo);
  if (repoId == null) {
    throw userFacingError(`No indexed symbol matches '${qualified}'.`);
  }
  const { graph } = await loadCachedGraph(reader.mod, ctx.store, repoId);
  const result = graphNeighbors(graph, qualified, { direction, kinds, depth, limit });
  if (!result) {
    return { content: [{ type: 'text', text: `No symbol matches qualified='${qualified}'` }], isError: true };
  }
  return asText(result);
}

async function _path(ctx, { from, to, repo, directed = false, kinds, max_depth = 6 }) {
  const reader = await readerOf(ctx);
  if (!reader) return NOT_AVAILABLE;
  if (!from || !to) throw userFacingError('from and to are required');
  const repoId = await resolveTraversalRepo(reader, ctx.store, [from, to], repo);
  if (repoId == null) return asText({ found: false, from, to });
  const { graph } = await loadCachedGraph(reader.mod, ctx.store, repoId);
  const result = shortestPath(graph, from, to, { directed, kinds, maxDepth: max_depth });
  if (result == null) {
    throw userFacingError(`No indexed symbol matches '${from}' or '${to}'.`);
  }
  return asText(result);
}

async function analyzedRepo({ mod, visible }, store, repo) {
  const repoId = await mod.resolveRepoId(store, repo, visible);
  const meta = await ensureAnalysis(mod, store, repoId);
  if (!meta) throw userFacingError(`Repo '${repo}' has no indexed graph yet.`);
  return { repoId, meta };
}

const INSIGHT_VIEWS = new Set(['summary', 'communities', 'hotspots', 'bridges', 'cycles']);

async function _insights(ctx, { repo, view = 'summary', limit = 20 }) {
  const reader = await readerOf(ctx);
  if (!reader) return NOT_AVAILABLE;
  if (!repo) throw userFacingError('repo is required');
  if (!INSIGHT_VIEWS.has(view)) throw userFacingError(`Unknown view '${view}'. Use one of: ${[...INSIGHT_VIEWS].join(', ')}.`);
  const cap = Math.min(Math.max(limit | 0, 1), 50);
  const { mod } = reader;
  const { repoId, meta } = await analyzedRepo(reader, ctx.store, repo);
  const base = { repo, analyzed_revision: meta.revision, analyzed_at: meta.analyzed_at, view };

  switch (view) {
    case 'communities': return asText({ ...base, communities: await mod.readCommunities(ctx.store, repoId, cap) });
    case 'hotspots':    return asText({ ...base, hotspots: await mod.readHotspots(ctx.store, repoId, cap) });
    case 'bridges':     return asText({ ...base, bridges: await mod.readBridges(ctx.store, repoId, cap) });
    case 'cycles':      return asText({ ...base, cycles: importCycles(await loadCachedGraph(mod, ctx.store, repoId), { limit: cap }) });
    default:            return asText({ ...base, summary: await mod.analysisSummary(ctx.store, repoId) });
  }
}

async function _graph(ctx, { repo, limit = 300, focus, community }) {
  const reader = await readerOf(ctx);
  if (!reader) return NOT_AVAILABLE;
  if (!repo) throw userFacingError('repo is required');
  const { mod } = reader;
  const { repoId, meta } = await analyzedRepo(reader, ctx.store, repo);
  const focusList = Array.isArray(focus) ? focus : focus ? [focus] : [];
  const payload = await buildGraphPayload(mod, ctx.store, repoId, { limit, focus: focusList, community });
  return asText({ repo, analyzed_revision: meta.revision, ...payload });
}

async function _deleteRepo(ctx, { path: rootPath }) {
  const backend = backendOf(ctx);
  if (!backend) return NOT_AVAILABLE;
  if (!rootPath) {
    throw userFacingError("path is required");
  }
  return asText(await backend.mod.deleteRepo(ctx.store, rootPath));
}

// ─── Public exports ───────────────────────────────────────────────────────────
export const searchHandler     = safeHandler('search',     _search);
export const reposHandler      = safeHandler('repos',      _repos);
export const outlineHandler    = safeHandler('outline',    _outline);
export const contextHandler    = safeHandler('context',    _context);
export const callersHandler    = safeHandler('callers',    _callers);
export const calleesHandler    = safeHandler('callees',    _callees);
export const neighborsHandler  = safeHandler('neighbors',  _neighbors);
export const pathHandler       = safeHandler('path',       _path);
export const insightsHandler   = safeHandler('insights',   _insights);
export const graphHandler      = safeHandler('graph',      _graph);
export const deleteRepoHandler = safeHandler('deleteRepo', _deleteRepo);
