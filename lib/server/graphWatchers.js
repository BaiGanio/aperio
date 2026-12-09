import { configOn } from "../../lib/config.js";
import logger from "../helpers/logger.js";
import { logError } from "../helpers/logger.js";
import { outermostRoots } from "../helpers/graphWatcher.js";

const AVAILABILITY_CHECK = {
  codegraph: "isCodegraphAvailable",
  docgraph: "isDocgraphAvailable",
};

export async function bootGraphWatcher({ kind, envFlag, store, roots, watcherEvents, watcherRegistry }) {
  if (!configOn(envFlag)) return { bootPromise: null };

  const { [AVAILABILITY_CHECK[kind]]: isAvailable } = await import(`../${kind}/indexer.js`);
  if (!isAvailable(store)) {
    logger.warn(`[${kind}] APERIO_${kind.toUpperCase()}=on but backend has no graph store. Switch DB_BACKEND=sqlite or postgres.`);
    return { bootPromise: null };
  }

  const { markEnabled } = await import(`../${kind}/status.js`);
  markEnabled(outermostRoots(roots));

  const bootPromise = (async () => {
    try {
      const { startAllWatchers } = await import(`../${kind}/watcher.js`);
      const { handles } = await startAllWatchers(store, roots, watcherEvents);
      for (const h of handles) await watcherRegistry.register(kind, h.root, h);
    } catch (err) {
      logError(`[${kind}] watcher boot failed`, err);
    }
  })();

  return { bootPromise };
}
