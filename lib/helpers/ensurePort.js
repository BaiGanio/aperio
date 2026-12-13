// lib/helpers/ensurePort.js
//
// Checks whether `port` is already bound. If it is, the occupying process is
// killed (SIGKILL) and we wait up to MAX_WAIT_MS for the port to free before
// throwing. This mirrors the pattern used by ensureLlamaCpp() so it can be
// called the same way in server.js:
//
//   await ensurePort(PORT);
//
import { createServer } from "net";
import { execSync }     from "child_process";
import logger from "./logger.js";

const MAX_WAIT_MS = 8_000;
// A self-restart respawn (APERIO_RESTART=1) waits for its still-draining parent
// to release the port instead of killing it, so it needs a longer grace window:
// the parent's graceful shutdown has a 10 s force-exit safety net.
const RESTART_WAIT_MS = 15_000;
const POLL_MS     = 300;

export function isEphemeralPort(port) {
  return port === 0 || (typeof port === "string" && port.trim() === "0");
}

function commandOutput(command) {
  return execSync(command, { encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] });
}

function posixListenerPids(port) {
  try {
    return [...new Set(commandOutput(`lsof -ti tcp:${port} -sTCP:LISTEN`).match(/\d+/g) ?? [])];
  } catch (err) {
    if (err.status === 1) return [];
    const out = commandOutput(`ss -Hltnp "sport = :${port}"`);
    return [...new Set([...out.matchAll(/pid=(\d+)/g)].map((match) => match[1]))];
  }
}

function pidsOnPort(port) {
  try {
    if (process.platform !== "win32") return posixListenerPids(port);
    const out = commandOutput(`netstat -ano | findstr /R ":${port}.*LISTENING"`);
    return [...new Set(out.trim().split(/\r?\n/).map((line) => line.trim().split(/\s+/).pop()).filter(Boolean))];
  } catch {
    return [];
  }
}

/**
 * Kill every PID in the list. On POSIX we use SIGKILL directly; on Windows
 * we call `taskkill /F`.
 */
function killPids(pids) {
  for (const pid of pids) {
    try {
      if (process.platform === "win32") {
        execSync(`taskkill /F /PID ${pid}`, { stdio: "ignore" });
      } else {
        process.kill(Number(pid), "SIGKILL");
      }
      logger.warn(`⚡ Killed PID ${pid} occupying port`);
    } catch (e) {
      // Process may have already exited — not an error worth surfacing.
      logger.warn(`⚠️  Could not kill PID ${pid}: ${e.message}`);
    }
  }
}

/**
 * Quick probe: attempt to bind `port` on localhost.
 * Resolves `true` when the port is free, `false` when it's taken.
 */
function isPortFree(port) {
  return new Promise(resolve => {
    const srv = createServer();
    srv.once("error", () => resolve(false));
    srv.once("listening", () => srv.close(() => resolve(true)));
    srv.listen(port, "127.0.0.1");
  });
}

async function waitUntilFree(port, waitMs) {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, POLL_MS));
    if (await isPortFree(port)) {
      logger.info(`✅ Port ${port} is now free`);
      return true;
    }
  }
  return false;
}

export async function ensurePort(port, { wait = false } = {}) {
  if (isEphemeralPort(port)) {
    logger.info("✅ Port 0 requested — the OS will assign an available port");
    return;
  }

  port = Number(port);

  if (await isPortFree(port)) {
    logger.info(`✅ Port ${port} is free`);
    return;
  }

  if (wait) {
    logger.info(`⏳ Port ${port} still held by the previous process — waiting for it to drain…`);
    if (await waitUntilFree(port, RESTART_WAIT_MS)) return;
    throw new Error(
      `Port ${port} still occupied ${RESTART_WAIT_MS / 1000} s after restart — ` +
      "previous process did not exit cleanly."
    );
  }

  logger.warn(`⚠️  Port ${port} is in use — looking for the occupying process…`);

  const pids = pidsOnPort(port);
  if (pids.length) {
    logger.warn(`🔪 Killing PID(s): ${pids.join(", ")}`);
    killPids(pids);
  } else {
    logger.warn("⚠️  Could not identify occupying PID — waiting for port to free on its own…");
  }

  if (await waitUntilFree(port, MAX_WAIT_MS)) return;

  throw new Error(
    `Port ${port} is still occupied after ${MAX_WAIT_MS / 1000} s. ` +
    "Free it manually and restart."
  );
}
