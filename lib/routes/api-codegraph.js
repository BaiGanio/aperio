import {
  searchHandler     as cgSearch,
  outlineHandler    as cgOutline,
  contextHandler    as cgContext,
  callersHandler    as cgCallers,
  calleesHandler    as cgCallees,
  reposHandler      as cgRepos,
  neighborsHandler  as cgNeighbors,
  pathHandler       as cgPath,
  insightsHandler   as cgInsights,
  graphHandler      as cgGraph,
  deleteRepoHandler as cgDeleteRepo,
} from "../handlers/codegraph/codegraphHandlers.js";
import { mountGraphBase, intParam } from "./graph-routes.js";

function asArray(v) {
  if (v == null) return undefined;
  return Array.isArray(v) ? v : [v];
}

export function mountCodegraphRoutes(router, { store, watcherEvents, watcherRegistry, folderIndexer } = {}) {
  const { route, unwrap, ctx } = mountGraphBase(router, {
    graph: "codegraph",
    indexTarget: "code",
    unavailableError: "Code graph requires the SQLite or Postgres backend.",
    loadStatus: async () => (await import("../codegraph/status.js")).getCodegraphStatus(),
    reposHandler: cgRepos,
    deleteRepoHandler: cgDeleteRepo,
    allowlistReason: "code graph indexing",
    store, watcherEvents, watcherRegistry, folderIndexer,
  });

  const get = (path, handler, toArgs) =>
    router.get(`/codegraph/${path}`, route(async (r) => unwrap(await handler(ctx, toArgs(r.query)))));

  get("search", cgSearch, (q) => ({ query: q.q, kind: q.kind, repo: q.repo, limit: intParam(q.limit) }));
  get("outline", cgOutline, (q) => ({ path: q.path }));
  get("context", cgContext, (q) => ({ qualified: q.qualified, padding: intParam(q.padding) }));
  get("callers", cgCallers, (q) => ({ qualified: q.qualified, depth: intParam(q.depth) }));
  get("callees", cgCallees, (q) => ({ qualified: q.qualified, depth: intParam(q.depth) }));
  get("neighbors", cgNeighbors, (q) => ({
    qualified: q.qualified,
    repo:      q.repo,
    direction: q.direction,
    kinds:     asArray(q.kinds),
    depth:     intParam(q.depth),
    limit:     intParam(q.limit),
  }));
  get("path", cgPath, (q) => ({
    from:      q.from,
    to:        q.to,
    repo:      q.repo,
    directed:  q.directed === "true" || q.directed === "1",
    kinds:     asArray(q.kinds),
    max_depth: intParam(q.max_depth),
  }));
  get("insights", cgInsights, (q) => ({ repo: q.repo, view: q.view, limit: intParam(q.limit) }));
  get("graph", cgGraph, (q) => ({
    repo:      q.repo,
    limit:     intParam(q.limit),
    focus:     asArray(q.focus),
    community: q.community || undefined,
  }));
}
