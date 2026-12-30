import { signalGroup } from "../../../lib/helpers/processGroup.js";

const GRACE_MS = 2_000;
const CLOSE_WAIT_MS = 1_000;
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
const HAS_GROUPS = process.platform !== "win32";

export const groupOptions = HAS_GROUPS ? { detached: true } : {};

const live = new Set();

function signalChild(child, signal) {
  if (HAS_GROUPS && child.pid) signalGroup(child.pid, signal);
  else child.kill(signal);
}

function killLeftovers(child) {
  if (!HAS_GROUPS || !child.pid) {
    if (child.exitCode === null) child.kill("SIGKILL");
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {}
}

const killAll = () => live.forEach(killLeftovers);

function onStop(signal) {
  killAll();
  unwatch();
  if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
}

function watch() {
  process.on("exit", killAll);
  for (const signal of STOP_SIGNALS) process.on(signal, onStop);
}

function unwatch() {
  process.off("exit", killAll);
  for (const signal of STOP_SIGNALS) process.off(signal, onStop);
}

export function trackChild(child) {
  if (live.size === 0) watch();
  live.add(child);
}

export function releaseChildren(children) {
  for (const child of children) {
    if (!live.delete(child)) continue;
    killLeftovers(child);
  }
  if (live.size === 0) unwatch();
}

export function stopChildren(children, onGiveUp) {
  children.forEach((child) => signalChild(child, "SIGTERM"));
  let timer = setTimeout(() => {
    children.forEach((child) => signalChild(child, "SIGKILL"));
    timer = setTimeout(() => {
      for (const child of children) {
        child.stdout?.destroy();
        child.stderr?.destroy();
      }
      onGiveUp();
    }, CLOSE_WAIT_MS);
  }, GRACE_MS);
  return () => clearTimeout(timer);
}
