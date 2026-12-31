#!/usr/bin/env node
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { freePort } from "../lib/helpers/freePort.js";

const MODEL = process.env.SMOKE_MODEL || "ggml-org/tinygemma3-GGUF:Q8_0";
const CTX = 4096;
const CHAT_TIMEOUT_MS = 300_000;

const root = mkdtempSync(join(tmpdir(), "aperio-engine-smoke-"));
const vendorDir = join(root, "engine");
const port = String(await freePort());
mkdirSync(vendorDir);
Object.assign(process.env, {
  APERIO_RUNTIME_ROOT: root,
  LLAMACPP_VENDOR_DIR: vendorDir,
  LLAMACPP_PORT: port,
  LLAMACPP_BASE_URL: `http://127.0.0.1:${port}`,
  LLAMACPP_MODEL: MODEL,
  LLAMACPP_SERVE_CTX: String(CTX),
});

const { ENGINE_BUILD, installEngine } = await import("../lib/helpers/llamacpp/engineInstall.js");
const { ensureLlamaCpp, stopLlamaCpp } = await import("../lib/helpers/startLlamaCpp.js");
const { measuredFootprintGB } = await import("../lib/helpers/llamacpp/footprints.js");
const { LLAMACPP_MAIN_ALIAS } = await import("../lib/helpers/llamacppAliases.js");

function check(ok, what) {
  if (!ok) throw new Error(`FAILED: ${what}`);
  console.log(`ok: ${what}`);
}

async function chat() {
  const response = await fetch(`${process.env.LLAMACPP_BASE_URL}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: LLAMACPP_MAIN_ALIAS, max_tokens: 8, messages: [{ role: "user", content: "Hello" }] }),
    signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
  });
  const body = await response.json();
  return response.ok && body.usage?.completion_tokens > 0;
}

try {
  await installEngine({ vendorDir, archive: join(root, "engine.download"), run: promisify(execFile) });
  console.log(`ok: installed ${ENGINE_BUILD} on ${process.platform} ${process.arch}`);
  check(await ensureLlamaCpp() !== false, "the engine starts with Aperio's settings");
  check(await chat(), "the model answers");
  check(await stopLlamaCpp(), "the engine stops");
  check(await ensureLlamaCpp() !== false, "the engine starts again");
  check(measuredFootprintGB(MODEL, CTX) > 0, "the engine tells how much memory the model needs");
} finally {
  await stopLlamaCpp();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
process.exit(0);
