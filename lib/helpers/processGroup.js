import { spawnSync } from "node:child_process";

const TASKKILL_NOT_FOUND = 128;
const TASKKILL_TIMEOUT_MS = 10_000;

function killWindowsTree(pid, run) {
  const { status } = run("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: TASKKILL_TIMEOUT_MS });
  return status === 0 || status === TASKKILL_NOT_FOUND;
}

export function signalGroup(pid, signal, { platform = process.platform, run = spawnSync } = {}) {
  if (platform === "win32") return killWindowsTree(pid, run);
  try {
    process.kill(-pid, signal);
    return true;
  } catch (groupError) {
    if (groupError.code === "ESRCH") return true;
    try {
      process.kill(pid, signal);
      return true;
    } catch (err) {
      return err.code !== "ESRCH";
    }
  }
}
