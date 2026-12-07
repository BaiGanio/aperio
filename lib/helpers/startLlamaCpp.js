// lib/helpers/startLlamaCpp.js
//
// llama.cpp equivalent of startOllama.js. llama-server's router mode
// (--models-preset) replaces Ollama's one-model-per-process model: both the
// main chat model and the VLM bridge model are entries in a single preset,
// loaded/swapped by the router as requests name them.
//
// This is the orchestration entry point (ensureLlamaCpp) plus the process/PID/
// state-file lifecycle it depends on. The pure preset/sizing/VLM-fit logic and
// the per-session log tee live in lib/helpers/llamacpp/*; this file re-exports
// their public surface so existing imports of "./helpers/startLlamaCpp.js"
// keep working unchanged.
import { spawn, execFileSync } from "child_process";
import { writeFileSync, readFileSync, existsSync, mkdirSync, openSync, closeSync, unlinkSync } from "fs";
import { resolve } from "path";
import { createHash } from "crypto";
import logger from "./logger.js";
import { resolvePerfProfile, factsForHf, DEFAULT_LOCAL_MODEL } from "../providers/index.js";
import { resolveModelCacheDir } from "./modelCache.js";
import { resolveLlamaCppCommand } from "./llamacppBinary.js";
import { findCachedGguf } from "./ggufModelFacts.js";
import { LLAMACPP_PORT, LLAMACPP_BASE_URL, MAX_WAIT_MS, KILL_TIMEOUT_MS, STATE_FILE, POLL_MS, PRESET_DIR, PRESET_PATH, SERVER_LOG_PATH } from "./llamacpp/constants.js";
import { LLAMACPP_MAIN_ALIAS, LLAMACPP_VLM_ALIAS } from "./llamacppAliases.js";
import { modelCapabilities } from "../providers/model-capabilities.js";
import { serveCtxFor } from "./llamacpp/sizing.js";
import { buildModelsPreset, buildVisionOnlyPreset, defaultMainModelHf } from "./llamacpp/preset.js";
import { vlmPresetMode } from "./llamacpp/vlm.js";
import { fetchServerModels, presetsModels, shouldStartOffline } from "./llamacpp/models.js";

export {
  getLoadedModels,
  presetModelIds,
  shouldStartOffline,
} from "./llamacpp/models.js";
export {
  buildModelsPreset,
  collectExtraLlamaCppModels,
} from "./llamacpp/preset.js";
export {
  mainPlusVlmFit,
  vlmPresetMode,
} from "./llamacpp/vlm.js";
export {
  beginSessionLog,
  endSessionLog,
  appendSessionLog,
  pumpServerLogTee,
  pruneServerLogs,
  deleteServerLog,
} from "./llamacpp/sessionLog.js";

async function isLlamaCppUp() {
  try {
    const r = await fetch(`${LLAMACPP_BASE_URL}/health`, { signal: AbortSignal.timeout(1000) });
    return r.ok;
  } catch { return false; }
}

let llamaCppProc = null;

// WS4 idle-unload: true only while the CURRENTLY RUNNING engine is the
// on-demand vision-only preset ensureVisionEngine spawns for a cloud
// text-only provider — never the user's own configured LLAMACPP_MODEL. Set at
// ensureLlamaCppRun's two success points (fresh spawn and "already running,
// matching preset") when _buildPreset is buildVisionOnlyPreset; cleared the
// moment a normal main-preset boot succeeds (the persistent engine has taken
// the port back) or the engine is stopped. Gates scheduleVisionIdleUnload so
// it can never fire against a main engine that happens to reuse the same PID.
let visionOnlyEngineActive = false;
let visionIdleUnloadTimer = null;

function cancelVisionIdleUnload() {
  clearTimeout(visionIdleUnloadTimer);
  visionIdleUnloadTimer = null;
}

