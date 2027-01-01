import logger from "./logger.js";

export function createFatalHandler({ breaker, isShuttingDown, log = logger, exit = (code) => process.exit(code) }) {
  return (label, err) => {
    if (isShuttingDown()) {
      console.error(`${label} (during shutdown):`, err);
      return;
    }
    log.error(`${label}:`, err);
    if (breaker.record()) {
      log.error("PROC-01: too many fatal errors in a short window — exiting for a clean restart.");
      exit(1);
    }
  };
}
