#!/usr/bin/env node
// Cross-platform node:test launcher.
//
// The package.json test scripts used to build their file list with
// `$(find <dir> -name '*.test.js' -print)` and set NODE_ENV via a
// `VAR=value cmd` prefix. Both are bash syntax. npm's default Windows
// script-shell is cmd.exe, which does not expand `$(...)` or parse that
// prefix — it passes them through as literal, non-existent arguments, so
// `node --test` matched zero files and exited 0. CI then reported the
// whole suite green while running nothing (see A2D.md "CI / testing",
// 2026-08-14). This script resolves the file list and sets NODE_ENV in
// JS instead, so the behavior is identical on every platform, and it
// refuses to report success when no test files were found.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { boxedCommand, boxEnv, readBlocked } from "./test-box.js";

function findTestFiles(dir) {
  if (dir.endsWith(".test.js")) return existsSync(dir) ? [dir] : [];
  const out = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...findTestFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".test.js")) out.push(full);
  }
  return out;
}

function parseArgs(argv) {
  const dirs = [];
  const reporterArgs = [];
  let concurrency = null;
  let timeout = null;
  let minFiles = 1;
  let agentQuiet = false;
  let realSystem = false;
  let namePattern = null;
  const rest = [...argv];

  while (rest.length) {
    const arg = rest.shift();
    if (arg === "--agent-quiet") {
      agentQuiet = true;
    } else if (arg === "--real-system") {
      realSystem = true;
    } else if (arg === "--test-name-pattern") {
      if (rest.length && !rest[0].startsWith("--")) namePattern = rest.shift();
    } else if (arg.startsWith("--test-name-pattern=")) {
      namePattern = arg.slice("--test-name-pattern=".length);
    } else if (arg.startsWith("--concurrency=")) {
      concurrency = arg.slice("--concurrency=".length);
    } else if (arg.startsWith("--timeout=")) {
      timeout = arg.slice("--timeout=".length);
    } else if (arg.startsWith("--min-files=")) {
      minFiles = Number(arg.slice("--min-files=".length));
    } else if (arg.startsWith("--reporter=")) {
      const spec = arg.slice("--reporter=".length);
      const sep = spec.indexOf(":");
      if (sep === -1) {
        throw new Error(`run-tests.js: --reporter must be NAME:DEST, got "${spec}"`);
      }
      const name = spec.slice(0, sep);
      const dest = spec.slice(sep + 1);
      const resolvedName = name === "AGENT"
        ? (process.env.APERIO_AGENT_RUN ? "./tests/reporters/quiet.js" : "spec")
        : name;
      reporterArgs.push(`--test-reporter=${resolvedName}`, `--test-reporter-destination=${dest}`);
    } else if (arg.startsWith("--")) {
      throw new Error(`run-tests.js: unknown flag ${arg}`);
    } else {
      dirs.push(arg);
    }
  }

  return { dirs, reporterArgs, concurrency, timeout, minFiles, agentQuiet, realSystem, namePattern };
}

const { dirs, reporterArgs, concurrency, timeout, minFiles, agentQuiet, realSystem, namePattern } = parseArgs(process.argv.slice(2));

if (dirs.length === 0) {
  console.error("run-tests.js: at least one test directory is required");
  process.exit(1);
}

const files = dirs.flatMap(findTestFiles).sort();

if (files.length < minFiles) {
  console.error(
    `run-tests.js: found ${files.length} test file(s) under [${dirs.join(", ")}], expected at least ${minFiles}. ` +
    "Refusing to report a green run for zero exercised tests."
  );
  process.exit(1);
}

const nodeArgs = ["--test"];
if (concurrency) nodeArgs.push(`--test-concurrency=${concurrency}`);
if (timeout) nodeArgs.push(`--test-timeout=${timeout}`);
if (namePattern) nodeArgs.push(`--test-name-pattern=${namePattern}`, "--test-force-exit");
if (agentQuiet && process.env.APERIO_AGENT_RUN) {
  nodeArgs.push("--test-reporter=./tests/reporters/quiet.js", "--test-reporter-destination=stdout");
}
nodeArgs.push(...reporterArgs, ...files);

const testRuntimeRoot = mkdtempSync(path.join(os.tmpdir(), "aperio-test-runtime-"));
const nodeCommand = { file: process.execPath, args: nodeArgs };
const boxed = !realSystem && process.platform === "darwin";
const tag = `aperio-test-box-${process.pid}`;
const startedAt = Date.now();
const { file, args } = boxed ? boxedCommand({ ...nodeCommand, root: process.cwd(), tag }) : nodeCommand;
const fakeHome = path.join(testRuntimeRoot, "home");
mkdirSync(fakeHome);
const env = boxed ? boxEnv({ env: process.env, root: process.cwd(), node: process.execPath, fakeHome }) : process.env;
const result = spawnSync(file, args, {
  stdio: "inherit",
  env: {
    ...env,
    NODE_ENV: "test",
    APERIO_RUNTIME_ROOT: testRuntimeRoot,
    APERIO_LLAMACPP_RUNTIME_DIR: path.join(testRuntimeRoot, "var", "llamacpp"),
  },
});
rmSync(testRuntimeRoot, { recursive: true, force: true });

if (boxed) {
  const blocked = readBlocked({ tag, seconds: Math.ceil((Date.now() - startedAt) / 1000) + 5 });
  if (blocked.length) {
    console.error(`\nThe test box blocked ${blocked.length} kind(s) of access to this Mac:`);
    for (const { what, times } of blocked) console.error(`  ${times}x ${what}`);
  }
}

if (result.error) {
  console.error(`run-tests.js: failed to spawn node: ${result.error.message}`);
  process.exit(1);
}

process.exit(result.status ?? 1);
