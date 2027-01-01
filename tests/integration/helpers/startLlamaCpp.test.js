// tests/lib/helpers/startLlamaCpp.test.js
import "#require-box";
import { describe, test, afterEach, before, after } from "node:test";
import { createHash } from "crypto";
import { writeFileSync, readFileSync, mkdirSync, existsSync, unlinkSync, appendFileSync, utimesSync, mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import assert from "node:assert/strict";

// This suite exercises ensureLlamaCpp()'s real state/preset/log-file lifecycle
// against disk. It must run against a private, per-run tmp directory instead
// of the shared "./var/llamacpp" a real Aperio process reads and writes —
// PRESET_DIR (lib/helpers/llamacpp/constants.js) is a module-level const,
// frozen at import time, so the override env var has to be set BEFORE the
// dynamic import below (a static import here would read the default and
// reconnect this suite to real runtime state). Without this, running the
// file directly (bypassing `npm test`'s NODE_ENV=test) can overwrite a live
// developer's models.ini/server.log/state file and even reap its real
// llama-server PID — see id/reference/tech-debt.md, 2026-07-27, and issue #325.
const RUNTIME_DIR = mkdtempSync(join(tmpdir(), "aperio-llamacpp-test-"));
process.env.APERIO_LLAMACPP_RUNTIME_DIR = RUNTIME_DIR;
process.env.NODE_ENV ??= "test"; // belt-and-suspenders: also gates real PID discovery/ownership checks off
// modelCapabilities() (via buildModelsPreset) reads the real HF hub cache
// whenever a test doesn't pass its own hardware.modelCacheDir override —
// resolveModelCacheDir() falls back to the developer's actual
// ~/.cache/huggingface/hub otherwise. On a dev machine with real models
// already downloaded that makes vision detection (and therefore preset
// shape) depend on ambient disk state instead of the test's own fixtures.
// Force an empty, isolated cache root for every test in this file; tests
// that want a specific cache pass their own modelCacheDir, which still wins
// (see buildModelsPreset's capsEnv).
process.env.LLAMA_CACHE = mkdtempSync(join(tmpdir(), "aperio-llamacpp-test-cache-"));

const {
  buildModelsPreset,
  collectExtraLlamaCppModels,
  mainPlusVlmFit,
  vlmPresetMode,
  ensureLlamaCpp,
  ensureVisionEngine,
  presetModelIds,
  shouldStartOffline,
  getLlamaCppPid,
  killByPid,
  stopLlamaCpp,
  beginSessionLog,
  endSessionLog,
  appendSessionLog,
  pumpServerLogTee,
  deleteServerLog,
  pruneServerLogs,
} = await import("../../../lib/helpers/startLlamaCpp.js");
const { PRESET_DIR, PRESET_PATH, STATE_FILE, SERVER_LOG_PATH } = await import("../../../lib/helpers/llamacpp/constants.js");
const { buildVisionOnlyPreset } = await import("../../../lib/helpers/llamacpp/preset.js");
const { pickContext, serveCtxFor } = await import("../../../lib/helpers/llamacpp/sizing.js");
const { resolveModelCacheDir } = await import("../../../lib/helpers/modelCache.js");
const { resolveModelFacts, DEFAULT_LOCAL_MODEL } = await import("../../../lib/providers/index.js");
const { installCuratedModelFacts } = await import("../../fixtures/model-facts.js");

assert.equal(PRESET_DIR, RUNTIME_DIR, "llamacpp constants must resolve inside this suite's isolated runtime dir, never the shared var/llamacpp");
after(() => {
  rmSync(RUNTIME_DIR, { recursive: true, force: true });
  rmSync(process.env.LLAMA_CACHE, { recursive: true, force: true });
});

const MODEL_FACTS = installCuratedModelFacts();

// ensureLlamaCpp() takes an injectable _spawn (default: the real
// child_process.spawn) instead of relying on mock.method() interception —
// unlike Ollama, llama-server IS commonly installed on this project's dev
// machines (it's the whole point of this module), so a missed mock here would
// silently launch a real background server during `npm test`.
function fakeSpawn(pid = 99999) {
  return () => ({ on: () => {}, unref: () => {}, pid });
}

test("preset ownership includes aliases and underlying hf repos", async () => {
  // DEFAULT_MODEL (Qwen2.5-3B) is blind (not in VISION_REPOS), so the bridge
  // model renders too — always defaultLocalModel(), the curated gemma-4-E4B,
  // never a separate configured VLM model.
  const ids = presetModelIds(await buildModelsPreset({ LLAMACPP_MODEL: DEFAULT_MODEL }, {}));
  assert.ok(ids.has("aperio-main"));
  assert.ok(ids.has("Qwen/Qwen2.5-3B-Instruct-GGUF:Q4_K_M"));
  assert.ok(ids.has("aperio-vlm"));
  assert.ok(ids.has("unsloth/gemma-4-E4B-it-qat-GGUF:Q4_K_XL"));
});

// A fake kill that returns the given value (true = killed, false = failed).
function fakeKill(result) {
  return async () => result;
}

async function killAndFreePort() {
  globalThis.fetch = baselineFetch;
  return true;
}

// await buildModelsPreset() now measures vision via modelCapabilities(), which (for
// a repo not found in the HF cache) makes one real HTTP call to Hugging Face.
// Every test in this suite must stay network-free and deterministic, and the
// existing mockFetchSequence helper below intercepts globalThis.fetch wholesale
// for /health and /v1/models — so the HF tree-lookup URL is special-cased
// FIRST, answered from this small allowlist mirroring real cached repos'
// ground truth, and never consumes a sequence slot meant for a health/models
// check. Anything not listed here resolves as blind, matching the safe
// default a real uncached/unknown repo gets.
const VISION_REPOS = new Set([
  "unsloth/gemma-4-E4B-it-qat-GGUF",
  "unsloth/gemma-4-E2B-it-qat-GGUF",
  "unsloth/gemma-4-26B-A4B-it-GGUF",
  "ggml-org/Qwen2.5-VL-7B-Instruct-GGUF",
]);
function isHubTreeUrl(url) {
  return /^https:\/\/huggingface\.co\/api\/models\/.+\/tree\/main$/.test(String(url));
}
function hubTreeResponse(url) {
  const repo = decodeURIComponent(String(url)).replace(/^https:\/\/huggingface\.co\/api\/models\//, "").replace(/\/tree\/main$/, "");
  const vision = VISION_REPOS.has(repo);
  return { ok: true, json: async () => (vision ? [{ path: "mmproj-F16.gguf" }] : [{ path: "model.gguf" }]) };
}
// Safe network-free baseline: any non-hub-tree fetch this suite didn't
// explicitly mock (via mockFetchSequence) fails closed rather than reaching
// the real network — matches modelCapabilities()'s own "on any failure,
// vision: false" contract.
function baselineFetch(url) {
  return isHubTreeUrl(url) ? Promise.resolve(hubTreeResponse(url)) : Promise.resolve({ ok: false });
}
globalThis.fetch = baselineFetch; // safe network-free default from the first test onward

const ENV_KEYS = ["LLAMACPP_MODEL", "LLAMACPP_VLM_MODEL", "LLAMACPP_VLM_MMPROJ", "LLAMACPP_SERVE_CTX", "LLAMACPP_CTX"];
const savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));

afterEach(() => {
  globalThis.fetch = baselineFetch;
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  // Clean up state files so reconciliation tests don't pollute each other
  try { if (existsSync(STATE_FILE)) unlinkSync(STATE_FILE); } catch {}
});

function mockFetchSequence(...responses) {
  let i = 0;
  globalThis.fetch = async (url) => {
    if (isHubTreeUrl(url)) return hubTreeResponse(url); // never consumes a health/models slot
    const res = responses[i] ?? responses[responses.length - 1];
    i++;
    return res;
  };
}

// Return a fetch mock whose json() method returns the given data.
function jsonResponse(data) {
  return { ok: true, json: async () => data };
}

const DEFAULT_MODEL = "Qwen/Qwen2.5-3B-Instruct-GGUF:Q4_K_M";