// Rearms on every ensureVisionEngine call (including its no-op fast paths) —
// each is evidence the bridge was just used, so the idle clock restarts.
// A no-op call against the user's own main+vision engine never reaches here:
// visionOnlyEngineActive stays false unless OUR spawn (or a matching-preset
// reconcile) set it, so this is inert for that case.
//
// _kill/_findPid are the same injectables ensureVisionEngine already receives
// (and defaults to the real killByPid/findLlamaCppPidOnPort in production) —
// threaded through here so a test can observe the auto-stop without touching
// a real process, never to change production behaviour.
function scheduleVisionIdleUnload(_kill, _findPid) {
  cancelVisionIdleUnload();
  if (!visionOnlyEngineActive) return;
  const ms = Number(process.env.LLAMACPP_VLM_IDLE_UNLOAD_MS) || 600_000;
  visionIdleUnloadTimer = setTimeout(async () => {
    if (!visionOnlyEngineActive) return; // superseded by a main-preset boot meanwhile
    logger.info(`🦙 On-demand vision bridge idle for ${Math.round(ms / 1000)}s — stopping it (restarts automatically on the next image turn).`);
    await stopLlamaCpp(_kill, _findPid);
  }, ms);
  visionIdleUnloadTimer.unref?.(); // never keep the process alive for this alone
}

// Aperio's configured llama.cpp port is dedicated to its local engine. If a
// previous Aperio process died before writing/clearing state.json, recover the
// listener so the next boot can reconcile and own it instead of silently
// attaching to a stale model/cache configuration.
function findLlamaCppPidOnPort() {
  if (process.env.NODE_ENV === "test") return null;
  if (process.platform === "win32") {
    try {
      const out = execFileSync("netstat", ["-ano", "-p", "tcp"], {
        encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
      });
      const port = `:${LLAMACPP_PORT}`;
      for (const line of out.split("\n")) {
        if (!line.includes(port) || !/LISTENING/i.test(line)) continue;
        const pid = Number(line.trim().split(/\s+/).at(-1));
        if (Number.isInteger(pid) && pid > 0) return pid;
      }
    } catch { /* netstat unavailable */ }
    return null;
  }
  try {
    const out = execFileSync("lsof", ["-tiTCP:" + LLAMACPP_PORT, "-sTCP:LISTEN"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    });
    const pid = Number(out.trim().split(/\s+/)[0]);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch { return null; }
}

// PID of the llama-server child THIS process spawned, or null if we haven't
// spawned one (either not started yet, or we attached to one already running
// that we don't own — see the "already running" branch below).
export function getLlamaCppPid() {
  return llamaCppProc?.pid ?? null;
}

// `_spawn` is injectable (default: the real child_process.spawn) so tests never
// risk launching a real llama-server — unlike startOllama.js's ensureOllama(),
// which gets away with mock.method() because Ollama usually isn't installed on
// CI/dev machines, llama-server IS (it's the whole point of this module), so a
// missed mock would silently spawn a real background server during `npm test`.

// ── State helpers ──────────────────────────────────────────────────────────
// Track the spawned PID and last-known preset hash on disk so ensureLlamaCpp
// can reconcile a stale running server (model changed in .env) without asking
// the user to manually kill processes.

function hashPreset(preset) {
  return createHash("sha256").update(preset).digest("hex");
}

function readState() {
  try {
    if (!existsSync(STATE_FILE)) return null;
    const raw = readFileSync(STATE_FILE, "utf-8");
    const s = JSON.parse(raw);
    // pid is either a real PID we spawned, or null (server is up but not
    // ours to manage — see the "already running" branch in ensureLlamaCpp).
    if ((typeof s?.pid === "number" || s?.pid === null) && typeof s?.hash === "string" && s.hash.length === 64) return s;
    return null;
  } catch { return null; }
}

function writeState(pid, preset) {
  try {
    mkdirSync(PRESET_DIR, { recursive: true });
    writeFileSync(STATE_FILE, JSON.stringify({ pid, hash: hashPreset(preset), at: Date.now() }));
  } catch { /* best-effort */ }
}

function clearState() {
  try { if (existsSync(STATE_FILE)) writeFileSync(STATE_FILE, "{}"); } catch { /* best-effort */ }
}

// Signal an ENTIRE process group (negative PID) rather than a lone PID.
//
// llama-server in --models-preset (router) mode is a supervisor: it binds our
// port but spawns a separate child worker process per served model (on its own
// random port) that actually loads the weights and holds them resident — 3+ GB
// for a small model, ~7 GB for the VLM. We spawn the router `detached`, so it's
// a process-group leader (PGID == its PID) and the worker(s) it forks share
// that group. Signaling only the router PID orphans those workers — each keeps
// its model in RAM — so across model-change restarts they accumulate, exhaust
// memory, and push the machine into swap, which is exactly the "every restart
// gets slower" symptom. A group signal reaches the router and every worker at
// once (the PGID persists even after the leader dies, so a lingering worker is
// still reachable). Falls back to the single PID when group signaling isn't
// available. An already-gone target is a successful teardown.
function signalGroup(pid, sig) {
  try { process.kill(-pid, sig); return true; }
  catch (e) {
    if (e.code === "ESRCH") return true; // whole group already gone
    // EPERM / EINVAL / not-a-group-leader → best-effort single-PID signal.
    try { process.kill(pid, sig); return true; }
    catch (e2) { return e2.code !== "ESRCH"; }
  }
}

// Kill the process group led by `pid` (router + its model workers), with a
// brief grace period. Returns true if the leader is confirmed gone.
export async function killByPid(pid) {
  if (!pid || pid <= 0) return false;
  if (!signalGroup(pid, "SIGTERM")) return false; // signal failed
  // Wait up to KILL_TIMEOUT_MS for the leader to exit
  const deadline = Date.now() + KILL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try { process.kill(pid, 0); } catch { break; } // ESRCH → leader gone
    await new Promise(r => setTimeout(r, 200));
  }
  // Final SIGKILL sweep of the whole group — catches a leader still hung on
  // SIGTERM AND any worker that outlived it.
  signalGroup(pid, "SIGKILL");
  await new Promise(r => setTimeout(r, 500));
  try { process.kill(pid, 0); return false; } catch { return true; }
}

