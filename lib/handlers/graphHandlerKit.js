import { logError } from '../helpers/logger.js';
import { vectorGate } from '../helpers/vecMeta.js';
import { asText, errText } from './toolText.js';

export function createGraphHandlerKit({ graph, pickBackend }) {
  const notAvailable = errText(`${graph} requires the Postgres or SQLite backend. Set DB_BACKEND=sqlite (zero-config) or DB_BACKEND=postgres.`);
  const backendOf = (ctx) => pickBackend(ctx.store);

  const safeHandler = (name, fn) => async (ctx, args = {}, ...rest) => {
    try { return await fn(ctx, args, ...rest); }
    catch (err) {
      if (err.userFacing) return errText(err.message);
      logError(`[${graph}] ${name} failed`, err, { args });
      return errText(`${graph}.${name} failed: ${err.message}`);
    }
  };

  async function search(ctx, args) {
    const backend = backendOf(ctx);
    if (!backend) return notAvailable;
    return asText(await backend.mod.search(ctx.store, args, {
      generateEmbedding: ctx.generateEmbedding,
      vectorEnabled:     await vectorGate(ctx.store, graph, ctx.vectorEnabled),
    }));
  }

  async function repos(ctx) {
    const backend = backendOf(ctx);
    if (!backend) return notAvailable;
    return asText(await backend.mod.repos(ctx.store));
  }

  return { notAvailable, backendOf, safeHandler, search, repos };
}
