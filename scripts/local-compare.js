import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { findCachedGguf } from "../lib/helpers/ggufModelFacts.js";
import { resolveLlamaCppCommand } from "../lib/helpers/llamacppBinary.js";
import { PRESET_DIR } from "../lib/helpers/llamacpp/constants.js";
import { measuredFootprintGB } from "../lib/helpers/llamacpp/footprints.js";
import { measurePreset } from "../lib/helpers/llamacpp/measure.js";
import { buildModelsPreset } from "../lib/helpers/llamacpp/preset.js";
import { modelFactsFor } from "../lib/helpers/llamacpp/sizing.js";
import { runBenchmark } from "../lib/helpers/localBench.js";
import { contextLabel, fitsOnMachine, formatComparison, GIB, parseCompareArgs } from "../lib/helpers/localCompare.js";
import { resolveModelCacheDir } from "../lib/helpers/modelCache.js";
import { resolveProvider } from "../lib/providers/index.js";
import { ARTIFACT_ROOT } from "./model-tier-bench/paths.js";
import { startMetrics } from "./model-tier-bench/process.js";
import { withEngine } from "./with-engine.js";

const DEFAULTS = {
  models: [
    "unsloth/gemma-4-E4B-it-qat-GGUF:UD-Q4_K_XL",
    "unsloth/gemma-4-12B-it-qat-GGUF:UD-Q4_K_XL",
    "unsloth/gemma-4-26B-A4B-it-GGUF:UD-Q4_K_XL",
    "unsloth/Qwen4-35B-A3B-GGUF:UD-IQ4_XS",
  ],
  sizes: ["128K", "256K", "512K", "1M"],
};
const MAX_EXTRA_SWAP_GB = 4;
const REQUEST_LIMIT_MS = 300_000;
const totalGB = os.totalmem() / GIB;

function useSettings(model, ctx) {
  process.env.LLAMACPP_MODEL = model;
  process.env.LLAMACPP_SERVE_CTX = String(ctx);
  delete process.env.LLAMACPP_CTX;
}

async function askEngineMemory(model, ctx, cacheRoot) {
  const preset = await buildModelsPreset(process.env, { modelCacheDir: cacheRoot });
  await measurePreset(preset, { cacheRoot, command: resolveLlamaCppCommand(), savePath: `${PRESET_DIR}/footprints.json` });
  return measuredFootprintGB(model, ctx);
}

async function runReal() {
  const swapLimit = new AbortController();
  let swapAtStart = null;
  const metrics = startMetrics(null, process.env.APERIO_RUNTIME_ROOT, ({ swapBytes }) => {
    swapAtStart ??= swapBytes;
    if (swapBytes - swapAtStart > MAX_EXTRA_SWAP_GB * GIB) swapLimit.abort();
  });
  const started = Date.now();
  const result = { stopped: null };
  try {
    await withEngine(async () => {
      const provider = resolveProvider({ name: "llamacpp" });
      result.servedCtx = Number(process.env.LLAMACPP_SERVE_CTX);
      const fetchImpl = async (url, init) => {
        const answer = await fetch(url, { ...init, signal: AbortSignal.any([swapLimit.signal, AbortSignal.timeout(REQUEST_LIMIT_MS)]) });
        result.loadSeconds ??= (Date.now() - started) / 1000;
        return answer;
      };
      const { medium } = await runBenchmark({ fetchImpl, baseURL: provider.llamacppBaseURL, model: provider.requestModel || provider.model });
      result.readTps = medium.timings?.prompt_per_second;
      result.writeTps = medium.timings?.predicted_per_second;
    });
  } catch (error) {
    result.stopped = swapLimit.signal.aborted ? `swap grew by more than ${MAX_EXTRA_SWAP_GB} GB` : error.message;
  }
  const { peakLlamaRssBytes, swapDeltaBytes } = metrics.stop();
  return { ...result, realGB: peakLlamaRssBytes / GIB, swapGB: swapDeltaBytes === null ? undefined : swapDeltaBytes / GIB };
}

async function compareOne(model, ctx, cacheRoot) {
  useSettings(model, ctx);
  const engineGB = await askEngineMemory(model, ctx, cacheRoot);
  const tooBig = engineGB > totalGB;
  const real = tooBig ? { stopped: "needs more memory than this machine has" } : await runReal();
  return { model, ctx, engineGB, ...real, fit: fitsOnMachine({ engineGB, totalGB, ...real }) };
}

export async function compareModels(args) {
  const { models, sizes } = parseCompareArgs(args, DEFAULTS);
  const cacheRoot = resolveModelCacheDir();
  const folder = join(ARTIFACT_ROOT, "local");
  for (const dir of [folder, PRESET_DIR]) mkdirSync(dir, { recursive: true });
  const rows = [];
  for (const model of models) {
    if (!findCachedGguf(model, cacheRoot)) {
      console.log(`✖ ${model}: not on this disk, skipped`);
      continue;
    }
    const { maxContext } = modelFactsFor(model, { modelCacheDir: cacheRoot });
    for (const ctx of sizes.filter((size) => size <= maxContext)) {
      const row = await compareOne(model, ctx, cacheRoot);
      rows.push(row);
      writeFileSync(join(folder, `${model.replace(/[^\w.-]+/g, "_")}_${contextLabel(ctx)}.json`), JSON.stringify({ at: new Date().toISOString(), totalGB, ...row }, null, 2));
      console.log(`${row.fit} ${model} ${contextLabel(ctx)}`);
    }
  }
  console.log(`\n${formatComparison(rows, `${os.cpus()[0].model}, ${Math.round(totalGB)} GB`)}\n\nreports: ${folder}`);
}