// Stop the llama-server dedicated to Aperio's configured local-engine port.
// The PID is either the child we spawned or a listener adopted after a prior
// process lost state.json. killByPid tears down the complete process group so
// router workers cannot remain resident after the parent exits.
function isLlamaServerPid(pid) {
  if (!pid || pid <= 0) return false;
  if (process.env.NODE_ENV === "test") return true;
  if (process.platform === "win32") {
    // ps/-o command= don't exist on Windows; the Unix branch would always throw
    // and reject a genuine llama-server, leaving a rediscovered listener treated
    // as unmanaged. tasklist reports the image name (llama-server.exe) as the
    // first CSV field for the queried PID.
    try {
      const out = execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], {
        encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      // "llama-server.exe","1234","Console","1","123,456 K"
      const image = out.split("\n")[0]?.match(/^"([^"]*)"/)?.[1] ?? "";
      return /(?:^|[\\/])?llama-server(?:\.exe)?$/i.test(image);
    } catch { return false; }
  }
  try {
    const command = execFileSync("ps", ["-p", String(pid), "-o", "command="], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (/(?:^|[\\/\s])llama-server(?:$|[\s])/i.test(command)) return true;
  } catch { /* macOS privacy controls can deny ps for another process */ }

  // On macOS, `ps` may be denied even when the process is the listener we
  // need to reconcile. lsof still exposes the executable path for the port
  // owner, so use that as a read-only ownership fallback.
  try {
    const out = execFileSync("lsof", ["-a", "-p", String(pid), "-d", "txt", "-Fn"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    });
    return out.split(/\r?\n/)
      .filter(line => line.startsWith("n"))
      .some(line => /(?:^|[\\/])llama-server(?:$|\.exe$)/i.test(line.slice(1)));
  } catch { return false; }
}


