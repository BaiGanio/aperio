import "#require-box";
import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forgetFootprints, measuredFootprintGB, recordFootprint } from "../../../lib/helpers/llamacpp/footprints.js";
import { measurePreset, parseMemoryReport, presetSections } from "../../../lib/helpers/llamacpp/measure.js";
import { machineCapacityPct, modelFootprintGB } from "../../../lib/providers/index.js";

const WITH_DRAFT = `
srv    load_model: [mtmd] estimated worst-case memory usage of mmproj is 1134.00 MiB (took 87.12 ms)
common_memory_breakdown_print: | memory breakdown [MiB]  | total    free     self   model   context   compute    unaccounted |
common_memory_breakdown_print: |   - MTL0 (Apple M1 Pro) | 25559 = 25558 + (22891 = 19221 +    3264 +     404) +      -22890 |
common_memory_breakdown_print: |   - Host                |                  11492 = 11320 +       0 +     172                |
operator(): getting device memory data for the extra model at a context size of 128000:
common_memory_breakdown_print: | memory breakdown [MiB]  | total    free     self   model   context   compute    unaccounted |
common_memory_breakdown_print: |   - MTL0 (Apple M1 Pro) | 25559 = 25558 + (19934 = 19221 +     312 +     400) +      -19934 |
common_memory_breakdown_print: |   - Host                |                  11492 = 11320 +       0 +     172                |
load_tensors: loading model tensors, this can take a while... (load_mode = mmap)
add: tensor per_layer_token_embd.weight (size = 10986 MiB) lazy read enabled
add: tensor per_layer_token_embd.weight (size = 10986 MiB) lazy read enabled
`;
const WITHOUT_DRAFT = `
common_memory_breakdown_print: | memory breakdown [MiB]  | total    free     self   model   context   compute    unaccounted |
common_memory_breakdown_print: |   - CUDA0 (RTX 4090)    | 24564 = 24000 + ( 5833 =  2493 +    2060 +    1280) +       -5269 |
operator(): getting device memory data for the extra model at a context size of 128000:
operator(): failed to measure the memory of the extra model, fitting without it: failed to create llama_context from model
common_memory_breakdown_print: | memory breakdown [MiB]  | total    free     self   model   context   compute    unaccounted |
common_memory_breakdown_print: |   - CUDA0 (RTX 4090)    | 24564 = 24000 + ( 1000 =   500 +     250 +     250) +       -5269 |
load_tensors: loading model tensors, this can take a while... (load_mode = mmap)
`;
const TOTAL = 19221 + 3264 + 404 + 11320 + 172 - 10986 + 312 + 400 + 172 + 1134;

describe("parseMemoryReport", () => {
  test("adds the model, the draft, the picture file, and leaves out the table on disk", () => {
    assert.equal(parseMemoryReport(WITH_DRAFT).totalMiB, TOTAL);
  });

  test("a later try of the engine to fit the model is not counted as a draft", () => {
    assert.deepEqual(parseMemoryReport(WITHOUT_DRAFT), { totalMiB: 5833, draftUnknown: true });
  });

  test("an engine without a report gives nothing", () => {
    assert.equal(parseMemoryReport("error: invalid argument: --kv-unified"), null);
  });
});

test("presetSections gives the flags that the router gives to each model", () => {
  const preset = "[*]\njinja = true\nparallel = 2\nkv-unified = true\nmodels-max = 1\nflash-attn = true\n\n[aperio-main]\nhf-repo = org/A-GGUF:Q4\nctx-size = 4096\n\n[aperio-vlm]\nhf-repo = org/B-GGUF:Q8\nctx-size = 2048\nmmproj = /x/mmproj a.gguf\n";
  const shared = ["--jinja", "--parallel", "2", "--kv-unified", "--flash-attn", "true"];
  assert.deepEqual(presetSections(preset), [
    { model: "org/A-GGUF:Q4", ctx: 4096, args: [...shared, "--hf-repo", "org/A-GGUF:Q4", "--ctx-size", "4096"] },
    { model: "org/B-GGUF:Q8", ctx: 2048, args: [...shared, "--hf-repo", "org/B-GGUF:Q8", "--ctx-size", "2048", "--mmproj", "/x/mmproj a.gguf"] },
  ]);
});

