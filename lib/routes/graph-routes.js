import express from "express";
import { logError } from "../helpers/logger.js";
import { userFacingError } from "../helpers/graphBackend.js";
import { generateEmbedding } from "../helpers/embeddings.js";
import { makeRateLimiter } from "../helpers/rateLimit.js";
import { FolderIndexingError, createFolderIndexingService } from "../services/folder-indexing.js";
import { getAllowlist, setAllowlist } from "./paths.js";

const hasGraphStore = (store) => !!(store?.pool || store?.db);

export function mountGraphBase(router, {
  graph, indexTarget, unavailableError, loadStatus, reposHandler, deleteRepoHandler, allowlistReason,
  store, watcherEvents, watcherRegistry, folderIndexer,
}) {
  const registry = watcherRegistry ?? { register: async () => {}, stop: async () => false };
  const indexing = folderIndexer ?? createFolderIndexingService({ store, watcherEvents, watcherRegistry: registry });

  const ctx = {
    store,
    listRemovedRepos: true,
    vectorEnabled: () => hasGraphStore(store),
    generateEmbedding,
  };

  function unwrap(result) {
    if (result?.isError) throw userFacingError(result.content?.[0]?.text || `${graph} error`);
    return JSON.parse(result.content[0].text);
  }

  function route(fn) {
    return async (req, res) => {
      if (!hasGraphStore(store)) return res.json({ enabled: false });
      try { res.json({ enabled: true, ...await fn(req) }); }
      catch (err) {
        if (err.userFacing) return res.status(400).json({ error: err.message });
        logError(`${req.method} ${req.path} failed`, err, { query: req.query });
        res.status(500).json({ error: err.message });
      }
    };
  }

  router.get(`/${graph}/status`, async (_req, res) => {
    try {
      res.json(await loadStatus());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  const indexLimiter = makeRateLimiter({ windowMs: 15 * 60 * 1000, max: 20, name: `${graph}-index` });
  router.post(`/${graph}/index`, indexLimiter, express.json(), async (req, res) => {
    if (!hasGraphStore(store)) return res.status(400).json({ error: unavailableError });
    try {
      res.status(202).json(await indexing.start({ path: req.body?.path, target: indexTarget }));
    } catch (err) {
      if (err instanceof FolderIndexingError) {
        return res.status(err.status).json({ error: err.message, ...(err.path ? { path: err.path } : {}) });
      }
      logError(`POST /api/${graph}/index failed`, err);
      res.status(500).json({ error: err.message });
    }
  });

  router.get(`/${graph}/repos`, route(async () => unwrap(await reposHandler(ctx))));
  router.delete(`/${graph}/repos`, express.json(), route(async (req) => {
    const rootPath = (req.body?.path ?? "").toString().trim();
    if (!rootPath) throw userFacingError("path is required");
    await indexing.cancel?.(graph, rootPath);
    await registry.stop(graph, rootPath);
    const result = unwrap(await deleteRepoHandler(ctx, { path: rootPath }));
    await setAllowlist(getAllowlist().filter(p => p !== rootPath), allowlistReason);
    await indexing.syncAccess?.();
    return result;
  }));

  return { route, unwrap, ctx };
}

export const intParam = (value) => (value ? parseInt(value, 10) : undefined);
