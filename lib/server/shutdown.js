import logger from "../helpers/logger.js";
import { runStep } from "./cleanup.js";
import { stopExtractorPool as stopCodegraphExtractors } from "../codegraph/indexer.js";
import { stopExtractorPool as stopDocgraphExtractors } from "../docgraph/indexer.js";

const DEADLINE_MS = 10_000;
const LAST_CLOSE_MS = 3000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
  let storeClosed = null;
  const closeStore = () => (storeClosed ??= runStep("database", () => store.close?.()));

  async function exitAtDeadline() {
    logger.warn(`[shutdown] not finished after ${DEADLINE_MS / 1000} s — closing the database and exiting`);
    await Promise.race([closeStore(), wait(LAST_CLOSE_MS)]);
    process.exit(0);
  }

  return async function gracefulShutdown() {
    if (shuttingDown) process.exit(130);
    shuttingDown = true;
    const deadline = setTimeout(exitAtDeadline, DEADLINE_MS);
    markShuttingDown();

    const timers = { watchdog, dedup, pruner, logPruner, redactionMapPruner, runPruner, interruptPruner, scheduler };
    for (const [name, worker] of Object.entries(timers)) await runStep(name, () => worker.stop());
    await runStep("routes", () => apiRoutes?.dispose?.());
    await runStep("first index", () => Promise.race([
      Promise.allSettled([codegraphBoot, docgraphBoot].filter(Boolean)),
      wait(500),
    ]));
    await runStep("folder watchers", () => watcherRegistry.stopAll());
    await runStep("code index", stopCodegraphExtractors);
    await runStep("document index", stopDocgraphExtractors);
    await runStep("embedding queue", () => shutdownEmbeddings(1500));
    await runStep("reindex", () => shutdownReindex?.(1500));
    await runStep("chat connections", () => {
      for (const client of wss.clients) client.terminate();
      return new Promise(resolve => wss.close(resolve));
    });
    await runStep("web server", () => {
      httpServer.closeAllConnections?.();
      return new Promise(resolve => httpServer.close(resolve));
    });
    await runStep("llama-server", () => stopLlamaCpp());
    await runStep("embeddings", () => disposeEmbeddings());
    await runStep("agents", () => closeAgents());
    await closeStore();
    clearTimeout(deadline);

    await new Promise(resolve => logger.end(resolve));

    const forceExit = setTimeout(() => {
      process.exitCode = 0;
      process.exit(0);
    }, 750);
    forceExit.unref();
  };
}
