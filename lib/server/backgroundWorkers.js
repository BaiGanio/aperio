import { configOn } from "../../lib/config.js";
import logger from "../helpers/logger.js";
import { resolve } from "path";

export async function createBackgroundWorkers({ providerName, callTool, store, runtimeRoot }) {
  const { isLocalProvider } = await import("../providers/index.js");
  const { deduplicateMemories } = await import("../workers/deduplicate.js");
  const { createSessionPruner } = await import("../workers/session-prune.js");
  const { createAgentRunPruner } = await import("../workers/agent-run-prune.js");
  const { createLlamaLogPruner } = await import("../workers/llamacpp-log-prune.js");
  const { createRedactionMapPruner } = await import("../workers/redaction-map-prune.js");
  const { createInterruptPruner } = await import("../workers/interrupt-prune.js");
  const { createArtifactStore } = await import("../context/artifactStore.js");

  const memoryWorkersEnabled =
    isLocalProvider(providerName) || configOn("APERIO_CLOUD_MEMORY_WORKERS");
  if (!memoryWorkersEnabled) {
    logger.info(`[privacy] memory dedup worker disabled on cloud provider "${providerName}" (set APERIO_CLOUD_MEMORY_WORKERS=1 to override)`);
  }
  const noopWorker = { stop() {} };
  const dedup = memoryWorkersEnabled ? deduplicateMemories(callTool) : noopWorker;
  const pruner    = createSessionPruner();
  const logPruner = createLlamaLogPruner();
  const redactionMapPruner = createRedactionMapPruner();
  const runPruner = createAgentRunPruner({
    store,
    artifactStore: createArtifactStore({ rootDir: resolve(runtimeRoot, "var", "agent-artifacts") }),
  });

  const interruptPruner = createInterruptPruner({ store });

  return { dedup, pruner, logPruner, redactionMapPruner, runPruner, interruptPruner };
}
