import logger from "../helpers/logger.js";
import { stopExtractorPool as stopCodegraphExtractors } from "../codegraph/indexer.js";
import { stopExtractorPool as stopDocgraphExtractors } from "../docgraph/indexer.js";

export function createGracefulShutdown({
  markShuttingDown,
  watchdog,
  dedup,
  pruner,
  logPruner,
  redactionMapPruner,
  runPruner,
  interruptPruner,
  scheduler,
  apiRoutes,
  codegraphBoot,
  docgraphBoot,
  watcherRegistry,
  shutdownEmbeddings,
  shutdownReindex,
  wss,
  httpServer,
  stopLlamaCpp,
  disposeEmbeddings,
  store,
  closeAgents = async () => {},
}) {
  let shuttingDown = false;

  return async function gracefulShutdown() {
    if (shuttingDown) process.exit(130);
    shuttingDown = true;
    markShuttingDown();

    watchdog.stop();
    dedup.stop();
    pruner.stop();
    logPruner.stop();
    redactionMapPruner.stop();
    runPruner.stop();
    interruptPruner.stop();
    await scheduler.stop();
    apiRoutes?.dispose?.();
    await Promise.race([
      Promise.allSettled([codegraphBoot, docgraphBoot].filter(Boolean)),
      new Promise(resolve => setTimeout(resolve, 500)),
    ]);
    await watcherRegistry.stopAll().catch(() => {});
    stopCodegraphExtractors();
    stopDocgraphExtractors();

    await shutdownEmbeddings(1500);
    await shutdownReindex?.(1500);

    for (const client of wss.clients) client.terminate();
    await new Promise(resolve => wss.close(resolve));

    httpServer.closeAllConnections?.();
    await new Promise(resolve => httpServer.close(resolve));

    await stopLlamaCpp().catch(() => {});

    await disposeEmbeddings();

    await closeAgents();

    await store.close?.();

    await new Promise(resolve => logger.end(resolve));

    const forceExit = setTimeout(() => {
      process.exitCode = 0;
      process.exit(0);
    }, 750);
    forceExit.unref();
  };
}