// =============================================================================
describe("buildModelsPreset", () => {

  test("collects the configured llama.cpp wiki refresh model", async () => {
    assert.deepEqual(
      collectExtraLlamaCppModels({ WIKI_REFRESH_PROVIDER: "llamacpp:foo/bar-GGUF:Q4_K_M" }),
      ["foo/bar-GGUF:Q4_K_M"],
    );
  });

  test("ignores unset, empty, and non-llama.cpp wiki refresh providers", async () => {
    assert.deepEqual(collectExtraLlamaCppModels({}), []);
    assert.deepEqual(collectExtraLlamaCppModels({ WIKI_REFRESH_PROVIDER: "llamacpp:" }), []);
    assert.deepEqual(collectExtraLlamaCppModels({ WIKI_REFRESH_PROVIDER: "anthropic:claude-x" }), []);
  });

  test("appends one extra wiki model section with model facts", async () => {
    const model = "foo/bar-GGUF:Q4_K_M";
    const ini = await buildModelsPreset({ LLAMACPP_MODEL: DEFAULT_MODEL, WIKI_REFRESH_PROVIDER: `llamacpp:${model}` }, { totalRamGB: 64 });
    assert.match(ini, /\[foo\/bar-GGUF:Q4_K_M\]/);
    assert.match(ini, /\[foo\/bar-GGUF:Q4_K_M\]\nhf-repo = foo\/bar-GGUF:Q4_K_M\nctx-size = \d+/);
    assert.equal(ini.match(/^\[[^*].*\]$/gm)?.length, 3);
  });

  test("dedupes a wiki refresh model already served as the main model", async () => {
    const ini = await buildModelsPreset({
      LLAMACPP_MODEL: DEFAULT_MODEL,
      WIKI_REFRESH_PROVIDER: `llamacpp:${DEFAULT_MODEL}`,
    }, { totalRamGB: 64 });
    assert.equal(ini.match(/^\[[^*].*\]$/gm)?.length, 2);
    assert.equal(ini.match(new RegExp(`hf-repo = ${DEFAULT_MODEL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "g"))?.length, 1);
  });

  test("fast-low-vram keeps models-max at 1 and applies cache settings to an extra model", async () => {
    const model = "foo/bar-GGUF:Q4_K_M";
    const ini = await buildModelsPreset({
      APERIO_LOCAL_PERF_PROFILE: "fast-low-vram",
      LLAMACPP_MODEL: DEFAULT_MODEL,
      WIKI_REFRESH_PROVIDER: `llamacpp:${model}`,
    }, { totalRamGB: 64 });
    assert.equal(ini.match(/models-max = 1/g)?.length, 1);
    assert.match(ini, /\[foo\/bar-GGUF:Q4_K_M\][\s\S]*?cache-type-k = q8_0\ncache-type-v = q8_0/);
  });

  test("emits a [*] global section with jinja enabled", async () => {
    const ini = await buildModelsPreset({}, {});
    assert.match(ini, /^\[\*\]\njinja = true\nparallel = 2\nkv-unified = true/);
  });

  test("LLAMACPP_THREADS writes a global threads line; unset or invalid leaves llama.cpp's own pick", async () => {
    const ini = await buildModelsPreset({ LLAMACPP_THREADS: "3" }, {});
    assert.match(ini, /^\[\*\]\njinja = true\nparallel = 2\nkv-unified = true\nthreads = 3\n/);
    assert.equal(ini.match(/^threads = /gm)?.length, 1, "global only, not repeated per model");
    for (const bad of [undefined, "", "0", "-2", "2.5", "abc", "3 cores"]) {
      const out = await buildModelsPreset(bad === undefined ? {} : { LLAMACPP_THREADS: bad }, {});
      assert.doesNotMatch(out, /^threads = /m, `LLAMACPP_THREADS=${JSON.stringify(bad)} must not emit threads`);
    }
  });

  test("the vision-only preset honours LLAMACPP_THREADS too", () => {
    assert.match(buildVisionOnlyPreset({ LLAMACPP_THREADS: "2" }, {}), /^\[\*\]\njinja = true\nparallel = 1\nthreads = 2\n/);
  });

  test("defaults to the curated main model, no RAM tiering; omits the VLM bridge since it's natively vision-capable", async () => {
    const ini = await buildModelsPreset({}, { totalRamGB: 32 });
    assert.match(ini, /\[aperio-main\]/);
    assert.match(ini, /hf-repo = unsloth\/gemma-4-E4B-it-qat-GGUF:Q4_K_XL/);
    assert.doesNotMatch(ini, /\[aperio-vlm\]/, "the curated default is natively vision-capable, no VLM bridge needed");
  });

  test("LLAMACPP_MODEL sets the main hf-repo; a stray LLAMACPP_VLM_MODEL (deleted config) is ignored — the bridge is always the curated default", async () => {
    const ini = await buildModelsPreset({
      LLAMACPP_MODEL: "my-org/my-model-GGUF:Q8_0",
      LLAMACPP_VLM_MODEL: "my-org/my-vlm-GGUF",
    }, { modelCacheDir: "/definitely/not/a/cache" });
    assert.match(ini, /\[aperio-main\]/);
    assert.match(ini, /hf-repo = my-org\/my-model-GGUF:Q8_0/);
    assert.match(ini, /\[aperio-vlm\]/);
    assert.match(ini, new RegExp(`hf-repo = ${DEFAULT_LOCAL_MODEL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.doesNotMatch(ini, /my-org\/my-vlm-GGUF/, "the deleted LLAMACPP_VLM_MODEL config must not influence the bridge model");
  });

  test("LLAMACPP_MODEL supplied to buildModelsPreset flows into the default model pick", async () => {
    const ini = await buildModelsPreset({
      LLAMACPP_MODEL: "custom/pinned-model-GGUF:Q4_K_M",
    }, { totalRamGB: 12, modelCacheDir: "/definitely/not/a/cache" });
    assert.match(ini, /hf-repo = custom\/pinned-model-GGUF:Q4_K_M/);
  });

  test("omits mmproj when LLAMACPP_VLM_MMPROJ is unset (llama-server auto-detects it)", async () => {
    const ini = await buildModelsPreset({}, {});
    assert.doesNotMatch(ini, /mmproj/);
  });

  test("emits the bridge model's real mmproj path when it is cached, omits it when it is not", async () => {
    // Non-vision main model needed so a VLM bridge section actually renders —
    // the curated default is natively vision-capable and omits it. There is
    // no LLAMACPP_VLM_MMPROJ config anymore — the path is discovered from the
    // bridge model's own HF cache snapshot (hasCachedMmproj).
    const cache = mkdtempSync(join(tmpdir(), "aperio-vlm-mmproj-"));
    try {
      const repoDir = join(cache, "models--" + DEFAULT_LOCAL_MODEL.split(":")[0].replaceAll("/", "--"));
      const snap = join(repoDir, "snapshots", "abc");
      mkdirSync(join(repoDir, "refs"), { recursive: true });
      mkdirSync(snap, { recursive: true });
      writeFileSync(join(repoDir, "refs", "main"), "abc");
      writeFileSync(join(snap, "mmproj-BF16.gguf"), Buffer.alloc(16));

      const withMmproj = await buildModelsPreset({ LLAMACPP_MODEL: DEFAULT_MODEL }, { totalRamGB: 32, modelCacheDir: cache });
      const mmprojMatches = withMmproj.match(/mmproj = .*mmproj-BF16\.gguf/g);
      assert.equal(mmprojMatches?.length, 1, "mmproj should appear exactly once");
      const vlmHeaderIdx = withMmproj.indexOf("[aperio-vlm]");
      const mainHeaderIdx = withMmproj.indexOf("[aperio-main]");
      const mmprojIdx = withMmproj.search(/mmproj = .*mmproj-BF16\.gguf/);
      assert.ok(mmprojIdx > vlmHeaderIdx && vlmHeaderIdx > mainHeaderIdx, "mmproj line should fall within the VLM section, after the main section");

      const withoutMmproj = await buildModelsPreset({ LLAMACPP_MODEL: DEFAULT_MODEL }, { totalRamGB: 32, modelCacheDir: "/definitely/not/a/cache" });
      assert.doesNotMatch(withoutMmproj, /mmproj/);
    } finally {
      rmSync(cache, { recursive: true, force: true });
    }
  });

  test("P1 regression: emits BOTH aperio-main and aperio-vlm when the bridge model equals the (unset→curated-default) main model and its mmproj hasn't landed yet", async () => {
    // LLAMACPP_MODEL unset → mainModel resolves to the curated default, same
    // repo string buildModelsPreset always uses for the bridge (vlmModel).
    // Cache only the main GGUF, no mmproj sibling yet — modelCapabilities()
    // measures this as blind (omitVlm=false), so the code takes the "add the
    // bridge as a second entry" branch even though vlmModel === mainModel.
    // Before the fix, emitOnce's name-based dedup silently dropped the
    // aperio-vlm section since that repo was already "emitted" under
    // aperio-main — every image request then targeted a router alias that
    // did not exist in the actual preset.
    const cache = mkdtempSync(join(tmpdir(), "aperio-partial-vision-cache-"));
    try {
      const repo = DEFAULT_LOCAL_MODEL.split(":")[0];
      const repoDir = join(cache, "models--" + repo.replaceAll("/", "--"));
      const snap = join(repoDir, "snapshots", "abc");
      mkdirSync(join(repoDir, "refs"), { recursive: true });
      mkdirSync(snap, { recursive: true });
      writeFileSync(join(repoDir, "refs", "main"), "abc");
      writeFileSync(join(snap, "model-Q4_K_XL.gguf"), Buffer.alloc(16)); // weights present, mmproj NOT yet

      const ini = await buildModelsPreset({}, { totalRamGB: 32, modelCacheDir: cache });
      assert.match(ini, /\[aperio-main\]/);
      assert.match(ini, /\[aperio-vlm\]/, "the bridge role's own router alias must exist even when main==vlm and vision isn't detected yet");
    } finally {
      rmSync(cache, { recursive: true, force: true });
    }
  });

  test("LLAMACPP_SERVE_CTX pins ctx-size for both models, skipping RAM-based sizing", async () => {
    const ini = await buildModelsPreset({ LLAMACPP_MODEL: DEFAULT_MODEL, LLAMACPP_SERVE_CTX: "4096" }, { totalRamGB: 4 });
    const ctxLines = ini.match(/ctx-size = \d+/g);
    assert.deepEqual(ctxLines, ["ctx-size = 4096", "ctx-size = 4096"]);
  });

  test("LLAMACPP_SERVE_CTX above the bridge ceiling still leaves the VLM capped at 24576", async () => {
    // ensureLlamaCpp self-sets LLAMACPP_SERVE_CTX (the MAIN model's window)
    // before building the preset. Uncapped, the VLM inherited that full window
    // (131072 observed live in models.ini) — defeating VLM_BRIDGE_CTX_CEILING
    // and flipping the RAM-fit check into swap mode.
    const ini = await buildModelsPreset({ LLAMACPP_MODEL: DEFAULT_MODEL, LLAMACPP_SERVE_CTX: "131072" }, { totalRamGB: 32 });
    const vlmIdx = ini.indexOf("[aperio-vlm]");
    const mainSection = ini.slice(0, vlmIdx);
    const vlmSection = ini.slice(vlmIdx);
    assert.match(mainSection, /ctx-size = 131072/);
    assert.match(vlmSection, /ctx-size = 24576/);
  });

  test("ctx-size never exceeds each model's max context regardless of RAM", async () => {
    const ini = await buildModelsPreset({}, { totalRamGB: 512 });
    const ctxLines = ini.match(/ctx-size = (\d+)/g).map(l => parseInt(l.split(" = ")[1], 10));
    for (const ctx of ctxLines) assert.ok(ctx <= 262144, `ctx-size ${ctx} should be capped at model max context`);
  });

  test("VLM alias caps at 24576 even on a huge machine that would otherwise RAM-fit it much larger", async () => {
    // A custom VLM model with no curated entry falls to GENERIC_MODEL_FACTS
    // (maxContext 131072) — without the bridge ceiling, 512GB of RAM would
    // fit it right up near that, reproducing the two-large-models-resident
    // Metal OOM this test guards against.
    const ini = await buildModelsPreset({ LLAMACPP_MODEL: DEFAULT_MODEL, LLAMACPP_VLM_MODEL: "my-org/custom-vlm-GGUF" }, { totalRamGB: 512 });
    const vlmSection = ini.slice(ini.indexOf("[aperio-vlm]"));
    assert.match(vlmSection, /ctx-size = 24576/);
  });

  test("main-model role is unaffected by the VLM bridge ceiling: pointing LLAMACPP_MODEL at the VLM's own hf id gets the full RAM-fit window", async () => {
    const ini = await buildModelsPreset({ LLAMACPP_MODEL: "my-org/custom-vlm-GGUF" }, { totalRamGB: 512 });
    const mainSection = ini.slice(ini.indexOf("[aperio-main]"), ini.indexOf("[aperio-vlm]"));
    assert.doesNotMatch(mainSection, /ctx-size = 24576/);
  });

  test("omits the bridge when the main model has native vision", async () => {
    const ini = await buildModelsPreset({
      LLAMACPP_MODEL: "ggml-org/Qwen2.5-VL-7B-Instruct-GGUF",
    }, { totalRamGB: 64 });
    assert.match(ini, /\[aperio-main\]/);
    assert.doesNotMatch(ini, /\[aperio-vlm\]/);
    assert.doesNotMatch(ini, /models-max/);
  });

  for (const kind of ["cloud", "off"]) {
    test(`VISION_PROVIDER=${kind} leaves the local vision model out for a blind main model`, async () => {
      const env = { LLAMACPP_MODEL: MODEL_FACTS["qwen3.6:35b-a3b-mtp"].hf, VISION_PROVIDER: kind };
      const hardware = { totalRamGB: 16, modelCacheDir: "/definitely/not/a/cache" };
      const ini = await buildModelsPreset(env, hardware);
      assert.match(ini, /\[aperio-main\]/);
      assert.doesNotMatch(ini, /\[aperio-vlm\]/);
      assert.doesNotMatch(ini, /models-max/);
      assert.equal(vlmPresetMode(env.LLAMACPP_MODEL, DEFAULT_LOCAL_MODEL, env, hardware), `omitted (VISION_PROVIDER=${kind})`);
    });
  }

  test("VISION_PROVIDER=local keeps the local vision model for a blind main model", async () => {
    const env = { LLAMACPP_MODEL: MODEL_FACTS["qwen3.6:35b-a3b-mtp"].hf, VISION_PROVIDER: "local" };
    const ini = await buildModelsPreset(env, { totalRamGB: 64, modelCacheDir: "/definitely/not/a/cache" });
    assert.match(ini, /\[aperio-vlm\]/);
  });

  // The bridge model is always DEFAULT_LOCAL_MODEL (gemma-4-E4B) now — no
  // separate LLAMACPP_VLM_MODEL config exists to point it elsewhere. Both
  // tests below pass DEFAULT_LOCAL_MODEL explicitly to mainPlusVlmFit/
  // vlmPresetMode so the RAM-fit check they assert on matches exactly what
  // buildModelsPreset itself computes internally.
  test("caps the router at one resident model when the measured pair does not fit", async () => {
    const env = { LLAMACPP_MODEL: MODEL_FACTS["qwen3.6:35b-a3b-mtp"].hf };
    const ini = await buildModelsPreset(env, { totalRamGB: 16, modelCacheDir: "/definitely/not/a/cache" });
    assert.match(ini, /^\[\*\][\s\S]*models-max = 1/m);
    assert.equal(ini.match(/models-max = 1/g)?.length, 1);
    assert.match(ini, /\[aperio-main\]/);
    assert.match(ini, /\[aperio-vlm\]/);
    assert.equal(
      vlmPresetMode(env.LLAMACPP_MODEL, DEFAULT_LOCAL_MODEL, env, { totalRamGB: 16, modelCacheDir: "/definitely/not/a/cache" }),
      "swap mode (main+VLM exceed RAM)",
    );
  });

  test("keeps both models resident when their served footprints fit", async () => {
    const env = { LLAMACPP_MODEL: MODEL_FACTS["qwen3.6:35b-a3b-mtp"].hf };
    const hardware = { totalRamGB: 64, modelCacheDir: "/definitely/not/a/cache" };
    assert.equal(mainPlusVlmFit(env.LLAMACPP_MODEL, DEFAULT_LOCAL_MODEL, env, hardware), true);
    const ini = await buildModelsPreset(env, hardware);
    assert.doesNotMatch(ini, /models-max/);
    assert.match(ini, /\[aperio-main\][\s\S]*\[aperio-vlm\]/);
  });
});

// =============================================================================
// Perf profiles (llamacpp.md Phase 4) — APERIO_LOCAL_PERF_PROFILE flows
// through env into buildModelsPreset via resolvePerfProfile.
describe("buildModelsPreset — perf profiles", () => {

  test("balanced (default, no env var set): identical to pre-Phase-4 output", async () => {
    const ini = await buildModelsPreset({}, { totalRamGB: 64 });
    assert.doesNotMatch(ini, /models-max|flash-attn|cache-type|n-cpu-moe/);
    assert.match(ini, /hf-repo = unsloth\/gemma-4-E4B-it-qat-GGUF:Q4_K_XL/, "balanced uses the curated default model, not RAM-tiered");
  });

  test("fast-low-vram: emits models-max=1 and flash-attn in the global section", async () => {
    const ini = await buildModelsPreset({ APERIO_LOCAL_PERF_PROFILE: "fast-low-vram" }, { totalRamGB: 64 });
    assert.match(ini, /^\[\*\]\njinja = true\nparallel = 2\nkv-unified = true\nmodels-max = 1\nflash-attn = true\n/);
  });

  test("fast-low-vram: emits quantized KV cache flags on every model section", async () => {
    // Non-vision main model needed so a VLM bridge section actually renders —
    // the curated default is natively vision-capable and omits it.
    const ini = await buildModelsPreset({ APERIO_LOCAL_PERF_PROFILE: "fast-low-vram", LLAMACPP_MODEL: DEFAULT_MODEL }, { totalRamGB: 64 });
    const kMatches = ini.match(/cache-type-k = q8_0/g);
    const vMatches = ini.match(/cache-type-v = q8_0/g);
    assert.equal(kMatches?.length, 2, "both main + VLM sections should quantize the K cache");
    assert.equal(vMatches?.length, 2, "both main + VLM sections should quantize the V cache");
  });

  test("fast-low-vram: keeps Flash Attention enabled for Gemma 4 with quantized KV cache", async () => {
    const ini = await buildModelsPreset({
      APERIO_LOCAL_PERF_PROFILE: "fast-low-vram",
      LLAMACPP_MODEL: "unsloth/gemma-4-E4B-it-qat-GGUF:Q4_K_XL",
    }, { totalRamGB: 16 });
    const mainSection = ini.slice(ini.indexOf("[aperio-main]"), ini.indexOf("[aperio-vlm]"));
    assert.match(ini, /^flash-attn = true$/m, "fast profile keeps the global optimization enabled");
    assert.doesNotMatch(mainSection, /flash-attn = false/, "Gemma 4 must not disable Flash Attention with q8 V-cache");
    assert.match(mainSection, /cache-type-v = q8_0/, "Gemma 4 uses the compatible quantized V-cache");
  });

  test("fast-low-vram: emits n-cpu-moe when the selected model is MoE architecture", async () => {
    // Model choice is no longer RAM-tiered — an MoE model only shows up here
    // when explicitly configured via LLAMACPP_MODEL.
    const moeModel = "unsloth/gemma-4-26B-A4B-it-GGUF:UD-Q4_K_XL";
    const ini = await buildModelsPreset({ APERIO_LOCAL_PERF_PROFILE: "fast-low-vram", LLAMACPP_MODEL: moeModel }, { totalRamGB: 24 });
    assert.match(ini, /hf-repo = unsloth\/gemma-4-26B-A4B-it-GGUF:UD-Q4_K_XL/);
    assert.match(ini, /n-cpu-moe = 999/);
    // Only one n-cpu-moe line: the VLM model (dense) must not get it.
    assert.equal(ini.match(/n-cpu-moe/g)?.length, 1);
  });

  test("fast-low-vram: an explicit LLAMACPP_MODEL still wins over the MoE-preferred default", async () => {
    const ini = await buildModelsPreset(
      { APERIO_LOCAL_PERF_PROFILE: "fast-low-vram", LLAMACPP_MODEL: "my-org/pinned-GGUF" },
      { totalRamGB: 24 },
    );
    assert.match(ini, /hf-repo = my-org\/pinned-GGUF/);
    assert.doesNotMatch(ini, /Qwen3-30B-A3B/);
  });

  test("fast-low-vram: ctx ceiling is lower than balanced's on a huge-RAM machine", async () => {
    const fast = await buildModelsPreset({ APERIO_LOCAL_PERF_PROFILE: "fast-low-vram", LLAMACPP_MODEL: "x/y" }, { totalRamGB: 512 });
    const balanced = await buildModelsPreset({ LLAMACPP_MODEL: "x/y" }, { totalRamGB: 512 });
    const fastCtx = parseInt(fast.match(/ctx-size = (\d+)/)[1], 10);
    const balancedCtx = parseInt(balanced.match(/ctx-size = (\d+)/)[1], 10);
    assert.ok(fastCtx <= 16384, `fast-low-vram ctx ${fastCtx} should be capped at 16384`);
    assert.ok(fastCtx < balancedCtx);
  });

  test("long-context: raises the ctx ceiling above balanced's on a huge-RAM machine (model with a 262144 max context)", async () => {
    // A generic/unrecognized model's own maxContext (131072, GENERIC_MODEL_FACTS)
    // would cap both profiles at the same value regardless of ceiling — use a
    // curated model whose trained max (262144) is actually big enough for the
    // raised ceiling to matter.
    const model = MODEL_FACTS["qwen3.5:9b"].hf; // curated, trained max 262144
    const long = await buildModelsPreset({ APERIO_LOCAL_PERF_PROFILE: "long-context", LLAMACPP_MODEL: model }, { totalRamGB: 512 });
    const balanced = await buildModelsPreset({ LLAMACPP_MODEL: model }, { totalRamGB: 512 });
    const longCtx = parseInt(long.match(/ctx-size = (\d+)/)[1], 10);
    const balancedCtx = parseInt(balanced.match(/ctx-size = (\d+)/)[1], 10);
    assert.ok(longCtx > balancedCtx, `expected long-context (${longCtx}) > balanced (${balancedCtx})`);
    assert.doesNotMatch(long, /models-max|flash-attn|cache-type|n-cpu-moe/, "long-context stays on f16 after the b9938 Metal q8 matrix failed the throughput gate");
  });

  test("long-context keeps a native-vision main model on the default f16 cache", async () => {
    const ini = await buildModelsPreset({
      APERIO_LOCAL_PERF_PROFILE: "long-context",
      LLAMACPP_MODEL: "ggml-org/Qwen2.5-VL-7B-Instruct-GGUF",
    }, { totalRamGB: 64 });
    assert.doesNotMatch(ini, /flash-attn|cache-type/);
    assert.doesNotMatch(ini, /\[aperio-vlm\]/);
  });

  test("all profiles omit speculative cache and context-shifting flags", async () => {
    for (const profile of ["balanced", "fast-low-vram", "long-context", "quality"]) {
      const ini = await buildModelsPreset({ APERIO_LOCAL_PERF_PROFILE: profile }, { totalRamGB: 64 });
      assert.doesNotMatch(ini, /shift-kv|context-shift|paged|cache-reuse/i, profile);
    }
  });

  test("long-context lifts the default cap to the model maximum on any RAM, and stays on f16", async () => {
    const model = MODEL_FACTS["qwen3.5:9b"].hf;
    const facts = resolveModelFacts(model, { LLAMA_CACHE: "/definitely/not/a/cache" });
    for (const totalRamGB of [8, 64]) {
      const ini = await buildModelsPreset(
        { APERIO_LOCAL_PERF_PROFILE: "long-context", LLAMACPP_MODEL: model },
        { totalRamGB, modelCacheDir: "/definitely/not/a/cache" },
      );
      assert.equal(parseInt(ini.match(/ctx-size = (\d+)/)[1], 10), Math.min(262144, facts.maxContext));
      assert.doesNotMatch(ini, /cache-type/);
    }
  });

  test("long-context keeps the f16 co-residency decision while fast-low-vram uses q8", async () => {
    const main = MODEL_FACTS["qwen3.6:35b-a3b-mtp"].hf;
    const vlm = MODEL_FACTS["qwen2.5vl:7b"].hf;
    const base = { LLAMACPP_SERVE_CTX: "24576" };
    assert.equal(mainPlusVlmFit(main, vlm, { ...base, APERIO_LOCAL_PERF_PROFILE: "fast-low-vram" }, { totalRamGB: 46 }), true);
    assert.equal(mainPlusVlmFit(main, vlm, { ...base, APERIO_LOCAL_PERF_PROFILE: "long-context" }, { totalRamGB: 46 }), false);
  });

  test("long-context: model pick is unchanged from balanced (only ctx sizing differs)", async () => {
    const long = await buildModelsPreset({ APERIO_LOCAL_PERF_PROFILE: "long-context" }, { totalRamGB: 24 });
    assert.match(long, /hf-repo = unsloth\/gemma-4-E4B-it-qat-GGUF:Q4_K_XL/, "long-context keeps the curated default model, same as balanced");
  });

  test("quality: uses the same curated default model as balanced — no RAM-tiered model swap", async () => {
    // Model choice is no longer RAM-tiered on any profile, including quality —
    // one curated small model everyone gets by default.
    const quality = await buildModelsPreset({ APERIO_LOCAL_PERF_PROFILE: "quality" }, { totalRamGB: 16 });
    assert.match(quality, /hf-repo = unsloth\/gemma-4-E4B-it-qat-GGUF:Q4_K_XL/);
    // Gemma 4 is natively vision-capable, so the preset omits the dedicated
    // VLM rather than putting two resident models into swap mode.
    assert.doesNotMatch(quality, /\[aperio-vlm\]/, "native-vision Gemma 4 does not need a dedicated VLM");
    assert.doesNotMatch(quality, /flash-attn|cache-type|n-cpu-moe/, "quality has no fast-low-vram-style flags");
  });

  test("quality: an explicit LLAMACPP_MODEL still wins over the bigger-model default", async () => {
    const ini = await buildModelsPreset({ APERIO_LOCAL_PERF_PROFILE: "quality", LLAMACPP_MODEL: "my-org/pinned-GGUF" }, { totalRamGB: 16 });
    assert.match(ini, /hf-repo = my-org\/pinned-GGUF/);
  });

  test("an unrecognized profile value falls back to balanced behavior", async () => {
    const bogus    = await buildModelsPreset({ APERIO_LOCAL_PERF_PROFILE: "ultra-turbo" }, { totalRamGB: 64 });
    const balanced = await buildModelsPreset({}, { totalRamGB: 64 });
    assert.equal(bogus, balanced);
  });
});

// =============================================================================
describe("ensureLlamaCpp", () => {

  test("resolves immediately when llama-server is already running", async () => {
    globalThis.fetch = async () => ({ ok: true });
    await ensureLlamaCpp(); // should not throw
  });

  test("publishes LLAMACPP_SERVE_CTX and LLAMACPP_CTX (~92%/-512 of served window) even on the already-running path", async () => {
    delete process.env.LLAMACPP_SERVE_CTX;
    delete process.env.LLAMACPP_CTX;
    globalThis.fetch = async () => ({ ok: true });
    await ensureLlamaCpp();

    const serveCtx = parseInt(process.env.LLAMACPP_SERVE_CTX, 10);
    const appCtx = parseInt(process.env.LLAMACPP_CTX, 10);
    assert.ok(serveCtx > 0);
    assert.equal(appCtx, Math.max(1, Math.min(Math.floor(serveCtx * 0.92), serveCtx - 512)));
  });

  test("does not overwrite an explicit LLAMACPP_SERVE_CTX / LLAMACPP_CTX", async () => {
    process.env.LLAMACPP_SERVE_CTX = "9999";
    process.env.LLAMACPP_CTX = "1234";
    globalThis.fetch = async () => ({ ok: true });
    await ensureLlamaCpp();

    assert.equal(process.env.LLAMACPP_SERVE_CTX, "9999");
    assert.equal(process.env.LLAMACPP_CTX, "1234");
  });

  test("getLlamaCppPid returns null before ensureLlamaCpp spawns anything new (attached to an already-running server)", async () => {
    globalThis.fetch = async () => ({ ok: true });
    await ensureLlamaCpp();
    assert.equal(getLlamaCppPid(), null);
  });

  test("adopts a listener discovered on the configured port so shutdown can clean it up", async () => {
    mockFetchSequence(
      { ok: true },
      jsonResponse({ data: [{ id: "aperio-main" }, { id: "aperio-vlm" }] }),
    );
    await ensureLlamaCpp(fakeSpawn(88888), fakeKill(false), () => 42424, () => true);
    assert.equal(getLlamaCppPid(), 42424);
    await stopLlamaCpp(killAndFreePort, () => null);
    assert.equal(getLlamaCppPid(), null);
  });

  test("spawns llama-server and reports the child PID when nothing is running yet, then health comes up", async () => {
    mockFetchSequence({ ok: false }, { ok: true });
    await ensureLlamaCpp(fakeSpawn(99999));
    assert.equal(getLlamaCppPid(), 99999);
  });

  test("routes spawned server stdout/stderr to a log file (not silenced) so runtime failures are diagnosable", async () => {
    mockFetchSequence({ ok: false }, { ok: true });
    let capturedOpts = null;
    const trackerSpawn = (_cmd, _args, opts) => { capturedOpts = opts; return { on: () => {}, unref: () => {}, pid: 91234 }; };

    await ensureLlamaCpp(trackerSpawn);

    assert.ok(capturedOpts, "spawn should have been called");
    assert.equal(capturedOpts.detached, true);
    // stdio must NOT be the old "ignore" — stdout+stderr go to one log fd so the
    // real reason for a failed turn (Compute error, OOM) is recoverable.
    assert.notEqual(capturedOpts.stdio, "ignore");
    assert.ok(Array.isArray(capturedOpts.stdio), `stdio should be an fd array, got ${JSON.stringify(capturedOpts.stdio)}`);
    assert.equal(capturedOpts.stdio[0], "ignore");        // stdin ignored
    assert.equal(typeof capturedOpts.stdio[1], "number");  // stdout → log fd
    assert.equal(capturedOpts.stdio[1], capturedOpts.stdio[2]); // stderr shares the same fd
    // The log file was actually created at the documented path.
    assert.ok(existsSync(SERVER_LOG_PATH));
  });

  test("throws when llama-server does not start within timeout", { timeout: 20_000 }, async (t) => {
    globalThis.fetch = async () => ({ ok: false });

    t.mock.timers.enable({ apis: ["Date", "setTimeout"] });

    const killed = [];
    const p = ensureLlamaCpp(fakeSpawn(), async (pid) => { killed.push(pid); return true; }).catch(e => e);

    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));

    t.mock.timers.tick(31_000);

    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));

    const err = await p;
    assert.ok(err instanceof Error, `Expected Error, got: ${err}`);
    assert.match(err.message, /30 s/);
    assert.deepEqual(killed, [99999], "the engine that did not get ready is stopped (F-R4-A01-4)");
    assert.equal(getLlamaCppPid(), null);
  });
});