async function waitPortFree() {
  const deadline = Date.now() + KILL_TIMEOUT_MS;
  while (await isLlamaCppUp()) {
    if (Date.now() >= deadline) return false;
    await new Promise(r => setTimeout(r, POLL_MS));
  }
  return true;
}

export async function stopLlamaCpp(_kill = killByPid, _findPid = findLlamaCppPidOnPort) {
  const pid = getLlamaCppPid() ?? _findPid();
  if (!pid) return false;
  cancelVisionIdleUnload();
  visionOnlyEngineActive = false;
  logger.info(`🦙 Stopping llama-server on port ${LLAMACPP_PORT} (PID ${pid})…`);
  const killed = await _kill(pid);
  if (!killed) {
    logger.error(`🦙 Failed to stop llama-server (PID ${pid}); its model worker group may still be resident. Kill it manually: kill -9 -${pid}`);
    return false;
  }
  if (!(await waitPortFree())) {
    logger.error(`🦙 llama-server (PID ${pid}) was signalled but port ${LLAMACPP_PORT} still answers. Check it: lsof -iTCP:${LLAMACPP_PORT} -sTCP:LISTEN`);
    return false;
  }
  clearState();
  llamaCppProc = null;
  try { if (existsSync(SERVER_LOG_PATH)) unlinkSync(SERVER_LOG_PATH); } catch {}
  logger.warn("✅ llama-server stopped.");
  return true;
}

// ── Public ─────────────────────────────────────────────────────────────────
// A serialized startup queue — every call chains after whichever run is
// currently in flight, rather than sharing one call's promise. Two callers
// can race here for real: e.g. two DeepSeek sessions each submit a first
// image at once while llama-server is still cold (ensureVisionEngine →
// ensureLlamaCpp for both), or a DeepSeek image bridge cold-starting the
// vision-only preset while a local wiki refresh concurrently calls the
// normal ensureLlamaCpp() for the main+VLM preset. Without serializing, both
// can pass the "not up yet" health check and spawn competing llama-server
// processes on the same port — the loser's PID can clobber the module-global
// llamaCppProc, leaving the winner untracked and unreapable. A single shared
// promise (an earlier version of this) fixed that but broke the
// mixed-preset case: the second caller would silently inherit the first
// caller's DIFFERENT preset result instead of getting its own. Chaining
// instead means every call actually runs its own ensureLlamaCppRun once its
// turn in the queue arrives — that pass's own preset-hash reconciliation
// (below) detects a mismatch against whatever the previous call left running
// and restarts with the correct preset — while never running two spawn
// attempts concurrently. The extra liveness round trip for two genuinely
// identical concurrent intents is cheap (ensureLlamaCppRun's own fast path).
let startupQueue = Promise.resolve();

// `_buildPreset` is injectable so ensureVisionEngine (below) can drive this
// exact spawn/reconcile/health-poll path against a vision-only preset instead
// of the normal main(+VLM) one, without duplicating the ~200-line body.
export async function ensureLlamaCpp(_spawn = spawn, _kill = killByPid, _findPid = findLlamaCppPidOnPort, _isOwnedPid = isLlamaServerPid, _buildPreset = buildModelsPreset) {
  const run = startupQueue.then(() => ensureLlamaCppRun(_spawn, _kill, _findPid, _isOwnedPid, _buildPreset));
  // Keep the queue itself always-resolving so one caller's rejection (e.g.
  // "did not start within 30s") never permanently blocks the next caller in
  // line — `run` still rejects for THIS caller, who sees the real error.
  startupQueue = run.catch(() => {});
  return run;
}

function publishCtx(n) {
  process.env.LLAMACPP_SERVE_CTX = String(n);
  const budget = Math.max(1, Math.min(Math.floor(n * 0.92), n - 512));
  const current = parseInt(process.env.LLAMACPP_CTX, 10);
  if (!(current > 0) || current > budget) process.env.LLAMACPP_CTX = String(budget);
}