describe("measurePreset", () => {
  const MODEL = "org/Model-GGUF:Q4_K_M";
  const PRESET = `[*]\nparallel = 2\n\n[aperio-main]\nhf-repo = ${MODEL}\nctx-size = 4096\n`;

  afterEach(() => forgetFootprints());

  function setup(t, output) {
    const cacheRoot = mkdtempSync(join(tmpdir(), "aperio-measure-"));
    t.after(() => rmSync(cacheRoot, { recursive: true, force: true }));
    const repo = join(cacheRoot, "models--org--Model-GGUF");
    mkdirSync(join(repo, "snapshots", "abc"), { recursive: true });
    mkdirSync(join(repo, "refs"));
    writeFileSync(join(repo, "refs", "main"), "abc");
    const weights = join(repo, "snapshots", "abc", "Model-Q4_K_M.gguf");
    writeFileSync(weights, "weights");
    const starts = [];
    const spawnEngine = (command, args) => {
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), killed: 0, kill() { this.killed++; } });
      starts.push({ command, args, child });
      setImmediate(() => output === null ? child.emit("error", new Error("ENOENT")) : child.stderr.emit("data", output));
      return child;
    };
    const ask = (over = {}) => measurePreset(PRESET, { cacheRoot, command: "engine", savePath: join(cacheRoot, "footprints.json"), spawnEngine, readVersion: async () => "v1", timeoutMs: 300, ...over });
    return { ask, starts, weights };
  }

  test("asks once, stops the engine, and the RAM math uses the answer", async (t) => {
    const { ask, starts } = setup(t, WITH_DRAFT);
    assert.equal(await ask(), 1);
    assert.equal(starts.length, 1);
    assert.equal(starts[0].child.killed, 1);
    assert.ok(starts[0].args.includes("--offline"));
    assert.equal(measuredFootprintGB(MODEL, 4096), TOTAL / 1024);
    assert.equal(modelFootprintGB(MODEL, 4096, { facts: { sizeGB: 1 }, kvScale: 1 }), TOTAL / 1024);
    const facts = { [MODEL]: { sizeGB: 1, maxContext: 4096, kvBytesPerToken: 1 } };
    const env = { LLAMACPP_SERVE_CTX: "4096", APERIO_MODEL_FACTS_OVERRIDES: JSON.stringify(facts) };
    const measured = machineCapacityPct(MODEL, env);
    forgetFootprints();
    assert.ok(measured > machineCapacityPct(MODEL, env));
  });

  test("a saved answer is used until the model file or the engine changes", async (t) => {
    const { ask, starts, weights } = setup(t, WITH_DRAFT);
    await ask();
    forgetFootprints();
    assert.equal(await ask(), 1);
    assert.equal(starts.length, 1);
    assert.equal(measuredFootprintGB(MODEL, 4096), TOTAL / 1024);
    writeFileSync(weights, "other weights");
    await ask();
    assert.equal(starts.length, 2);
    await ask({ readVersion: async () => "v2" });
    assert.equal(starts.length, 3);
  });

  for (const [name, output, over] of [["an old engine", "error: invalid argument", {}], ["a missing engine", null, {}], ["an engine with no version", "", { readVersion: async () => null }]]) {
    test(`${name} leaves Aperio's own estimate in use`, async (t) => {
      const { ask, starts } = setup(t, output);
      assert.equal(await ask(over), 0);
      assert.equal(measuredFootprintGB(MODEL, 4096), null);
      assert.ok(starts.every(({ child }) => child.killed === 1));
    });
  }

  test("a model that is not downloaded is not asked about", async (t) => {
    const { ask, starts } = setup(t, WITH_DRAFT);
    assert.equal(await ask({ cacheRoot: join(tmpdir(), "no-such-cache") }), 0);
    assert.equal(starts.length, 0);
  });
});

test("a smaller context uses the next bigger answer, a bigger one uses none", () => {
  recordFootprint("m", 8192, 4);
  recordFootprint("m", 32768, 6);
  assert.deepEqual([4096, 8192, 10000, 40000].map(ctx => measuredFootprintGB("m", ctx)), [4, 4, 6, null]);
  forgetFootprints();
});
