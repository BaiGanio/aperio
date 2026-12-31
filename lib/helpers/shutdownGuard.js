import logger from "./logger.js";
import { configNumber, configText } from "../config.js";
import { signalGroup } from "./processGroup.js";

export function idleShutdownEnabled({ local }) {
  const mode = configText("IDLE_SHUTDOWN").toLowerCase();
  return mode === "on" || (mode === "auto" && local);
}

const MAX_TIMER_MS = 2 ** 31 - 1;

export const idleTimeoutMs = () => Math.min(configNumber("IDLE_TIMEOUT_SECONDS") * 1000, MAX_TIMER_MS);

const killPid = (pid) => signalGroup(pid, "SIGTERM");

export function createWatchdog({
  enabled = true,
  getPid = () => null,
  timeoutMs = idleTimeoutMs(),
  httpServer,
  wss,
  isBusy = () => false,
  hasLiveClients = () => false,
  _killPid = killPid,
  _stopLlama = null,
  _exit = () => process.kill(process.pid, "SIGTERM"),
  _markShuttingDown = () => {},
} = {}) {
  let timer = null;

  async function onIdle(reason = `No heartbeat for ${timeoutMs / 1000} s`, { force = false } = {}) {
    if (!force) {
      const veto = isBusy()          ? "a turn is still active"
                 : hasLiveClients()  ? "a browser is still connected"
                 : null;
      if (veto) {
        logger.warn(`\n💤 ${reason}, but ${veto} — deferring shutdown`);
        arm();
        return;
      }
    }
    logger.warn(`\n💤 ${reason} — shutting down…`);

    try { _markShuttingDown(); } catch { /* best-effort */ }

    await new Promise(resolve => {
      if (!wss) return resolve();
      for (const client of wss.clients) client.terminate();
      wss.close(resolve);
    });

    await new Promise(resolve => {
      if (!httpServer) return resolve();
      httpServer.closeAllConnections?.();
      httpServer.close(resolve);
    });

    if (_stopLlama) {
      await _stopLlama();
    } else {
      const pid = getPid();
      if (pid) {
        logger.info("🦙 Stopping llama-server…");
        await _killPid(pid);
        logger.warn("✅ llama-server stopped.");
      }
    }

    logger.warn("👋 Server exiting.");
    _exit();
  }

  function arm() {
    clearTimeout(timer);
    if (!enabled) return;
    timer = setTimeout(onIdle, timeoutMs);
  }

  function heartbeat() { if (enabled) arm(); }
  function stop()      { clearTimeout(timer); timer = null; }
  function quit()      { clearTimeout(timer); return onIdle("Quit requested", { force: true }); }

  if (enabled) {
    logger.warn(`💤 Idle shutdown armed on first connection (timeout: ${timeoutMs / 1000} s after the browser tab closes)`);
  }

  return { heartbeat, stop, quit };
}
