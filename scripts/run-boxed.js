import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { boxedCommand, boxEnv, readBlocked } from "./test-box.js";

function reportBlocked({ tag, startedAt }) {
  const blocked = readBlocked({ tag, seconds: Math.ceil((Date.now() - startedAt) / 1000) + 5 });
  if (!blocked.length) return;
  console.error(`\nThe test box blocked ${blocked.length} kind(s) of access to this Mac:`);
  for (const { what, times } of blocked) console.error(`  ${times}x ${what}`);
}

export function runNode({ nodeArgs, boxed, env = {}, readable = [], programs = [], root = process.cwd(), cwdInRuntimeRoot = false }) {
  const runtimeRoot = mkdtempSync(path.join(realpathSync(os.tmpdir()), "aperio-test-runtime-"));
  const fakeHome = path.join(runtimeRoot, "home");
  mkdirSync(fakeHome);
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