async function readServedCtx() {
  try {
    const r = await fetch(`${LLAMACPP_BASE_URL}/props?model=${LLAMACPP_MAIN_ALIAS}`, { signal: AbortSignal.timeout(MAX_WAIT_MS) });
    if (!r.ok) return null;
    const props = await r.json();
    const n = props?.default_generation_settings?.n_ctx ?? props?.n_ctx;
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch { return null; }
}

async function adoptServedCtx(preset, mainModel) {
  if (!presetsModels(preset).includes(LLAMACPP_MAIN_ALIAS)) return;
  const requested = Number(process.env.LLAMACPP_SERVE_CTX);
  if (!findCachedGguf(mainModel, resolveModelCacheDir())) {
    logger.warn(`🦙 ${mainModel} is not cached yet — the context budget uses the requested ${requested} tokens until the next start reads the served n_ctx`);
    return;
  }
  const served = await readServedCtx();
  if (served === null) {
    logger.warn(`🦙 Could not read n_ctx from ${LLAMACPP_BASE_URL}/props — the context budget uses the requested ${requested} tokens`);
    return;
  }
  if (served !== requested) logger.warn(`🦙 llama-server serves n_ctx ${served}, asked for ${requested}; the budget uses ${served}`);
  publishCtx(served);
  logger.info(`🦙 Context window: ${process.env.LLAMACPP_SERVE_CTX} tokens served, budget ${process.env.LLAMACPP_CTX}`);
}

async function ensureLlamaCppRun(_spawn, _kill, _findPid, _isOwnedPid, _buildPreset) {
  const profile   = resolvePerfProfile(process.env);
  const runtimeHardware = { modelCacheDir: resolveModelCacheDir() };
  const mainModel = process.env.LLAMACPP_MODEL || defaultMainModelHf(process.env, runtimeHardware, profile);
  publishCtx(serveCtxFor(mainModel, process.env, runtimeHardware, profile));
  logger.info(`🦙 Context: asking for ${process.env.LLAMACPP_SERVE_CTX} tokens for ${mainModel} (LLAMACPP_SERVE_CTX capped by the model maximum)`);

  const preset = await _buildPreset(process.env, runtimeHardware);
  if (_buildPreset === buildModelsPreset) {
    const vlmModel = DEFAULT_LOCAL_MODEL;
    logger.info(`🦙 VLM: ${vlmPresetMode(mainModel, vlmModel, process.env, runtimeHardware, profile)}`);
  }
  mkdirSync(PRESET_DIR, { recursive: true });
  writeFileSync(PRESET_PATH, preset);

  if (await isLlamaCppUp()) {
    const stored  = readState();
    const portPid = _findPid();
    if (!stored && !portPid) llamaCppProc = null;
    const statePidMismatch = Boolean(stored?.pid && portPid && portPid !== stored.pid);
    const discoveredPid = llamaCppProc?.pid ?? portPid ?? stored?.pid;
    if (portPid && portPid !== stored?.pid && _isOwnedPid(portPid)) {
      llamaCppProc = { pid: portPid };
      writeState(portPid, preset);
    }
    if (!stored?.pid && discoveredPid && _isOwnedPid(discoveredPid)) {
      llamaCppProc = { pid: discoveredPid };
    }
    const currentHash = hashPreset(preset);

    if (stored && stored.hash === currentHash && !statePidMismatch) {
      if (stored.pid) {
        try { process.kill(stored.pid, 0); } // ESRCH if dead — fall through
        catch {}
      }
      if (stored.hash === currentHash) {
        const serverModels = await fetchServerModels();
        const expectedModels = presetsModels(preset);
        const missing = expectedModels.filter(m => !serverModels?.includes(m));
        if (missing.length === 0) {
          logger.info("🦙 llama-server already running with matching preset — nothing to do");
          visionOnlyEngineActive = _buildPreset === buildVisionOnlyPreset;
          await adoptServedCtx(preset, mainModel);
          return;
        }
        logger.warn(`🦙 llama-server has a stale model set — preset expects ${missing.join(", ")} but the running server doesn't know them. Restarting…`);
      }
    }

    const killPid = llamaCppProc?.pid ?? portPid ?? stored?.pid ?? discoveredPid;
    const serverUp = await isLlamaCppUp();
    if (killPid) {
      if (!(_isOwnedPid(killPid) || killPid === llamaCppProc?.pid)) {
        logger.error(`🦙 Refusing to kill PID ${killPid}: state.json does not identify it as llama-server. Stop it manually if needed.`);
        return false;
      }
      const killed = await _kill(killPid);
      if (killed) {
        logger.info("🦙 Stopped stale llama-server, restarting with updated preset…");
        clearState();
        if (await isLlamaCppUp()) {
          logger.warn("🦙 Port still in use after kill — another server may be holding the port. Waiting…");
          await new Promise(r => setTimeout(r, 2000));
        }
      } else {
        const message = `llama-server is running with a stale preset but could not be killed (PID ${killPid}). Stop it manually and restart Aperio: kill ${killPid}`;
        logger.error(`🦙 ${message}`);
        return false;
      }
    } else if (serverUp) {
      const expectedModels = presetsModels(preset);
      const message = `A llama-server is already running on port ${LLAMACPP_PORT} but Aperio cannot manage it (no stored PID, likely from another user or session). Expected model(s): ${expectedModels.join(", ")}. Stop the existing server manually and restart Aperio.`;
      logger.error(`🦙 ${message}`);
      writeState(null, preset);
      return false;
    }
  }

  process.env.LLAMA_CACHE ??= resolve(resolveModelCacheDir());
  mkdirSync(process.env.LLAMA_CACHE, { recursive: true });

  let logFd = null;
  let stdio = "ignore";
  try {
    try { if (existsSync(SERVER_LOG_PATH)) unlinkSync(SERVER_LOG_PATH); } catch {}
    logFd = openSync(SERVER_LOG_PATH, "w");
    stdio = ["ignore", logFd, logFd];
  } catch (e) { logger.warn(`🦙 Could not open llama-server log at ${SERVER_LOG_PATH} (${e.message}) — server output will be discarded`); }
  const offline = shouldStartOffline(preset, process.env.LLAMA_CACHE);
  if (offline) logger.info("🦙 All preset models cached — starting llama-server offline (no update checks; set LLAMACPP_CHECK_UPDATES=on to pull upstream re-uploads)");
  logger.info(`🦙 Starting llama-server in background… (preset=${PRESET_PATH}, log=${logFd !== null ? SERVER_LOG_PATH : "discarded"}, LLAMACPP_SERVE_CTX=${process.env.LLAMACPP_SERVE_CTX}, LLAMACPP_CTX=${process.env.LLAMACPP_CTX})`);
  const priorStatePid = readState()?.pid;
  llamaCppProc = _spawn(resolveLlamaCppCommand(), [
    "--models-preset", PRESET_PATH,
    "--jinja",
    "--host", "127.0.0.1",
    "--port", LLAMACPP_PORT,
    ...(offline ? ["--offline"] : []),
  ], {
    detached: true,
    stdio,
  });
  if (logFd !== null) { try { closeSync(logFd); } catch {} }
  llamaCppProc.on("error", () => {});
  llamaCppProc.unref();

  const deadline = Date.now() + MAX_WAIT_MS;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, POLL_MS));
    if (await isLlamaCppUp()) {
      logger.info("✅ llama-server ready");
      if (priorStatePid && priorStatePid !== llamaCppProc.pid) {
        if (_isOwnedPid(priorStatePid)) {
          const reaped = await _kill(priorStatePid);
          if (reaped) logger.warn(`🦙 Reaped a stale llama-server process group (PID ${priorStatePid}) that state.json still referenced, before recording the new engine.`);
        } else {
          logger.warn(`🦙 Did not reap stale PID ${priorStatePid}: state.json no longer identifies it as llama-server.`);
        }
      }
      writeState(llamaCppProc.pid, preset);
      visionOnlyEngineActive = _buildPreset === buildVisionOnlyPreset;
      await adoptServedCtx(preset, mainModel);
      return;
    }
  }
  throw new Error("llama-server did not start within 30 s — is it installed?");
}

