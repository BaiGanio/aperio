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
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { runNode } from "./run-boxed.js";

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
  let forceExit = false;
  let namePattern = null;
  const rest = [...argv];

  while (rest.length) {
    const arg = rest.shift();
    if (arg === "--agent-quiet") {
      agentQuiet = true;
    } else if (arg === "--real-system") {
      realSystem = true;
    } else if (arg === "--force-exit") {
      forceExit = true;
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

  return { dirs, reporterArgs, concurrency, timeout, minFiles, agentQuiet, realSystem, forceExit, namePattern };
}

const { dirs, reporterArgs, concurrency, timeout, minFiles, agentQuiet, realSystem, forceExit, namePattern } = parseArgs(process.argv.slice(2));

if (dirs.length === 0) {
  console.error("run-tests.js: at least one test directory is required");
  process.exit(1);
}

const WITHOUT_VECTORS = process.platform === "win32" && process.arch === "arm64";
const NEED_VECTORS = [
  "codegraph/backends/sqlite", "codegraph/indexing-responsiveness", "codegraph/watcher-languages", "docgraph/indexing-responsiveness",
  "db/sqlite", "db/sqlite-vector-metric", "db/self-memories", "embeddings/reindex",
  ...["memories", "self-memory", "store-integrity", "wiki"].map((name) => `db/contract/${name}`),
].map((name) => path.join("tests", "integration", `${name}.test.js`));

const found = dirs.flatMap(findTestFiles).sort();
const files = WITHOUT_VECTORS ? found.filter((file) => !NEED_VECTORS.includes(path.normalize(file))) : found;
if (files.length < found.length) console.log(`run-tests.js: left out ${found.length - files.length} file(s), because sqlite-vec has no build for Windows ARM`);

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
if (namePattern) nodeArgs.push(`--test-name-pattern=${namePattern}`);
if (namePattern || forceExit) nodeArgs.push("--test-force-exit");
if (agentQuiet && process.env.APERIO_AGENT_RUN) {
  nodeArgs.push("--test-reporter=./tests/reporters/quiet.js", "--test-reporter-destination=stdout");
}
nodeArgs.push(...reporterArgs, ...files);

const result = runNode({ nodeArgs, boxed: !realSystem && process.platform === "darwin" });

if (result.error) {
  console.error(`run-tests.js: failed to spawn node: ${result.error.message}`);
  process.exit(1);
}

process.exit(result.status ?? 1);
