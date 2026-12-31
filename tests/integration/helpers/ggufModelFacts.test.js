import "#require-box";
import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "fs";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "path";
import { tmpdir } from "os";
import { cachedWeightFamilies, chatTemplateCapabilities, factsFromGgufFamily, findCachedGguf, inspectCachedModel, readGgufHeader, readGgufMetadata } from "../../../lib/helpers/ggufModelFacts.js";
import { listCachedModelRepos } from "../../../lib/helpers/modelCache.js";
import { buildModelsPreset } from "../../../lib/helpers/startLlamaCpp.js";
import { shouldStartOffline } from "../../../lib/helpers/llamacpp/models.js";

const roots = [];
afterEach(() => { while (roots.length) rmSync(roots.pop(), { recursive: true, force: true }); });

const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const str = s => { const b = Buffer.from(s); return Buffer.concat([u64(b.length), b]); };
function kv(key, type, value) {
  const encoded = type === 8 ? str(value) : u32(value);
  return Buffer.concat([str(key), u32(type), encoded]);
}
const GIB = 1024 ** 3;
function tensorInfo({ name, offset }) {
  return Buffer.concat([str(name), u32(1), u64(1), u32(0), u64(offset)]);
}
function aligned(header) {
  return Buffer.concat([header, Buffer.alloc((32 - header.length % 32) % 32)]);
}
function writeGguf(path, entries, tensors = [], dataBytes = 1024) {
  const header = Buffer.concat([Buffer.from("GGUF"), u32(3), u64(tensors.length), u64(entries.length), ...entries, ...tensors.map(tensorInfo)]);
  writeFileSync(path, Buffer.concat([aligned(header), Buffer.alloc(dataBytes)]));
}
function fixture(path, tensors = []) {
  const entries = [
    kv("general.architecture", 8, "qwen35"),
    kv("qwen35.block_count", 4, 40),
    kv("qwen35.context_length", 4, 262144),
    kv("qwen35.embedding_length", 4, 2048),
    kv("qwen35.attention.head_count", 4, 16),
    kv("qwen35.attention.head_count_kv", 4, 2),
    kv("qwen35.attention.key_length", 4, 256),
    kv("qwen35.attention.value_length", 4, 256),
    kv("qwen35.full_attention_interval", 4, 4),
    kv("qwen35.expert_count", 4, 256),
  ];
  writeGguf(path, entries, tensors);
}
function snapshotDir(cache, repoName) {
  const repo = join(cache, `models--org--${repoName}`);
  const snap = join(repo, "snapshots", "abc");
  mkdirSync(join(repo, "refs"), { recursive: true }); mkdirSync(snap, { recursive: true });
  writeFileSync(join(repo, "refs", "main"), "abc");
  return snap;
}

const kvArray = (key, values) => Buffer.concat([str(key), u32(9), u32(4), u64(values.length), ...values.map(u32)]);
function perLayerFixture(path, headsKv, slidingWindow) {
  const entries = [
    kv("general.architecture", 8, "gemma4"),
    kv("gemma4.block_count", 4, headsKv.length || 4),
    kv("gemma4.embedding_length", 4, 256),
    kv("gemma4.attention.head_count", 4, 4),
    kvArray("gemma4.attention.head_count_kv", headsKv),
    kv("gemma4.attention.key_length", 4, 64),
    kv("gemma4.attention.value_length", 4, 64),
    ...(slidingWindow ? [kv("gemma4.attention.sliding_window", 4, slidingWindow)] : []),
  ];
  writeGguf(path, entries);
}

describe("GGUF per-layer KV heads", () => {
  test("counts only global layers per token and the sliding window as fixed KV", () => {
    const root = mkdtempSync(join(tmpdir(), "aperio-gguf-")); roots.push(root);
    const path = join(root, "model.gguf"); perLayerFixture(path, [4, 4, 4, 1], 512);
    const facts = factsFromGgufFamily(path);
    assert.equal(facts.kvBytesPerToken, 1 * 128 * 2);
    assert.equal(facts.kvFixedGB, 12 * (2 * 512 + 512) * 128 * 2 / GIB);
  });

  test("sums every layer per token when there is no sliding window", () => {
    const root = mkdtempSync(join(tmpdir(), "aperio-gguf-")); roots.push(root);
    const path = join(root, "model.gguf"); perLayerFixture(path, [4, 4, 4, 1], 0);
    const facts = factsFromGgufFamily(path);
    assert.equal(facts.kvBytesPerToken, 13 * 128 * 2);
    assert.equal(facts.kvFixedGB, 0);
  });

  test("gives no facts for an empty per-layer head list", () => {
    const root = mkdtempSync(join(tmpdir(), "aperio-gguf-")); roots.push(root);
    const path = join(root, "model.gguf"); perLayerFixture(path, [], 512);
    assert.equal(factsFromGgufFamily(path), null);
  });
});