// WS4: on-demand local vision for a cloud text-only provider (DeepSeek today —
// see deepseek.js). server.js only boots llama-server for AI_PROVIDER=llamacpp,
// so a cloud install's image upload previously fetched 127.0.0.1:8080 with
// nothing listening and silently degraded to a text label — this starts the
// engine the first time a turn actually needs it.
//
// Already up AND genuinely serving a usable vision route → no-op. That route
// is either the bridge alias itself (a running main+VLM preset always
// includes aperio-vlm, or a prior ensureVisionEngine call), or a native-vision
// main-only preset that already serves images under aperio-main (see
// mainAliasEligible in mcp/tools/image.js — the same condition, checked here
// too so a live native-vision main engine — e.g. mid-round-table, or after a
// runtime provider switch — is never torn down just to load the smaller
// vision-only preset). Reconciling (restarting) either of those would
// interrupt any concurrent local turn and, once restarted to the vision-only
// preset, leave a subsequent switch back to llamacpp passing /health but
// failing model requests. A healthy /health does not by itself mean either
// route exists, though — an unmanaged process or a stale preset can be "up"
// without either — those cases fall through to ensureLlamaCpp, which
// reconciles (restarts with the vision-only preset) using its own
// ownership-verified kill path, via the exact same spawn/health-poll path
// used for the normal boot.
export async function ensureVisionEngine(emitter = null, _spawn = spawn, _kill = killByPid, _findPid = findLlamaCppPidOnPort, _isOwnedPid = isLlamaServerPid) {
  if (await isLlamaCppUp()) {
    const serverModels = await fetchServerModels();
    if (serverModels?.includes(LLAMACPP_VLM_ALIAS)) { scheduleVisionIdleUnload(_kill, _findPid); return; }
    if (serverModels?.includes(LLAMACPP_MAIN_ALIAS)) {
      const { vision } = await modelCapabilities(process.env.LLAMACPP_MODEL || "");
      if (vision) { scheduleVisionIdleUnload(_kill, _findPid); return; }
    }
    logger.warn(`🦙 llama-server is up on port ${LLAMACPP_PORT} but does not serve ${LLAMACPP_VLM_ALIAS} or a vision-capable ${LLAMACPP_MAIN_ALIAS} (unmanaged process or a stale preset) — reconciling with the vision-only preset.`);
  }
  if (emitter) {
    const vlmModel = DEFAULT_LOCAL_MODEL;
    const sizeGB = factsForHf(vlmModel)?.sizeGB;
    const sizeNote = Number.isFinite(sizeGB) ? `~${sizeGB.toFixed(1)} GB` : "several GB";
    emitter.send({ type: "token", text: `> 🖼️ Starting the local vision model (${vlmModel}) for this turn — first run downloads ${sizeNote} and may take a few minutes…\n` });
  }
  const started = await ensureLlamaCpp(_spawn, _kill, _findPid, _isOwnedPid, buildVisionOnlyPreset);
  // ensureLlamaCpp fails closed (returns false, does not throw) when it can't
  // safely reconcile — e.g. an unowned foreign process holding the port. That
  // must not read as success here: bridgeImagesToVLM's subsequent
  // describe_image call would otherwise fail later with a confusing HTTP/
  // connection error instead of this clear, catchable diagnostic.
  if (started === false) {
    throw new Error(`llama-server on port ${LLAMACPP_PORT} could not be reconciled to serve ${LLAMACPP_VLM_ALIAS} — see the server log for details.`);
  }
  scheduleVisionIdleUnload(_kill, _findPid);
}
