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
      await startAllWatchers(store, roots, watcherEvents, (handle) => watcherRegistry.register(kind, handle.root, handle));
    } catch (err) {
      logError(`[${kind}] watcher boot failed`, err);
    }
  })();

  return { bootPromise };
}