// =============================================================================
describe("ensureLlamaCpp — preset reconciliation", () => {

  // helper: write a state file with the given preset hash and PID
  function writeStoredState(pid, preset) {
    const hash = createHash("sha256").update(preset).digest("hex");
    mkdirSync(PRESET_DIR, { recursive: true });
    writeFileSync(STATE_FILE, JSON.stringify({ pid, hash, at: Date.now() }));
  }

  test("fast return when server is up, preset hash matches, and models match", async () => {
    const preset = await buildModelsPreset({}, {});
    writeStoredState(99999, preset);

    // fetch #1: /health → ok (server up)
    // fetch #2: /v1/models → contains the expected model
    mockFetchSequence(
      { ok: true },
      jsonResponse({ data: [{ id: "aperio-main" }, { id: "aperio-vlm" }] }),
    );

    let spawnCalled = false;
    const trackerSpawn = () => { spawnCalled = true; return { on: () => {}, unref: () => {}, pid: 88888 }; };

    await ensureLlamaCpp(trackerSpawn, fakeKill(false));
    assert.equal(spawnCalled, false);
  });

  test("fast path does not throw when stored pid is null (known-unmanaged server, still matching)", async () => {
    // Regression: writeState(null, preset) is how ensureLlamaCpp records an
    // "unowned" server (see the "already running... cannot manage it" branch
    // below). A prior bug used pid=0 for this sentinel, which is a valid
    // process.kill() target with special "whole process group" semantics on
    // POSIX — calling process.kill(0, 0) in the fast-path liveness probe was
    // unintended. pid=null must be skipped instead of probed.
    const preset = await buildModelsPreset({}, {});
    writeStoredState(null, preset);

    // fetch #1: /health → ok (server up)
    // fetch #2: /v1/models → contains the expected models
    mockFetchSequence(
      { ok: true },
      jsonResponse({ data: [{ id: "aperio-main" }, { id: "aperio-vlm" }] }),
    );

    let spawnCalled = false;
    const trackerSpawn = () => { spawnCalled = true; return { on: () => {}, unref: () => {}, pid: 88888 }; };

    await assert.doesNotReject(() => ensureLlamaCpp(trackerSpawn, fakeKill(false)));
    assert.equal(spawnCalled, false);
  });

  test("kills and restarts when server model set is stale (models in preset not in server)", async () => {
    const preset = await buildModelsPreset({}, {});
    writeStoredState(99999, preset);

    // fetch #1: /health → ok
    // fetch #2: /v1/models → server only has VLM, NOT the main model
    // after kill: fetch #3: /health → false (port freed)
    // spawn poll: fetch #4: /health → true
    mockFetchSequence(
      { ok: true },
      jsonResponse({ data: [{ id: "ggml-org/Qwen2.5-VL-7B-Instruct-GGUF" }] }),
      { ok: false },
      { ok: true },
    );

    await ensureLlamaCpp(fakeSpawn(77777), fakeKill(true));
    assert.equal(getLlamaCppPid(), 77777);
  });

  test("kills and restarts when preset hash differs from stored state", async () => {
    // Write a state with a WRONG hash (hash of an empty string)
    const wrongHash = createHash("sha256").update("old-preset").digest("hex");
    mkdirSync(PRESET_DIR, { recursive: true });
    writeFileSync(STATE_FILE, JSON.stringify({ pid: 99999, hash: wrongHash, at: Date.now() }));

    // fetch #1: /health → ok
    // after kill: fetch #2: /health → false
    // spawn poll: fetch #3: /health → true
    mockFetchSequence(
      { ok: true },
      { ok: false },
      { ok: true },
    );

    await ensureLlamaCpp(fakeSpawn(77777), fakeKill(true));
    assert.equal(getLlamaCppPid(), 77777);
  });

  test("uses the live port listener when state.json contains a stale PID", async () => {
    const preset = await buildModelsPreset({}, {});
    writeStoredState(37991, preset);
    mockFetchSequence(
      { ok: true },
      jsonResponse({ data: [{ id: "aperio-main" }, { id: "aperio-vlm" }] }),
    );

    let findCalls = 0;
    const killed = [];
    const result = await ensureLlamaCpp(
      fakeSpawn(88888),
      async pid => { killed.push(pid); return false; },
      () => { findCalls++; return 37992; },
      () => true,
    );
    assert.equal(result, false, "the injected failed kill keeps the test server from restarting");
    assert.equal(findCalls, 1);
    assert.deepEqual(killed, [37992], "the live listener is reconciled, not the stale state PID");
  });

  test("returns without spawning when kill fails (different user)", async () => {
    const wrongHash = createHash("sha256").update("old-preset").digest("hex");
    mkdirSync(PRESET_DIR, { recursive: true });
    writeFileSync(STATE_FILE, JSON.stringify({ pid: 55555, hash: wrongHash, at: Date.now() }));

    // Server is up
    mockFetchSequence({ ok: true });

    let spawnCalled = false;
    const trackerSpawn = () => { spawnCalled = true; return { on: () => {}, unref: () => {}, pid: 88888 }; };

    assert.equal(await ensureLlamaCpp(trackerSpawn, fakeKill(false)), false);
    // Should NOT have spawned — stale server cannot be reconciled.
    assert.equal(spawnCalled, false);
  });

  test("reaps a stale still-recorded router group before overwriting state on a fresh spawn", async () => {
    // Down-server leak path: state.json still names a previous engine PID (e.g.
    // a router that lost its listener but not its worker group). Because the
    // server is down, the reconcile block above is skipped and writeState is
    // about to overwrite that PID — orphaning its resident workers forever.
    // ensureLlamaCpp must group-kill the prior PID before recording the new one.
    writeStoredState(31313, await buildModelsPreset({}, {}));

    // fetch #1: /health → false (server down) → straight to spawn
    // spawn poll: fetch #2: /health → true
    mockFetchSequence({ ok: false }, { ok: true });

    const killed = [];
    await ensureLlamaCpp(fakeSpawn(42424), async pid => { killed.push(pid); return true; });

    assert.ok(killed.includes(31313), "the stale prior router group was reaped before state was overwritten");
    assert.equal(getLlamaCppPid(), 42424, "the new engine is now owned");
  });

  test("does not kill a recycled stale PID whose ownership cannot be verified", async () => {
    writeStoredState(31314, await buildModelsPreset({}, {}));
    mockFetchSequence({ ok: false }, { ok: true });
    const killed = [];
    await ensureLlamaCpp(fakeSpawn(42425), async pid => { killed.push(pid); return true; }, undefined, () => false);
    assert.deepEqual(killed, [], "an unrelated process group must not be killed");
    assert.equal(getLlamaCppPid(), 42425);
  });

  test("refuses to group-kill an unmanaged process merely discovered on the port (no stored PID, not our spawn)", async () => {
    // Reset module ownership: spawn then cleanly stop so llamaCppProc is null and
    // the only PID reconciliation can find comes from the injected port scanner.
    mockFetchSequence({ ok: false }, { ok: true });
    await ensureLlamaCpp(fakeSpawn(80001));
    await stopLlamaCpp(killAndFreePort, () => null);
    assert.equal(getLlamaCppPid(), null);

    // No state file → no stored PID. Server is UP, so reconciliation runs; the
    // only PID available is from _findPid (a port scan), but _isOwnedPid reports
    // it is NOT an llama-server. It must NOT be adopted or group-killed.
    globalThis.fetch = async () => ({ ok: true });
    const killed = [];
    const result = await ensureLlamaCpp(
      fakeSpawn(80002),
      async pid => { killed.push(pid); return true; }, // _kill — must never be called
      () => 42999,   // _findPid — an unmanaged PID holds the port
      () => false,   // _isOwnedPid — not an llama-server
    );
    assert.equal(result, false, "fails closed instead of killing an unowned port holder");
    assert.deepEqual(killed, [], "a non-Aperio process must not be group-killed");
    assert.equal(getLlamaCppPid(), null, "the unmanaged PID is never adopted as owned");
  });

  test("sizes LLAMACPP_SERVE_CTX for the curated default model when LLAMACPP_MODEL is unset", async () => {
    // Reset ownership so both sizing runs take the clean unowned-return branch.
    mockFetchSequence({ ok: false }, { ok: true });
    await ensureLlamaCpp(fakeSpawn(81001));
    await stopLlamaCpp(killAndFreePort, () => null);
    assert.equal(getLlamaCppPid(), null);

    const DEFAULT_MODEL = "unsloth/gemma-4-E4B-it-qat-GGUF:Q4_K_XL";
    delete process.env.LLAMACPP_MODEL;

    // Run A: LLAMACPP_MODEL unset → sizing must resolve the curated default model.
    delete process.env.LLAMACPP_SERVE_CTX; delete process.env.LLAMACPP_CTX;
    globalThis.fetch = async () => ({ ok: true });
    await ensureLlamaCpp(fakeSpawn(81002), fakeKill(true));
    const serveUnset = parseInt(process.env.LLAMACPP_SERVE_CTX, 10);

    // Run B: LLAMACPP_MODEL pinned to the SAME model explicitly → identical sizing.
    delete process.env.LLAMACPP_SERVE_CTX; delete process.env.LLAMACPP_CTX;
    process.env.LLAMACPP_MODEL = DEFAULT_MODEL;
    await ensureLlamaCpp(fakeSpawn(81003), fakeKill(true));
    const servePinned = parseInt(process.env.LLAMACPP_SERVE_CTX, 10);

    assert.ok(serveUnset > 0, "a served window was computed");
    assert.equal(serveUnset, servePinned,
      "an unset LLAMACPP_MODEL must size the served window for the curated default model, exactly as pinning it would");
  });

  test("returns without spawning when server is up but unowned (not our spawn, no stored PID)", async () => {
    // No state file, and we need llamaCppProc to be null too (no prior spawn
    // in this module's lifetime). Since the module variable persists across
    // tests, we can't guarantee this. Instead: store an explicit PID=0 to
    // force the "unowned" branch.
    mkdirSync(PRESET_DIR, { recursive: true });
    writeFileSync(STATE_FILE, JSON.stringify({ pid: 0, hash: "x".repeat(64), at: Date.now() }));

    // Server is UP (fetch returns ok)
    mockFetchSequence({ ok: true });

    let spawnCalled = false;
    const trackerSpawn = () => { spawnCalled = true; return { on: () => {}, unref: () => {}, pid: 88888 }; };

    assert.equal(await ensureLlamaCpp(trackerSpawn, fakeKill(false)), false);
    // Should NOT have spawned — an unknown preset is unsafe to use.
    assert.equal(spawnCalled, false);

    // State should exist (writeState was called with pid=0 to suppress
    // repeated logging). It may have been overwritten by writeState.
    assert.ok(existsSync(STATE_FILE));
  });
});