describe("GGUF KV size of sliding-window models (#660)", () => {
  function slidingFixture(heads, { shared, pattern }) {
    const root = mkdtempSync(join(tmpdir(), "aperio-gguf-")); roots.push(root);
    const path = join(root, "model.gguf");
    writeGguf(path, [
      kv("general.architecture", 8, "gemma4"),
      kv("gemma4.block_count", 4, pattern.length),
      kv("gemma4.embedding_length", 4, 2560),
      kv("gemma4.attention.head_count", 4, 8),
      Array.isArray(heads) ? kvArray("gemma4.attention.head_count_kv", heads) : kv("gemma4.attention.head_count_kv", 4, heads),
      kv("gemma4.attention.key_length", 4, 512),
      kv("gemma4.attention.value_length", 4, 512),
      kv("gemma4.attention.key_length_swa", 4, 256),
      kv("gemma4.attention.value_length_swa", 4, 256),
      kv("gemma4.attention.sliding_window", 4, 512),
      kv("gemma4.attention.shared_kv_layers", 4, shared),
      kvArray("gemma4.attention.sliding_window_pattern", pattern),
    ]);
    return factsFromGgufFamily(path);
  }
  const everySixthIsGlobal = (layers) => Array.from({ length: layers }, (_, i) => (i % 6 === 5 ? 0 : 1));

  test("gemma-4-E4B: only the global layers that own a cache grow with the context", () => {
    const facts = slidingFixture(2, { shared: 18, pattern: everySixthIsGlobal(42) });
    assert.equal(facts.kvBytesPerToken, 4 * 2 * 1024 * 2);
    assert.equal(facts.kvFixedGB * 1024, 60, "the engine reports 60 MiB for 2 slots");
    assert.equal(facts.kvBytesPerToken * 128_000 / 1024 ** 2, 2000, "the engine reports 2000 MiB for 128000 tokens");
  });

  test("per-layer heads: the sliding layers use their own smaller key and value size", () => {
    const pattern = everySixthIsGlobal(12);
    const facts = slidingFixture(pattern.map(sliding => (sliding ? 8 : 1)), { shared: 0, pattern });
    assert.equal(facts.kvBytesPerToken, 2 * 1 * 1024 * 2);
    assert.equal(facts.kvFixedGB, 10 * 8 * (2 * 512 + 512) * 512 * 2 / GIB);
  });

  test("a model with more than 64 layers is read too", () => {
    const facts = slidingFixture(2, { shared: 0, pattern: everySixthIsGlobal(72) });
    assert.equal(facts.kvBytesPerToken, 12 * 2 * 1024 * 2);
  });
});

