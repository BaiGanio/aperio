import logger from "../helpers/logger.js";
import { sessionRetentionMs } from "../helpers/sessionRetention.js";

const ONE_HOUR_MS = 60 * 60 * 1000;

export function createInterruptPruner({ store } = {}) {
  if (typeof store?.failLostAgentInterrupts !== "function") return { stop: () => {} };

  async function run() {
    const now = Date.now();
    const before = ms => new Date(now - ms).toISOString();
    try {
      await store.expireAgentInterrupts(before(0));
      const lost = await store.failLostAgentInterrupts(before(ONE_HOUR_MS));
      for (const { id, tool_name } of lost) {
        logger.warn(`[interrupt-prune] ${tool_name} (${id}) started but never reported its end: the result is unknown. Saved as failed, and it does not run again.`);
      }
      const removed = await store.pruneAgentInterrupts(before(sessionRetentionMs()));
      if (removed > 0) logger.info(`[interrupt-prune] removed ${removed} old approval(s)`);
    } catch (err) {
      logger.error("[interrupt-prune] error:", err);
    }
  }

  run();
  const timer = setInterval(run, ONE_HOUR_MS);
  timer.unref?.();

  return { stop: () => clearInterval(timer) };
}