// =============================================================================
// WS4 (G8): ensureVisionEngine — on-demand local vision for a cloud
// text-only provider (DeepSeek). Drives the exact same spawn/health-poll
// path as ensureLlamaCpp, against a vision-only preset, and only when
// nothing is already up.
describe("ensureVisionEngine", () => {
  test("G8.1 no-op when llama-server is already up AND genuinely serves aperio-vlm — never spawns", async () => {
    globalThis.fetch = async (url) => {
      if (String(url).endsWith("/health")) return { ok: true };
      if (String(url).endsWith("/v1/models")) return jsonResponse({ data: [{ id: "aperio-vlm" }] });
      return { ok: false };
    };
    let spawnCalled = false;
    const trackerSpawn = () => { spawnCalled = true; return { on: () => {}, unref: () => {}, pid: 60001 }; };
    await ensureVisionEngine(null, trackerSpawn);
    assert.equal(spawnCalled, false);
  });

  test("G8.1b up but NOT serving aperio-vlm (e.g. a native-vision main-only preset) — reconciles instead of silently no-op'ing", async () => {
    // health always ok; /v1/models reports only aperio-main, never aperio-vlm.
    // ensureLlamaCpp's own subsequent calls also see /health ok and the same
    // model list, so it takes its "server up but unowned, can't manage it"
    // fail-closed path — which ensureVisionEngine must now surface as a
    // thrown error rather than silently reporting success.
    globalThis.fetch = async (url) => {
      if (String(url).endsWith("/health")) return { ok: true };
      if (String(url).endsWith("/v1/models")) return jsonResponse({ data: [{ id: "aperio-main" }] });
      return { ok: false };
    };
    let spawnCalled = false;
    const trackerSpawn = () => { spawnCalled = true; return { on: () => {}, unref: () => {}, pid: 60099 }; };
    await assert.rejects(
      () => ensureVisionEngine(null, trackerSpawn),
      /could not be reconciled to serve aperio-vlm/,
    );
    assert.equal(spawnCalled, false, "an unowned foreign process must not be spawned over");
  });

  test("G8.2 cold boot writes a vision-only preset (no main model) and spawns", async () => {
    // Three /health checks before a real listener exists: ensureVisionEngine's
    // own probe, ensureLlamaCpp's own probe (it re-checks internally), then
    // the spawn poll succeeds.
    mockFetchSequence({ ok: false }, { ok: false }, { ok: true });
    let capturedArgs = null;
    const trackerSpawn = (_cmd, args) => { capturedArgs = args; return { on: () => {}, unref: () => {}, pid: 60002 }; };
    await ensureVisionEngine(null, trackerSpawn);

    assert.ok(capturedArgs, "spawn should have been called");
    assert.equal(getLlamaCppPid(), 60002);
    const preset = readFileSync(PRESET_PATH, "utf8");
    assert.match(preset, /\[aperio-vlm\]/);
    assert.doesNotMatch(preset, /\[aperio-main\]/, "vision-only preset must not include a main model entry");
    assert.match(preset, new RegExp(`hf-repo = ${DEFAULT_LOCAL_MODEL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  });

  test("G8.3 emits a progress token naming the model before the wait", async () => {
    // Three /health checks before a real listener exists, same as G8.2:
    // ensureVisionEngine's own probe, ensureLlamaCpp's own probe, then the
    // spawn poll succeeds. Fewer than 3 lets ensureLlamaCpp's own probe
    // prematurely see "already up" and take its reconcile path instead of
    // the cold-spawn path this test means to exercise.
    mockFetchSequence({ ok: false }, { ok: false }, { ok: true });
    const sent = [];
    const emitter = { send: (msg) => sent.push(msg) };
    await ensureVisionEngine(emitter, (_cmd, _args) => ({ on: () => {}, unref: () => {}, pid: 60003 }));

    assert.ok(sent.length > 0, "a progress token should have been emitted");
    const text = sent.map(s => s.text ?? "").join("");
    assert.match(text, /local vision model/i);
    assert.match(text, new RegExp(DEFAULT_LOCAL_MODEL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  });

  test("G8.4 a failure to start surfaces as a rejected promise", { timeout: 20_000 }, async (t) => {
    globalThis.fetch = async () => ({ ok: false }); // never comes up
    t.mock.timers.enable({ apis: ["Date", "setTimeout"] });

    const p = ensureVisionEngine(null, () => ({ on: () => {}, unref: () => {}, pid: 60004 }), fakeKill(true)).catch(e => e);
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    t.mock.timers.tick(31_000);
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));

    const err = await p;
    assert.ok(err instanceof Error, `expected an Error, got: ${err}`);
  });

  test("G8.5 two concurrent cold starts serialize into a single spawn — no port race", async () => {
    // Regression: two sessions each submitting a first image while the vision
    // engine is cold both used to pass the "not up yet" health check and call
    // ensureLlamaCpp() independently, spawning competing llama-server
    // processes on the same port. fetch now reports "up" (and, once up,
    // serving aperio-vlm) only once a spawn has actually happened, so a
    // second, un-serialized caller would spawn again before the first's poll
    // ever saw success. The second, serialized caller genuinely runs its own
    // verification pass once queued behind the first (see the startupQueue
    // header comment in startLlamaCpp.js) — /v1/models must answer for real
    // so that pass's "does the server already have what I need" check can
    // take the true no-op fast path instead of misreading an unparseable
    // response as a stale model set and respawning.
    let spawnCalls = 0;
    const trackerSpawn = () => { spawnCalls++; return { on: () => {}, unref: () => {}, pid: 60005 }; };
    globalThis.fetch = async (url) => {
      const up = spawnCalls > 0;
      if (String(url).endsWith("/v1/models")) return { ok: up, json: async () => ({ data: up ? [{ id: "aperio-vlm" }] : [] }) };
      return { ok: up };
    };

    await Promise.all([
      ensureVisionEngine(null, trackerSpawn),
      ensureVisionEngine(null, trackerSpawn),
    ]);

    assert.equal(spawnCalls, 1, "two concurrent cold starts must spawn llama-server exactly once");
    assert.equal(getLlamaCppPid(), 60005);
  });

  test("G8.6 a caller queued behind a DIFFERENT-preset in-flight run gets its OWN preset, not a silently-inherited one", async () => {
    // Regression: the original single-shared-promise serialization made a
    // second, DIFFERENT-preset caller silently inherit the first caller's
    // result — e.g. a DeepSeek image bridge cold-starting the vision-only
    // preset while a local wiki refresh concurrently calls the normal
    // ensureLlamaCpp() for the main(+VLM) preset. Two distinct fake preset
    // builders stand in for that mismatch; the reconciliation kill+restart
    // this exercises is the SAME machinery a real preset change already goes
    // through (hash-mismatch detection) — this only proves it now fires for
    // a QUEUED caller too, not just a later independent call.
    const presetA = () => "[*]\njinja = true\n\n[preset-a]\nhf-repo = org/a\nctx-size = 4096\n";
    const presetB = () => "[*]\njinja = true\n\n[preset-b]\nhf-repo = org/b\nctx-size = 4096\n";
    let up = false, spawnsA = 0, spawnsB = 0;
    const spawnA = () => { up = true; spawnsA++; return { on: () => {}, unref: () => {}, pid: 62001 }; };
    const spawnB = () => { up = true; spawnsB++; return { on: () => {}, unref: () => {}, pid: 62002 }; };
    const killFreeingPort = async () => { up = false; return true; }; // simulates the port actually freeing up
    globalThis.fetch = async () => ({ ok: up });

    await Promise.all([
      ensureLlamaCpp(spawnA, killFreeingPort, undefined, undefined, presetA),
      ensureLlamaCpp(spawnB, killFreeingPort, undefined, undefined, presetB),
    ]);

    assert.equal(spawnsA, 1, "the first caller's own preset must still get spawned");
    assert.equal(spawnsB, 1, "the second, different-preset caller must get its OWN spawn — not silently inherit the first caller's result");
    assert.equal(getLlamaCppPid(), 62002, "the second (different-preset) call's spawn is left owning the engine, matching what it actually asked for");
  });
});

// =============================================================================
// A2D follow-up (2026-08-30): the on-demand vision engine ensureVisionEngine
// spawns for a cloud text-only provider never idle-unloaded — it sat resident
// until app shutdown after describing a single photo. LLAMACPP_VLM_IDLE_UNLOAD_MS
// stops it after N ms with no further vision turn; the next turn restarts it
// on demand exactly as ensureVisionEngine already does for a cold cache.
describe("ensureVisionEngine — idle-unload", () => {
  afterEach(() => { delete process.env.LLAMACPP_VLM_IDLE_UNLOAD_MS; });

  test("stops the on-demand engine after LLAMACPP_VLM_IDLE_UNLOAD_MS of no further vision turn", async () => {
    process.env.LLAMACPP_VLM_IDLE_UNLOAD_MS = "50";
    mockFetchSequence({ ok: false }, { ok: false }, { ok: true });
    const trackerSpawn = () => ({ on: () => {}, unref: () => {}, pid: 63001 });
    let killedPid = null;
    const fakeKill = async (pid) => { killedPid = pid; globalThis.fetch = baselineFetch; return true; };

    await ensureVisionEngine(null, trackerSpawn, fakeKill, () => null);
    assert.equal(getLlamaCppPid(), 63001, "the on-demand engine is up");
    assert.equal(killedPid, null, "must not stop immediately after starting");

    await new Promise(r => setTimeout(r, 250)); // past the 50ms idle window
    assert.equal(killedPid, 63001, "the idle timer must auto-stop the engine it spawned");
    assert.equal(getLlamaCppPid(), null, "ownership is released once stopped");
  });

  test("a fresh vision turn before the idle window elapses re-arms the timer instead of letting it fire", async () => {
    process.env.LLAMACPP_VLM_IDLE_UNLOAD_MS = "150";
    mockFetchSequence({ ok: false }, { ok: false }, { ok: true });
    const trackerSpawn = () => ({ on: () => {}, unref: () => {}, pid: 63002 });
    let killCalls = 0;
    const fakeKill = async () => { killCalls++; return true; };

    await ensureVisionEngine(null, trackerSpawn, fakeKill, () => null);

    await new Promise(r => setTimeout(r, 90)); // partway through the window — a new turn arrives
    globalThis.fetch = async (url) => {
      if (String(url).endsWith("/health")) return { ok: true };
      if (String(url).endsWith("/v1/models")) return jsonResponse({ data: [{ id: "aperio-vlm" }] });
      return { ok: false };
    };
    await ensureVisionEngine(null, trackerSpawn, fakeKill, () => null); // no-op fast path, but must rearm

    await new Promise(r => setTimeout(r, 100)); // 190ms since start, only 100ms since rearm
    assert.equal(killCalls, 0, "a fresh turn must reset the idle clock, not let the original window fire");

    await new Promise(r => setTimeout(r, 100)); // now past the rearmed window
    assert.equal(killCalls, 1, "the rearmed timer must still fire once the (new) window elapses");
  });
});

describe("killByPid — process-group teardown", () => {
  // llama-server's router forks a child model worker into its own process group
  // (we spawn the router detached). killByPid must signal the GROUP (negative
  // PID) so the worker dies too; signaling only the router PID orphans the
  // worker, which keeps its multi-GB model resident and starves RAM across
  // restarts — the whole bug this guards against.
  test("signals the negative PID (whole group), not just the router", { skip: process.platform === "win32" && "Windows stops the whole tree with taskkill" }, async (t) => {
    const signals = [];
    t.mock.method(process, "kill", (pid, sig) => {
      signals.push([pid, sig]);
      // Report the leader dead on the first liveness probe so we don't wait out
      // the grace period.
      if (sig === 0) { const e = new Error("no such process"); e.code = "ESRCH"; throw e; }
      return true;
    });

    const ok = await killByPid(4242);
    assert.equal(ok, true, "leader confirmed gone → true");

    const term = signals.find(([, s]) => s === "SIGTERM");
    assert.ok(term, "sent a SIGTERM");
    assert.equal(term[0], -4242, "SIGTERM must target the process GROUP (negative PID)");
  });

  test("returns true when the group is already gone (ESRCH on SIGTERM)", async (t) => {
    t.mock.method(process, "kill", () => { const e = new Error("gone"); e.code = "ESRCH"; throw e; });
    assert.equal(await killByPid(4242), true);
  });

  test("ignores invalid PIDs without signaling", async (t) => {
    let called = false;
    t.mock.method(process, "kill", () => { called = true; return true; });
    assert.equal(await killByPid(0), false);
    assert.equal(await killByPid(-1), false);
    assert.equal(called, false, "never signals for a non-positive PID");
  });
});

describe("stopLlamaCpp — owner + preset guard", () => {
  // "Always stop llama on exit if we've started it and no other (non-preset)
  // models are running." Ownership = getLlamaCppPid() (the PID we spawned this
  // session); safety = no resident worker outside our preset. Uses a fake PID
  // with no real child workers, so loadedWorkerModels() is empty (all-clear).
  test("stops the server we spawned when only preset models are resident, then reports unowned", async () => {
    mockFetchSequence({ ok: false }, { ok: true });
    await ensureLlamaCpp(fakeSpawn(90001));
    assert.equal(getLlamaCppPid(), 90001, "we now own the spawned router PID");

    let killedPid = null;
    const stopped = await stopLlamaCpp(async (pid) => { killedPid = pid; globalThis.fetch = baselineFetch; return true; });
    assert.equal(stopped, true, "owned + no foreign model resident → stops");
    assert.equal(killedPid, 90001, "tears down the router PID we own");
    assert.equal(getLlamaCppPid(), null, "ownership cleared after stopping");

    // Second call: we no longer own anything → must not signal.
    let calledAgain = false;
    const again = await stopLlamaCpp(async () => { calledAgain = true; return true; });
    assert.equal(again, false, "no-op once we no longer own a server");
    assert.equal(calledAgain, false, "never signals when we don't own the server");
  });

  test("no-op (never signals) when we never spawned a server", async () => {
    globalThis.fetch = async () => ({ ok: true }); // attach to an already-running one
    await ensureLlamaCpp();                         // does not spawn → we don't own it
    assert.equal(getLlamaCppPid(), null);

    let called = false;
    const stopped = await stopLlamaCpp(async () => { called = true; return true; });
    assert.equal(stopped, false);
    assert.equal(called, false, "an attached (not-spawned) server is left running");
  });

  describe("a program on the port that Aperio did not start (F-R4-A01-1)", () => {
    const stopWith = async (portPid, isLlama) => {
      const killed = [];
      const stopped = await stopLlamaCpp(async (pid) => { killed.push(pid); globalThis.fetch = baselineFetch; return true; }, () => portPid, () => isLlama);
      return { stopped, killed };
    };
    const record = (pid) => writeFileSync(STATE_FILE, JSON.stringify({ pid, hash: "a".repeat(64), at: 1 }));

    afterEach(() => { if (existsSync(STATE_FILE)) unlinkSync(STATE_FILE); });

    test("is left running", async () => {
      if (existsSync(STATE_FILE)) unlinkSync(STATE_FILE);
      assert.deepEqual(await stopWith(42999, false), { stopped: false, killed: [] });
    });

    test("is left running when it is a llama-server of somebody else", async () => {
      record(41000);
      assert.deepEqual(await stopWith(42999, true), { stopped: false, killed: [] });
    });

    test("is left running when it got the old process number of the engine", async () => {
      record(42999);
      assert.deepEqual(await stopWith(42999, false), { stopped: false, killed: [] });
    });

    test("an engine that an earlier Aperio started and saved is stopped", async () => {
      record(42999);
      assert.deepEqual(await stopWith(42999, true), { stopped: true, killed: [42999] });
    });
  });

  // Reporting a failed teardown as success is how a leaked router+worker group
  // (multi-GB resident) went unnoticed and piled up across restarts. stopLlamaCpp
  // must surface the real kill result and keep ownership so a later stop/reconcile
  // can retry the still-live process instead of forgetting it.
  test("reports a failed teardown instead of masking it as success, and keeps ownership", async () => {
    mockFetchSequence({ ok: false }, { ok: true });
    await ensureLlamaCpp(fakeSpawn(90777));
    assert.equal(getLlamaCppPid(), 90777, "we own the spawned router PID");

    const stopped = await stopLlamaCpp(fakeKill(false), () => null);
    assert.equal(stopped, false, "a kill that did not confirm the process gone must not report success");
    assert.equal(getLlamaCppPid(), 90777, "ownership is retained so the leaked group can be retried");

    // A subsequent successful kill relinquishes ownership.
    assert.equal(await stopLlamaCpp(killAndFreePort, () => null), true);
    assert.equal(getLlamaCppPid(), null);
  });
});

describe("served context and clean stop (v2 S2.5-e/f/h, #609)", () => {
  const CUSTOM = "someone/custom-GGUF";
  const GGUF_DIR = mkdtempSync(join(tmpdir(), "aperio-609-"));
  const CACHED = join(GGUF_DIR, "custom-Q4_K_M.gguf");
  writeFileSync(CACHED, "not a real gguf");
  after(() => rmSync(GGUF_DIR, { recursive: true, force: true }));
  const servedBudget = (n) => Math.max(1, Math.min(Math.floor(n * 0.92), n - 512));

  function routeFetch({ health = () => ({ ok: true }), props = null, models = ["aperio-main", "aperio-vlm"] } = {}) {
    const calls = [];
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (isHubTreeUrl(u)) return hubTreeResponse(u);
      calls.push(u);
      if (u.endsWith("/health")) return health();
      if (u.includes("/props")) return props === null ? { ok: false } : jsonResponse({ default_generation_settings: { n_ctx: props } });
      if (u.endsWith("/v1/models")) return jsonResponse({ data: models.map(id => ({ id })) });
      return { ok: false };
    };
    return calls;
  }

  test("pickContext: the smaller of the configured cap and the model maximum", () => {
    assert.equal(pickContext({ cap: 32768, headerContext: 131072 }), 32768);
    assert.equal(pickContext({ cap: 32768, headerContext: 8192 }), 8192);
  });

  test("pickContext: no model maximum -> the cap", () => {
    assert.equal(pickContext({ cap: 16384, headerContext: null }), 16384);
    assert.equal(pickContext({ cap: 16384, headerContext: 0 }), 16384);
  });

  test("serveCtxFor: no KV math, RAM does not change the window", () => {
    const small = serveCtxFor(CUSTOM, {}, { totalRamGB: 4 }, "balanced");
    const huge = serveCtxFor(CUSTOM, {}, { totalRamGB: 512 }, "balanced");
    assert.equal(small, 32768);
    assert.equal(huge, 32768);
  });

  test("serveCtxFor: a model maximum below the cap wins", () => {
    const env = { APERIO_MODEL_FACTS_OVERRIDES: JSON.stringify({ [CUSTOM]: { sizeGB: 2, maxContext: 8192, kvBytesPerToken: 1 } }) };
    assert.equal(serveCtxFor(CUSTOM, env, { totalRamGB: 64 }, "balanced"), 8192);
  });

  test("buildModelsPreset: a 4 GiB machine still gets the capped window, and the VLM keeps its 24576 ceiling", async () => {
    const ini = await buildModelsPreset({ LLAMACPP_MODEL: DEFAULT_MODEL }, { totalRamGB: 4 });
    const main = ini.slice(ini.indexOf("[aperio-main]"), ini.indexOf("[aperio-vlm]"));
    const vlm = ini.slice(ini.indexOf("[aperio-vlm]"));
    assert.match(main, /ctx-size = 32768/);
    assert.match(vlm, /ctx-size = 24576/);
  });

  test("a fresh spawn: the n_ctx llama-server reports is the budget, even when it differs from the request", async () => {
    process.env.LLAMACPP_MODEL = CACHED;
    delete process.env.LLAMACPP_SERVE_CTX;
    delete process.env.LLAMACPP_CTX;
    let up = false;
    const calls = routeFetch({ health: () => ({ ok: up }), props: 8192 });
    const spawn = () => { up = true; return { on: () => {}, unref: () => {}, pid: 91111 }; };
    await ensureLlamaCpp(spawn);
    assert.ok(calls.some(u => u.includes("/props?model=aperio-main")), "asks the main alias for its served n_ctx");
    assert.equal(process.env.LLAMACPP_SERVE_CTX, "8192");
    assert.equal(process.env.LLAMACPP_CTX, String(servedBudget(8192)));
    await stopLlamaCpp(async () => { up = false; return true; }, () => null);
  });

  test("the already-running path also takes the served n_ctx", async () => {
    process.env.LLAMACPP_MODEL = CACHED;
    process.env.LLAMACPP_SERVE_CTX = "16384";
    delete process.env.LLAMACPP_CTX;
    const preset = await buildModelsPreset(process.env, { modelCacheDir: resolveModelCacheDir() });
    mkdirSync(PRESET_DIR, { recursive: true });
    writeFileSync(STATE_FILE, JSON.stringify({ pid: 99999, hash: createHash("sha256").update(preset).digest("hex"), at: Date.now() }));
    routeFetch({ props: 12288 });
    let spawned = false;
    await ensureLlamaCpp(() => { spawned = true; return { on: () => {}, unref: () => {}, pid: 1 }; }, fakeKill(false));
    assert.equal(spawned, false, "reuses the matching server");
    assert.equal(process.env.LLAMACPP_SERVE_CTX, "12288");
    assert.equal(process.env.LLAMACPP_CTX, String(servedBudget(12288)));
  });

  test("an unreadable /props keeps the requested window", async () => {
    process.env.LLAMACPP_MODEL = CACHED;
    delete process.env.LLAMACPP_SERVE_CTX;
    delete process.env.LLAMACPP_CTX;
    let up = false;
    routeFetch({ health: () => ({ ok: up }), props: null });
    await ensureLlamaCpp(() => { up = true; return { on: () => {}, unref: () => {}, pid: 91112 }; });
    assert.equal(process.env.LLAMACPP_SERVE_CTX, "32768");
    assert.equal(process.env.LLAMACPP_CTX, String(servedBudget(32768)));
    await stopLlamaCpp(async () => { up = false; return true; }, () => null);
  });

  test("stop: a kill that leaves the port answering is not a clean stop, and ownership stays", async () => {
    process.env.LLAMACPP_MODEL = CACHED;
    let up = false;
    routeFetch({ health: () => ({ ok: up }), props: 32768 });
    await ensureLlamaCpp(() => { up = true; return { on: () => {}, unref: () => {}, pid: 91113 }; });
    assert.equal(getLlamaCppPid(), 91113);
    const stopped = await stopLlamaCpp(fakeKill(true), () => null);
    assert.equal(stopped, false, "the port still answers /health");
    assert.equal(getLlamaCppPid(), 91113);
    assert.equal(await stopLlamaCpp(async () => { up = false; return true; }, () => null), true);
    assert.equal(getLlamaCppPid(), null);
  });
});

// =============================================================================
describe("session-scoped server log tee", () => {
  const DIR = PRESET_DIR;
  const SERVER_LOG = `${DIR}/server.log`;
  // v4-shaped ids that can never collide with a real randomUUID session log
  const ID_OLD   = "00000000-0000-4000-8000-000000000001";
  const ID_FRESH = "00000000-0000-4000-8000-000000000002";

  // DIR is this suite's isolated runtime dir, shared with the rest of the
  // file's describe blocks — preserve/restore SERVER_LOG so this block
  // doesn't clobber state an earlier describe left behind.
  let originalServerLog = null;
  before(() => {
    mkdirSync(DIR, { recursive: true });
    try { originalServerLog = readFileSync(SERVER_LOG); } catch { originalServerLog = null; }
  });
  after(() => {
    if (originalServerLog !== null) writeFileSync(SERVER_LOG, originalServerLog);
    else { try { unlinkSync(SERVER_LOG); } catch { /* never existed */ } }
  });
  afterEach(() => {
    // Unenroll any session the test left active, so its timer/state doesn't
    // bleed into the next test, then remove its file.
    for (const id of [ID_OLD, ID_FRESH]) {
      endSessionLog(id);
      try { unlinkSync(`${DIR}/${id}.log`); } catch { /* not created */ }
    }
  });

  test("beginSessionLog creates the session log immediately (visible from session start)", () => {
    writeFileSync(SERVER_LOG, "");
    beginSessionLog(ID_OLD);
    assert.ok(existsSync(`${DIR}/${ID_OLD}.log`), "log file exists as soon as the session starts");
    assert.equal(readFileSync(`${DIR}/${ID_OLD}.log`, "utf8"), "", "starts empty");
  });

  test("the tee appends server output written during the session, not before it", () => {
    writeFileSync(SERVER_LOG, "boot output before any session\n");
    beginSessionLog(ID_OLD); // catches teePos up past the boot output

    appendFileSync(SERVER_LOG, "during-session line 1\n");
    pumpServerLogTee();
    appendFileSync(SERVER_LOG, "during-session line 2\n");
    pumpServerLogTee();

    assert.equal(
      readFileSync(`${DIR}/${ID_OLD}.log`, "utf8"),
      "during-session line 1\nduring-session line 2\n",
      "session log holds only what llama-server logged during the session",
    );
  });

  test("concurrent sessions each capture output from their own start point", () => {
    writeFileSync(SERVER_LOG, "");
    beginSessionLog(ID_OLD);
    appendFileSync(SERVER_LOG, "seen only by OLD\n");
    pumpServerLogTee();

    beginSessionLog(ID_FRESH); // starts after the first line
    appendFileSync(SERVER_LOG, "seen by both\n");
    pumpServerLogTee();

    assert.equal(readFileSync(`${DIR}/${ID_OLD}.log`, "utf8"), "seen only by OLD\nseen by both\n");
    assert.equal(readFileSync(`${DIR}/${ID_FRESH}.log`, "utf8"), "seen by both\n");
  });

  test("a server restart mid-session (server.log truncated) keeps the captured log and appends the new boot output", () => {
    writeFileSync(SERVER_LOG, "old server line\n");
    beginSessionLog(ID_OLD);
    appendFileSync(SERVER_LOG, "old server work\n");
    pumpServerLogTee();

    // Server restarts: spawn reopens server.log with "w" → truncated + shorter.
    writeFileSync(SERVER_LOG, "new server boot\n");
    pumpServerLogTee();

    assert.equal(
      readFileSync(`${DIR}/${ID_OLD}.log`, "utf8"),
      "old server work\nnew server boot\n",
      "already-captured output survives the truncation; new output is appended",
    );
  });

  test("the tee strips NUL bytes so a holed server.log never yields a binary session log", () => {
    // Reproduces the real corruption: server.log with a zero-fill hole (a
    // truncation left under a stale child fd) must not turn the session log
    // binary. The tee drops the NULs; only the readable text survives.
    writeFileSync(SERVER_LOG, "");
    beginSessionLog(ID_OLD);
    const holed = Buffer.concat([Buffer.alloc(2048, 0), Buffer.from("Compute error.\n")]);
    appendFileSync(SERVER_LOG, holed);
    pumpServerLogTee();

    const out = readFileSync(`${DIR}/${ID_OLD}.log`);
    assert.equal(out.includes(0), false, "no NUL bytes reach the session log");
    assert.equal(out.toString("utf8"), "Compute error.\n");
  });

  test("endSessionLog removes an empty session log and reports false", () => {
    writeFileSync(SERVER_LOG, "unrelated\n");
    beginSessionLog(ID_OLD);        // cloud-provider session: nothing gets teed
    const kept = endSessionLog(ID_OLD);
    assert.equal(kept, false, "reports no log was kept");
    assert.equal(existsSync(`${DIR}/${ID_OLD}.log`), false);
  });

  test("endSessionLog keeps a non-empty session log and reports true", () => {
    writeFileSync(SERVER_LOG, "");
    beginSessionLog(ID_OLD);
    appendFileSync(SERVER_LOG, "a diagnostic line\n");
    const kept = endSessionLog(ID_OLD);          // drains before closing
    assert.equal(kept, true, "reports a non-empty log was kept — pairs session-keeping with real server work");
    assert.ok(existsSync(`${DIR}/${ID_OLD}.log`), "kept for the 24h retention window");
    assert.equal(readFileSync(`${DIR}/${ID_OLD}.log`, "utf8"), "a diagnostic line\n");
  });

  test("appendSessionLog records provider-side diagnostics in the active session log", () => {
    writeFileSync(SERVER_LOG, "");
    beginSessionLog(ID_OLD);
    appendSessionLog(ID_OLD, "[llamacpp] llama.cpp streamed error: Compute error.");
    assert.match(readFileSync(`${DIR}/${ID_OLD}.log`, "utf8"), /streamed error: Compute error\./);
  });

  test("appendSessionLog ignores inactive sessions", () => {
    writeFileSync(`${DIR}/${ID_FRESH}.log`, "");
    appendSessionLog(ID_FRESH, "should not be written");
    assert.equal(readFileSync(`${DIR}/${ID_FRESH}.log`, "utf8"), "");
  });

  test("deleteServerLog removes the session log and tolerates a missing one", () => {
    writeFileSync(`${DIR}/${ID_OLD}.log`, "x");
    deleteServerLog(ID_OLD);
    assert.equal(existsSync(`${DIR}/${ID_OLD}.log`), false);
    deleteServerLog(ID_OLD); // second call must not throw
  });

  test("pruneServerLogs removes only expired uuid logs, never the server's own files", () => {
    writeFileSync(SERVER_LOG, "live server log\n");
    writeFileSync(`${DIR}/${ID_OLD}.log`, "expired");
    writeFileSync(`${DIR}/${ID_FRESH}.log`, "fresh");
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    utimesSync(`${DIR}/${ID_OLD}.log`, twoDaysAgo, twoDaysAgo);

    const removed = pruneServerLogs(1);

    assert.equal(removed, 1);
    assert.equal(existsSync(`${DIR}/${ID_OLD}.log`), false, "expired session log is pruned");
    assert.equal(existsSync(`${DIR}/${ID_FRESH}.log`), true, "fresh session log survives");
    assert.equal(existsSync(SERVER_LOG), true, "server.log is never pruned");
  });

  test("pruneServerLogs clamps retention below one day to the 1-day floor", () => {
    writeFileSync(`${DIR}/${ID_FRESH}.log`, "written just now");
    const removed = pruneServerLogs(0); // 0 would otherwise expire everything instantly
    assert.equal(removed, 0);
    assert.equal(existsSync(`${DIR}/${ID_FRESH}.log`), true);
  });
});

// =============================================================================
// shouldStartOffline — cached-everything ⇒ --offline (no surprise re-downloads)
// =============================================================================
describe("shouldStartOffline", () => {
  const roots = [];
  const savedCheckUpdates = process.env.LLAMACPP_CHECK_UPDATES;
  afterEach(() => {
    while (roots.length) rmSync(roots.pop(), { recursive: true, force: true });
    if (savedCheckUpdates === undefined) delete process.env.LLAMACPP_CHECK_UPDATES;
    else process.env.LLAMACPP_CHECK_UPDATES = savedCheckUpdates;
  });

  // Minimal HF-hub-layout cache entry: refs/main → snapshots/<rev>/<file>.
  // Content is irrelevant — the gate only needs resolution, not GGUF parsing.
  function fakeCachedRepo(cacheRoot, repo, fileName) {
    const dir = join(cacheRoot, "models--" + repo.replaceAll("/", "--"));
    const snap = join(dir, "snapshots", "abc");
    mkdirSync(join(dir, "refs"), { recursive: true });
    mkdirSync(snap, { recursive: true });
    writeFileSync(join(dir, "refs", "main"), "abc");
    writeFileSync(join(snap, fileName), "weights");
  }

  function fakeCache() {
    const root = mkdtempSync(join(tmpdir(), "aperio-offline-"));
    roots.push(root);
    return root;
  }

  const PRESET_TWO_MODELS = [
    "[*]", "jinja = true", "",
    "[aperio-main]", "hf-repo = org/Main-GGUF:Q4_K_M", "ctx-size = 8192", "",
    "[aperio-vlm]", "hf-repo = org/Vlm-GGUF", "ctx-size = 8192", "",
  ].join("\n");

  test("offline when every hf-repo in the preset resolves from cache", () => {
    const cache = fakeCache();
    fakeCachedRepo(cache, "org/Main-GGUF", "Main-Q4_K_M.gguf");
    fakeCachedRepo(cache, "org/Vlm-GGUF", "Vlm-Q4_K_M.gguf");
    assert.equal(shouldStartOffline(PRESET_TWO_MODELS, cache, { LLAMACPP_CHECK_UPDATES: "off" }), true);
  });

  test("stays online when any preset model is missing from cache — its first-load download must still work", () => {
    const cache = fakeCache();
    fakeCachedRepo(cache, "org/Main-GGUF", "Main-Q4_K_M.gguf");
    assert.equal(shouldStartOffline(PRESET_TWO_MODELS, cache, { LLAMACPP_CHECK_UPDATES: "off" }), false);
  });

  test("stays online when the requested quant tag does not appear in the cached filename (llama.cpp's offline resolver would fail the load)", () => {
    const cache = fakeCache();
    fakeCachedRepo(cache, "org/Main-GGUF", "Main-Q8_0.gguf");
    fakeCachedRepo(cache, "org/Vlm-GGUF", "Vlm-Q4_K_M.gguf");
    assert.equal(shouldStartOffline(PRESET_TWO_MODELS, cache, { LLAMACPP_CHECK_UPDATES: "off" }), false);
  });

  test("quant tag matches case-insensitively with a [.-] terminator, mirroring llama.cpp's find_best_model", () => {
    const cache = fakeCache();
    fakeCachedRepo(cache, "org/Main-GGUF", "main-q4_k_m-00001-of-00002.gguf");
    fakeCachedRepo(cache, "org/Vlm-GGUF", "Vlm-Q4_K_M.gguf");
    assert.equal(shouldStartOffline(PRESET_TWO_MODELS, cache, { LLAMACPP_CHECK_UPDATES: "off" }), true);
  });

  test("looks for newer model files by default, and with LLAMACPP_CHECK_UPDATES=on", () => {
    const cache = fakeCache();
    fakeCachedRepo(cache, "org/Main-GGUF", "Main-Q4_K_M.gguf");
    fakeCachedRepo(cache, "org/Vlm-GGUF", "Vlm-Q4_K_M.gguf");
    for (const env of [{}, { LLAMACPP_CHECK_UPDATES: "" }, { LLAMACPP_CHECK_UPDATES: "on" }]) assert.equal(shouldStartOffline(PRESET_TWO_MODELS, cache, env), false);
  });

  test("a preset with no hf-repo entries never goes offline", () => {
    assert.equal(shouldStartOffline("[*]\njinja = true\n", fakeCache(), { LLAMACPP_CHECK_UPDATES: "off" }), false);
  });

  test("ensureLlamaCpp passes --offline to llama-server when the whole preset is cached, and omits it when it is not", async () => {
    const savedLlamaCache = process.env.LLAMA_CACHE;
    try {
      const cache = fakeCache();
      process.env.LLAMA_CACHE = cache;
      process.env.LLAMACPP_MODEL = "org/Main-GGUF:Q4_K_M";
      process.env.LLAMACPP_CHECK_UPDATES = "off";
      delete process.env.LLAMACPP_VLM_MODEL; // deleted config — must have no effect
      fakeCachedRepo(cache, "org/Main-GGUF", "Main-Q4_K_M.gguf");
      // The bridge is always DEFAULT_LOCAL_MODEL now — cache IT, not a
      // configured LLAMACPP_VLM_MODEL, for the preset to be fully cached.
      fakeCachedRepo(cache, DEFAULT_LOCAL_MODEL.split(":")[0], DEFAULT_LOCAL_MODEL.split("/").pop().replace(":", "-") + "-Q4_K_M.gguf");

      let capturedArgs = null;
      const trackerSpawn = (_cmd, args) => { capturedArgs = args; return { on: () => {}, unref: () => {}, pid: 90001 }; };
      mockFetchSequence({ ok: false }, { ok: true });
      await ensureLlamaCpp(trackerSpawn);
      assert.ok(capturedArgs.includes("--offline"), `fully cached preset should start offline, got: ${capturedArgs.join(" ")}`);

      // Now break the cache for the bridge model: the next start must go back online.
      rmSync(join(cache, "models--" + DEFAULT_LOCAL_MODEL.split(":")[0].replaceAll("/", "--")), { recursive: true, force: true });
      try { unlinkSync(STATE_FILE); } catch { /* keep runs independent */ }
      capturedArgs = null;
      mockFetchSequence({ ok: false }, { ok: true });
      await ensureLlamaCpp(trackerSpawn);
      assert.ok(!capturedArgs.includes("--offline"), `preset with an uncached model must not start offline, got: ${capturedArgs.join(" ")}`);
    } finally {
      if (savedLlamaCache === undefined) delete process.env.LLAMA_CACHE;
      else process.env.LLAMA_CACHE = savedLlamaCache;
    }
  });
});
