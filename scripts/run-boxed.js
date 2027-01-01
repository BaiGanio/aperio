import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { boxedCommand, boxEnv, readBlocked } from "./test-box.js";

function reportBlocked({ tag, startedAt }) {
  const blocked = readBlocked({ tag, seconds: Math.ceil((Date.now() - startedAt) / 1000) + 5 });
  if (!blocked.length) return;
  console.error(`\nThe test box blocked ${blocked.length} kind(s) of access to this Mac:`);
  for (const { what, times } of blocked) console.error(`  ${times}x ${what}`);
}

const RUN_PREFIX = "aperio-test-runtime-";
const OLD_RUN_MS = 24 * 60 * 60 * 1000;

export function removeOldRuns(temp) {
  for (const name of readdirSync(temp).filter((entry) => entry.startsWith(RUN_PREFIX))) {
    const dir = path.join(temp, name);
    const age = Date.now() - (statSync(dir, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
    if (age > OLD_RUN_MS) rmSync(dir, { recursive: true, force: true });
  }
}

export function runNode({ nodeArgs, boxed, env = {}, readable = [], programs = [], root = process.cwd(), cwdInRuntimeRoot = false }) {
  const temp = realpathSync.native(os.tmpdir());
  removeOldRuns(temp);
  const runtimeRoot = mkdtempSync(path.join(temp, RUN_PREFIX));
  const fakeHome = path.join(runtimeRoot, "home");
  const runTemp = path.join(runtimeRoot, "tmp");
  for (const dir of [fakeHome, runTemp]) mkdirSync(dir);
  const tag = `aperio-test-box-${process.pid}`;
  const startedAt = Date.now();
  const command = { file: process.execPath, args: nodeArgs };
  const { file, args } = boxed ? boxedCommand({ ...command, root, tag, readable, programs }) : command;
  const baseEnv = boxed ? boxEnv({ env: process.env, root, node: process.execPath, fakeHome }) : process.env;
  const waitForChild = () => {};
  process.on("SIGINT", waitForChild);
  try {
    const result = spawnSync(file, args, {
      stdio: "inherit",
      cwd: cwdInRuntimeRoot ? runtimeRoot : root,
      env: {
        ...baseEnv,
        NODE_ENV: "test",
        TMPDIR: runTemp,
        TEMP: runTemp,
        TMP: runTemp,
        APERIO_RUNTIME_ROOT: runtimeRoot,
        APERIO_LLAMACPP_RUNTIME_DIR: path.join(runtimeRoot, "var", "llamacpp"),
        ...env,
      },
    });
    if (boxed) reportBlocked({ tag, startedAt });
    return result;
  } finally {
    process.off("SIGINT", waitForChild);
    rmSync(runtimeRoot, { recursive: true, force: true });
  }
}
