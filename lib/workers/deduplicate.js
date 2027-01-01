import logger from "../helpers/logger.js";

const DEDUP_INTERVAL_MS = 10 * 60 * 1000;
const INITIAL_DELAY_MS  = 30_000;

export function deduplicateMemories(callTool, fingerprint = async () => null) {
  let lastChecked = null;

  async function currentFingerprint() {
    try {
      return await fingerprint();
    } catch (err) {
      logger.debug(`[dedup] could not see if the memories changed: ${err.message}`);
      return null;
    }
  }

  async function runDeduplication() {
    const current = await currentFingerprint();
    if (current !== null && current === lastChecked) return;
    try {
      const r = await callTool("deduplicate_memories", { threshold: 0.97, dry_run: true });
      if (!r.startsWith("❌")) lastChecked = current;
      if (r.split("\n").filter(l => l.trim()).length > 1) logger.info(`🧹 Deduplication of memories:\n${r}`);
    } catch (err) {
      logger.warn("deduplication run failed:", err.message);
    }
  }

  let intervalId = null;
  const initialId = setTimeout(() => {
    runDeduplication();
    intervalId = setInterval(runDeduplication, DEDUP_INTERVAL_MS);
  }, INITIAL_DELAY_MS);

  return {
    stop() {
      clearTimeout(initialId);
      if (intervalId) clearInterval(intervalId);
    },
  };
}