describe("GGUF KV size of models with an attention index (#660)", () => {
  test("Qwen4: the index cache of each full layer is counted", () => {
    const root = mkdtempSync(join(tmpdir(), "aperio-gguf-")); roots.push(root);
    const path = join(root, "model.gguf");
    writeGguf(path, [
      kv("general.architecture", 8, "qwen4exp"), kv("qwen4exp.block_count", 4, 41), kv("qwen4exp.embedding_length", 4, 2048),
      kv("qwen4exp.attention.head_count", 4, 16), kv("qwen4exp.attention.head_count_kv", 4, 2),
      kv("qwen4exp.attention.key_length", 4, 256), kv("qwen4exp.attention.value_length", 4, 256),
      kv("qwen4exp.attention.indexer.key_length", 4, 128), kv("qwen4exp.full_attention_interval", 4, 4),
    ]);
    assert.equal(factsFromGgufFamily(path).kvBytesPerToken, 11 * 2 * (256 + 256 + 128) * 2);
  });

  test("Qwen3.5: the running state of the recurrent layers is counted for each slot", () => {
    const root = mkdtempSync(join(tmpdir(), "aperio-gguf-")); roots.push(root);
    const path = join(root, "model.gguf");
    const hybrid = (blocks, extra) => writeGguf(path, [
      kv("general.architecture", 8, "qwen35"), kv("qwen35.block_count", 4, blocks), kv("qwen35.embedding_length", 4, 2560),
      kv("qwen35.attention.head_count", 4, 16), kv("qwen35.attention.head_count_kv", 4, 4),
      kv("qwen35.attention.key_length", 4, 256), kv("qwen35.attention.value_length", 4, 256),
      kv("qwen35.full_attention_interval", 4, 4), kv("qwen35.ssm.conv_kernel", 4, 4),
      kv("qwen35.ssm.state_size", 4, 128), kv("qwen35.ssm.inner_size", 4, 4096), ...extra,
    ]);
    hybrid(32, []);
    assert.equal(factsFromGgufFamily(path).kvFixedGB * 1024, 100.5, "the engine reports 100.50 MiB for 2 slots");
    hybrid(33, [kv("qwen35.nextn_predict_layers", 4, 1)]);
    assert.equal(factsFromGgufFamily(path).kvFixedGB * 1024, 106.5, "with a draft layer the engine keeps 4 more rows to undo a guess");
  });

  test("recurrent layers are found in every way a header can name them", () => {
    const root = mkdtempSync(join(tmpdir(), "aperio-gguf-")); roots.push(root);
    const path = join(root, "model.gguf");
    const stateMiB = (heads, extra = []) => {
      writeGguf(path, [
        kv("general.architecture", 8, "hybrid"), kv("hybrid.block_count", 4, 4), kv("hybrid.embedding_length", 4, 256), kv("hybrid.attention.head_count", 4, 4),
        Array.isArray(heads) ? kvArray("hybrid.attention.head_count_kv", heads) : kv("hybrid.attention.head_count_kv", 4, heads),
        kv("hybrid.ssm.state_size", 4, 256), kv("hybrid.ssm.inner_size", 4, 1024), ...extra,
      ]);
      return factsFromGgufFamily(path).kvFixedGB * 1024;
    };
    const perLayerMiB = 2 * 1024 * 256 * 4 / 1024 ** 2;
    assert.equal(stateMiB([0, 0, 0, 4]), 3 * perLayerMiB, "layers without attention heads");
    assert.equal(stateMiB(4, [kvArray("hybrid.attention.recurrent_layers", [1, 1, 0, 0])]), 2 * perLayerMiB, "an explicit list");
    assert.equal(stateMiB(4, [kv("hybrid.full_attention_interval", 4, 2)]), 2 * perLayerMiB, "an interval");
  });

  test("a table file in engram/ is not a chat model", () => {
    const root = mkdtempSync(join(tmpdir(), "aperio-gguf-")); roots.push(root);
    const snap = snapshotDir(root, "Engram-GGUF");
    mkdirSync(join(snap, "engram"));
    fixture(join(snap, "Model-Q4_K_M.gguf"));
    writeFileSync(join(snap, "engram", "table-Q4_K_M.gguf"), Buffer.alloc(1024 ** 2));
    assert.equal(findCachedGguf("org/Engram-GGUF:Q4_K_M", root), join(snap, "Model-Q4_K_M.gguf"));
    assert.equal(cachedWeightFamilies(snap).length, 1);
  });
});

describe("GGUF header reading (#660)", () => {
  test("a header with many tokens needs only a few disk reads", (t) => {
    const root = mkdtempSync(join(tmpdir(), "aperio-gguf-")); roots.push(root);
    const path = join(root, "model.gguf");
    const tokens = Array.from({ length: 20_000 }, (_, i) => str(`token-${i}`));
    const vocabulary = Buffer.concat([str("tokenizer.ggml.tokens"), u32(9), u32(8), u64(tokens.length), ...tokens]);
    writeGguf(path, [vocabulary, kv("general.architecture", 8, "llama"), kv("llama.block_count", 4, 7)]);
    const read = t.mock.method(fs, "readSync");
    syncBuiltinESMExports();
    t.after(() => { read.mock.restore(); syncBuiltinESMExports(); });
    assert.equal(readGgufMetadata(path)["llama.block_count"], 7);
    assert.ok(read.mock.callCount() <= 5, `${read.mock.callCount()} reads`);
  });

  test("the facts, the chat template and the metadata come from one read of the file", (t) => {
    const root = mkdtempSync(join(tmpdir(), "aperio-gguf-")); roots.push(root);
    const path = join(root, "model.gguf"); fixture(path);
    const open = t.mock.method(fs, "openSync");
    syncBuiltinESMExports();
    t.after(() => { open.mock.restore(); syncBuiltinESMExports(); });
    factsFromGgufFamily(path); chatTemplateCapabilities(path); readGgufMetadata(path);
    assert.equal(open.mock.callCount(), 1);
    writeGguf(path, [kv("general.architecture", 8, "changed")]);
    assert.equal(readGgufMetadata(path)["general.architecture"], "changed");
  });

  test("a value longer than one read block is complete, and a cut file is refused", () => {
    const root = mkdtempSync(join(tmpdir(), "aperio-gguf-")); roots.push(root);
    const path = join(root, "model.gguf");
    const template = "x".repeat(3 * 1024 ** 2) + "end";
    writeGguf(path, [kv("tokenizer.chat_template", 8, template), kv("general.architecture", 8, "llama")]);
    assert.equal(readGgufMetadata(path)["tokenizer.chat_template"], template);
    truncateSync(path, 2 * 1024 ** 2);
    assert.throws(() => readGgufMetadata(path), /truncated GGUF header/);
  });
});

