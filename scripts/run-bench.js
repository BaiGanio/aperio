#!/usr/bin/env node
import { mkdirSync, readFileSync } from "node:fs";
import dotenv from "dotenv";
import { isMainModule } from "../lib/helpers/mainModule.js";
import { engineBox } from "./engine-box.js";
import { BENCHMARK_ROOT } from "./model-tier-bench/paths.js";
import { freePort } from "./model-tier-bench/runtime.js";
import { runNode } from "./run-boxed.js";

export const BENCHES = {
  local: "scripts/local-bench.js",
  prefix: "scripts/prefix-bench.js",
  "model-tier": "scripts/model-tier-bench.js",
  settings: "scripts/settings-bench.js",
};

const ENGINE_SETTINGS = ["LLAMACPP_MODEL", "LLAMACPP_SERVE_CTX", "LLAMACPP_THREADS", "APERIO_LOCAL_PERF_PROFILE"];

export function engineSettings({ env = process.env, read = () => readFileSync(".env", "utf8") } = {}) {
  let saved = {};
  try { saved = dotenv.parse(read()); } catch { saved = {}; }
  return Object.fromEntries(ENGINE_SETTINGS.map((key) => [key, env[key] ?? saved[key]]).filter(([, value]) => value));
}

async function main() {
  const [name, ...flags] = process.argv.slice(2);
  const script = BENCHES[name];
  if (!script) throw new Error(`unknown speed test "${name}". Choose: ${Object.keys(BENCHES).join(", ")}`);
  const port = String(await freePort());
  const box = engineBox();
  mkdirSync(BENCHMARK_ROOT, { recursive: true });
  const { status, error } = runNode({
    nodeArgs: [script, ...flags],
    boxed: process.platform === "darwin",
    ...box,
    env: {
      ...engineSettings(),
      ...box.env,
      LLAMACPP_PORT: port,
      LLAMACPP_BASE_URL: `http://127.0.0.1:${port}`,
      APERIO_BENCHMARK_ROOT: BENCHMARK_ROOT,
    },
  });
  if (error) throw error;
  process.exitCode = status ?? 1;
}

if (isMainModule(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
