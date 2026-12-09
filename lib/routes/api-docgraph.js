import {
  searchHandler     as dgSearch,
  contextHandler    as dgContext,
  reposHandler      as dgRepos,
  deleteRepoHandler as dgDeleteRepo,
} from "../handlers/docgraph/docgraphHandlers.js";
import { mountGraphBase, intParam } from "./graph-routes.js";

const intOrUndefined = (value) => (value != null ? parseInt(value, 10) : undefined);

export function mountDocgraphRoutes(router, { store, watcherEvents, watcherRegistry, folderIndexer } = {}) {
  const { route, unwrap, ctx } = mountGraphBase(router, {
    graph: "docgraph",
    indexTarget: "documents",
    unavailableError: "The document graph requires the SQLite or Postgres backend.",
    loadStatus: async () => (await import("../docgraph/status.js")).getDocgraphStatus(),
    reposHandler: dgRepos,
    deleteRepoHandler: dgDeleteRepo,
    allowlistReason: "doc graph indexing",
    store, watcherEvents, watcherRegistry, folderIndexer,
  });

  router.get("/docgraph/search", route(async (r) => unwrap(await dgSearch(ctx, {
    query: r.query.q, folder: r.query.folder, mime: r.query.mime,
    limit: intParam(r.query.limit),
  }))));
  router.get("/docgraph/context", route(async (r) => unwrap(await dgContext(ctx, {
    path: r.query.path,
    chunk_id:   intOrUndefined(r.query.chunk_id),
    section_id: intOrUndefined(r.query.section_id),
    folder: r.query.folder,
  }))));
}