describe("GGUF model facts", () => {
  test("derives hybrid KV layers, context, architecture, and actual file size", () => {
    const root = mkdtempSync(join(tmpdir(), "aperio-gguf-")); roots.push(root);
    const path = join(root, "model.gguf"); fixture(path);
    const meta = readGgufMetadata(path);
    assert.equal(meta["qwen35.full_attention_interval"], 4);
    const facts = factsFromGgufFamily(path);
    assert.equal(facts.kvLayers, 10);
    assert.equal(facts.kvBytesPerToken, 20480);
    assert.equal(facts.maxContext, 262144);
    assert.equal(facts.architecture, "moe");
    assert.ok(facts.sizeGB > 0);
  });

  test("finds the requested quant in the Hugging Face snapshot cache", async () => {
    const cache = mkdtempSync(join(tmpdir(), "aperio-cache-")); roots.push(cache);
    const repo = join(cache, "models--org--Model-GGUF");
    const snap = join(repo, "snapshots", "abc");
    mkdirSync(join(repo, "refs"), { recursive: true }); mkdirSync(snap, { recursive: true });
    writeFileSync(join(repo, "refs", "main"), "abc");
    const blob = join(cache, "blob.gguf"); fixture(blob);
    symlinkSync(blob, join(snap, "Model-Q4_K_M.gguf"));
    assert.equal(findCachedGguf("org/Model-GGUF:Q4_K_M", cache), join(snap, "Model-Q4_K_M.gguf"));
    assert.equal(inspectCachedModel("org/Model-GGUF:Q4_K_M", cache)?.kvBytesPerToken, 20480);
    const preset = await buildModelsPreset({ LLAMACPP_MODEL: "org/Model-GGUF:Q4_K_M", LLAMACPP_SERVE_CTX: "1000000" }, { totalRamGB: 32, modelCacheDir: cache });
    assert.match(preset, /\[aperio-main\][\s\S]*?ctx-size = 262144/);
  });

  test("excludes llama.cpp auxiliary GGUFs from weight selection and cache inventory", () => {
    const cache = mkdtempSync(join(tmpdir(), "aperio-cache-")); roots.push(cache);
    const repo = join(cache, "models--org--Vision-GGUF");
    const snap = join(repo, "snapshots", "abc");
    mkdirSync(join(repo, "refs"), { recursive: true }); mkdirSync(snap, { recursive: true });
    writeFileSync(join(repo, "refs", "main"), "abc");

    const weights = join(snap, "Vision-Q4_K_M.gguf");
    fixture(weights);
    writeFileSync(join(snap, "Vision-mmproj-f32.gguf"), Buffer.alloc(statSync(weights).size + 1024));
    writeFileSync(join(snap, "Vision-mtp-draft.gguf"), Buffer.alloc(16));
    writeFileSync(join(snap, "Vision-imatrix.gguf"), Buffer.alloc(16));

    assert.equal(findCachedGguf("org/Vision-GGUF", cache), weights);
    assert.deepEqual(listCachedModelRepos(cache), [{
      repo: "org/Vision-GGUF",
      files: [{ name: "Vision-Q4_K_M.gguf", model: "org/Vision-GGUF:Q4_K_M", sizeGB: 0 }],
    }]);
  });

  test("lists a split quant in a subfolder as one model with the size of all its files", () => {
    const cache = mkdtempSync(join(tmpdir(), "aperio-cache-")); roots.push(cache);
    const snap = snapshotDir(cache, "Model-GGUF");
    writeFileSync(join(snap, "mmproj-BF16.gguf"), Buffer.alloc(16));
    mkdirSync(join(snap, "UD-IQ4_XS"));
    const first = join(snap, "UD-IQ4_XS", "Model-UD-IQ4_XS-00001-of-00002.gguf");
    const second = join(snap, "UD-IQ4_XS", "Model-UD-IQ4_XS-00002-of-00002.gguf");
    fixture(first); fixture(second);
    truncateSync(first, 2 * GIB); truncateSync(second, GIB);
    const listed = listCachedModelRepos(cache);
    assert.deepEqual(listed, [{
      repo: "org/Model-GGUF",
      files: [{ name: "Model-UD-IQ4_XS-00001-of-00002.gguf", model: "org/Model-GGUF:UD-IQ4_XS", sizeGB: 3 }],
    }]);
    assert.equal(findCachedGguf(listed[0].files[0].model, cache), first);
  });

  test("lists each cached quant of one repo with its own model id", () => {
    const cache = mkdtempSync(join(tmpdir(), "aperio-cache-")); roots.push(cache);
    const snap = snapshotDir(cache, "Model-GGUF");
    mkdirSync(join(snap, "UD-IQ4_XS"));
    fixture(join(snap, "Model-Q4_K_M.gguf"));
    fixture(join(snap, "UD-IQ4_XS", "Model-UD-IQ4_XS.gguf"));
    const ids = listCachedModelRepos(cache)[0].files.map(file => file.model);
    assert.deepEqual(ids.sort(), ["org/Model-GGUF:Q4_K_M", "org/Model-GGUF:UD-IQ4_XS"]);
  });

  test("does not list a split model when one of its files is missing", () => {
    const cache = mkdtempSync(join(tmpdir(), "aperio-cache-")); roots.push(cache);
    const snap = snapshotDir(cache, "Model-GGUF");
    mkdirSync(join(snap, "UD-IQ4_XS"));
    fixture(join(snap, "UD-IQ4_XS", "Model-UD-IQ4_XS-00001-of-00002.gguf"));
    assert.deepEqual(listCachedModelRepos(cache), []);
  });

  test("finds a quant stored in its own subfolder, as Unsloth ships large split quants", () => {
    const cache = mkdtempSync(join(tmpdir(), "aperio-cache-")); roots.push(cache);
    const repo = join(cache, "models--org--Big-GGUF");
    const snap = join(repo, "snapshots", "abc");
    mkdirSync(join(repo, "refs"), { recursive: true }); mkdirSync(join(snap, "UD-IQ4_XS"), { recursive: true });
    writeFileSync(join(repo, "refs", "main"), "abc");
    writeFileSync(join(snap, "mmproj-BF16.gguf"), Buffer.alloc(16));
    const first = join(snap, "UD-IQ4_XS", "Big-UD-IQ4_XS-00001-of-00002.gguf");
    const second = join(snap, "UD-IQ4_XS", "Big-UD-IQ4_XS-00002-of-00002.gguf");
    fixture(first); writeFileSync(second, Buffer.alloc(16));
    assert.equal(findCachedGguf("org/Big-GGUF:UD-IQ4_XS", cache), first);
    assert.equal(inspectCachedModel("org/Big-GGUF:UD-IQ4_XS", cache)?.maxContext, 262144);
    assert.equal(shouldStartOffline("hf-repo = org/Big-GGUF:UD-IQ4_XS\n", cache, {}), false);
  });

  test("a quant that is not cached gets no file and no facts from another cached quant", () => {
    const cache = mkdtempSync(join(tmpdir(), "aperio-cache-")); roots.push(cache);
    const snap = snapshotDir(cache, "Big-GGUF");
    mkdirSync(join(snap, "UD-IQ4_XS"));
    const cached = join(snap, "UD-IQ4_XS", "Big-UD-IQ4_XS.gguf");
    fixture(cached);
    assert.equal(findCachedGguf("org/Big-GGUF:UD-IQ3_XXS", cache), null);
    assert.equal(inspectCachedModel("org/Big-GGUF:UD-IQ3_XXS", cache), null);
    assert.equal(findCachedGguf("org/Big-GGUF:UD-IQ4_XS", cache), cached);
    assert.equal(findCachedGguf("org/Big-GGUF", cache), cached);
  });

  test("sums every shard when estimating split GGUF weight RAM", () => {
    const cache = mkdtempSync(join(tmpdir(), "aperio-cache-")); roots.push(cache);
    const repo = join(cache, "models--org--Split-GGUF");
    const snap = join(repo, "snapshots", "abc");
    mkdirSync(join(repo, "refs"), { recursive: true }); mkdirSync(snap, { recursive: true });
    writeFileSync(join(repo, "refs", "main"), "abc");
    const first = join(snap, "Split-Q4_K_M-00001-of-00002.gguf");
    const second = join(snap, "Split-Q4_K_M-00002-of-00002.gguf");
    fixture(first); fixture(second);
    const facts = inspectCachedModel("org/Split-GGUF:Q4_K_M", cache);
    const expected = (statSync(first).size + statSync(second).size) / 1024 ** 3;
    assert.equal(facts.sizeGB, expected);
  });

  test("reads tensor sizes from offsets, the last one up to the end of the file", () => {
    const root = mkdtempSync(join(tmpdir(), "aperio-gguf-")); roots.push(root);
    const path = join(root, "model.gguf");
    fixture(path, [{ name: "output.weight", offset: 512 }, { name: "token_embd.weight", offset: 0 }]);
    assert.deepEqual(readGgufHeader(path, { tensors: true }).tensors, [
      { name: "token_embd.weight", bytes: 512 },
      { name: "output.weight", bytes: 512 },
    ]);
    assert.deepEqual(readGgufHeader(path).tensors, []);
  });

  test("leaves a lookup table over 4 GiB out of resident weights", () => {
    const cache = mkdtempSync(join(tmpdir(), "aperio-cache-")); roots.push(cache);
    const snap = snapshotDir(cache, "Engram-GGUF");
    fixture(join(snap, "Engram-Q4_K_M.gguf"), [
      { name: "per_layer_token_embd.weight", offset: 0 },
      { name: "output.weight", offset: 5 * GIB },
    ]);
    assert.equal(inspectCachedModel("org/Engram-GGUF:Q4_K_M", cache).diskBackedGB, 5);
  });

  test("keeps a lookup table of 4 GiB or less resident, as the default gemma model has", () => {
    const cache = mkdtempSync(join(tmpdir(), "aperio-cache-")); roots.push(cache);
    const snap = snapshotDir(cache, "Gemma-GGUF");
    fixture(join(snap, "Gemma-Q4_K_M.gguf"), [
      { name: "per_layer_token_embd.weight", offset: 0 },
      { name: "output.weight", offset: 1.5 * GIB },
    ]);
    assert.equal(inspectCachedModel("org/Gemma-GGUF:Q4_K_M", cache).diskBackedGB, 0);
  });

  test("keeps a big tensor with another name resident", () => {
    const cache = mkdtempSync(join(tmpdir(), "aperio-cache-")); roots.push(cache);
    const snap = snapshotDir(cache, "Wide-GGUF");
    fixture(join(snap, "Wide-Q4_K_M.gguf"), [
      { name: "token_embd.weight", offset: 0 },
      { name: "output.weight", offset: 5 * GIB },
    ]);
    assert.equal(inspectCachedModel("org/Wide-GGUF:Q4_K_M", cache).diskBackedGB, 0);
  });

  test("reads facts from shard 1 when a bigger table shard holds only split keys", () => {
    const cache = mkdtempSync(join(tmpdir(), "aperio-cache-")); roots.push(cache);
    const snap = snapshotDir(cache, "Engram-GGUF");
    const first = join(snap, "Engram-IQ3-00001-of-00002.gguf");
    const second = join(snap, "Engram-IQ3-00002-of-00002.gguf");
    fixture(first, [{ name: "output.weight", offset: 0 }]);
    writeGguf(second, [kv("split.count", 4, 2)], [
      { name: "per_layer_token_embd.weight", offset: 0 },
      { name: "blk.0.ffn.weight", offset: 6 * GIB },
    ], 4096);
    assert.equal(findCachedGguf("org/Engram-GGUF:IQ3", cache), first);
    const facts = inspectCachedModel("org/Engram-GGUF:IQ3", cache);
    assert.equal(facts.maxContext, 262144);
    assert.equal(facts.diskBackedGB, 6);
    assert.equal(facts.sizeGB, (statSync(first).size + statSync(second).size) / GIB);
  });
});
