import { spawnSync } from "node:child_process";
import logger from "./logger.js";
import { isContainer } from "./container.js";

export function isSupervised() {
  if (process.env.APERIO_SUPERVISED === "0") return false;
  if (process.env.APERIO_SUPERVISED === "1") return true;
  return (
    isContainer() ||
    !!process.env.pm_id ||
    process.env.INVOCATION_ID != null
  );
}

let launchEnv = null;

export function rememberLaunchEnv() {
  launchEnv = { ...process.env };
}

export function replacementEnv() {
  return { ...(launchEnv ?? process.env), APERIO_RESTART: "1" };
}

export function becomeReplacement({ execve = process.execve, run = spawnSync, platform = process.platform } = {}) {
  const args = [...process.execArgv, ...process.argv.slice(1)];
  const env = replacementEnv();
  if (platform !== "win32" && typeof execve === "function") {
    try {
      execve.call(process, process.execPath, [process.execPath, ...args], env);
      return;
    } catch (err) {
      console.error("Restart in place failed, starting a child instead:", err.message);
    }
  }
  const { status, error } = run(process.execPath, args, { cwd: process.cwd(), env, stdio: "inherit" });
  if (error) console.error("Restart failed:", error.message);
  process.exitCode = status ?? 1;
}

let restarting = false;

export function restartServer() {
  const supervised = isSupervised();
  if (restarting) return { supervised };
  restarting = true;
  setTimeout(() => {
    if (!supervised) process.once("exit", (code) => { if (code === 0) becomeReplacement(); });
    logger.warn(`↻ Restarting Aperio (${supervised ? "supervised — relaunched by supervisor" : "same terminal"})…`);
    process.kill(process.pid, "SIGTERM");
  }, 200);
  return { supervised };
}
