import { logError } from '../helpers/logger.js';
import { vectorGate } from '../helpers/vecMeta.js';
import { isReadPathAllowed } from '../routes/paths.js';
import { asText, errText } from './toolText.js';

const withAccess = (repos) =>
  Promise.all(repos.map(async (repo) => ({ ...repo, allowed: await isReadPathAllowed(repo.root_path) })));

export function createGraphHandlerKit({ graph, pickBackend }) {
  const notAvailable = errText(`${graph} requires the Postgres or SQLite backend. Set DB_BACKEND=sqlite (zero-config) or DB_BACKEND=postgres.`);
  const backendOf = (ctx) => pickBackend(ctx.store);

  async function readerOf(ctx) {
    const backend = backendOf(ctx);
    if (!backend) return null;
    const repos = await withAccess(await backend.mod.listRepos(ctx.store));
    const open = repos.filter((repo) => repo.allowed);
    return { mod: backend.mod, visible: open.length === repos.length ? null : open.map((repo) => repo.id) };
  }

  const safeHandler = (name, fn) => async (ctx, args = {}, ...rest) => {
    try { return await fn(ctx, args, ...rest); }
    catch (err) {
      if (err.userFacing) return errText(err.message);
      logError(`[${graph}] ${name} failed`, err, { args });
      return errText(`${graph}.${name} failed: ${err.message}`);
    }
  };

  async function search(ctx, args) {
    const reader = await readerOf(ctx);
    if (!reader) return notAvailable;
    return asText(await reader.mod.search(ctx.store, { ...args, visible: reader.visible }, {
      generateEmbedding: ctx.generateEmbedding,
      vectorEnabled:     await vectorGate(ctx.store, graph, ctx.vectorEnabled),
    }));
  }

  async function repos(ctx) {
    const backend = backendOf(ctx);
    if (!backend) return notAvailable;
    const repos = await withAccess((await backend.mod.repos(ctx.store)).repos);
    if (ctx.listRemovedRepos) return asText({ repos });
    return asText({ repos: repos.filter((repo) => repo.allowed).map(({ allowed: _, ...repo }) => repo) });
  }

  return { notAvailable, backendOf, readerOf, safeHandler, search, repos };
}
