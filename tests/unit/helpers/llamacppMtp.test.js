import "#require-box";
import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { mtpPresetLines, serverKnowsMtp, supportsMtp } from "../../../lib/helpers/llamacpp/mtp.js";
import { buildModelsPreset, buildVisionOnlyPreset } from "../../../lib/helpers/llamacpp/preset.js";

const MTP_LINES = ["spec-type = draft-mtp", "spec-draft-n-max = 3"];
const MODEL = "org/Model-GGUF:Q4_K_M";
const roots = [];
afterEach(() => { while (roots.length) rmSync(roots.pop(), { recursive: true, force: true }); });

const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const str = s => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);
const numberKv = (key, value) => Buffer.concat([str(`qwen35.${key}`), u32(4), u32(value)]);

function ggufBytes(tensorNames) {
  const entries = [
    Buffer.concat([str("general.architecture"), u32(8), str("qwen35")]),
    numberKv("block_count", 2), numberKv("embedding_length", 8), numberKv("attention.head_count", 2),
  ];
  const tensors = tensorNames.map(name => Buffer.concat([str(name), u32(1), u64(1), u32(0), u64(0)]));
  return Buffer.concat([Buffer.from("GGUF"), u32(3), u64(tensors.length), u64(entries.length), ...entries, ...tensors, Buffer.alloc(64)]);
}

function cacheWith(files) {
  const modelCacheDir = mkdtempSync(join(tmpdir(), "aperio-mtp-"));
  roots.push(modelCacheDir);
  const repo = join(modelCacheDir, "models--org--Model-GGUF");
  const snapshot = join(repo, "snapshots", "abc");
  mkdirSync(snapshot, { recursive: true });
  mkdirSync(join(repo, "refs"));
  writeFileSync(join(repo, "refs", "main"), "abc");
  for (const [name, tensors] of Object.entries(files)) writeFileSync(join(snapshot, name), ggufBytes(tensors));
  return { modelCacheDir, totalRamGB: 32, serverKnowsMtp: () => true };
}

const headInside = () => cacheWith({ "Model-Q4_K_M.gguf": ["blk.0.attn_q.weight", "blk.1.nextn.eh_proj.weight"] });
const drafterBeside = () => cacheWith({ "Model-Q4_K_M.gguf": ["blk.0.attn_q.weight"], "mtp-Model.gguf": ["nextn.pre_projection.weight"] });
const plain = () => cacheWith({ "Model-Q4_K_M.gguf": ["blk.0.attn_q.weight"] });

describe("MTP drafting", () => {
  test("a head inside the weights turns drafting on", () => {
    assert.deepEqual(mtpPresetLines(MODEL, {}, headInside()), MTP_LINES);
  });

  test("a head in a later shard turns drafting on", () => {
    const hardware = cacheWith({
      "Model-Q4_K_M-00001-of-00002.gguf": ["blk.0.attn_q.weight"],
      "Model-Q4_K_M-00002-of-00002.gguf": ["blk.1.nextn.eh_proj.weight"],
    });
    assert.equal(supportsMtp(MODEL, {}, hardware), true);
  });

  test("a drafter file beside the weights turns drafting on", () => {
    assert.deepEqual(mtpPresetLines(MODEL, {}, drafterBeside()), MTP_LINES);
  });

  test("a model with neither signal gets no drafting, whatever its name says", () => {
    assert.deepEqual(mtpPresetLines(MODEL, {}, plain()), []);
  });

  test("a model that is not cached gets no drafting", () => {
    assert.deepEqual(mtpPresetLines("org/Absent-MTP-GGUF:Q4_K_M", {}, plain()), []);
  });

  test("off removes drafting for both kinds", () => {
    for (const hardware of [headInside(), drafterBeside()]) {
      assert.deepEqual(mtpPresetLines(MODEL, { LLAMACPP_MTP: " OFF " }, hardware), []);
    }
  });

  test("a llama-server that does not know MTP gets no drafting keys", () => {
    assert.deepEqual(mtpPresetLines(MODEL, {}, { ...headInside(), serverKnowsMtp: () => false }), []);
  });

  test("the llama-server help text decides, and is read once per binary", () => {
    let runs = 0;
    const help = text => () => { runs += 1; return Buffer.from(text); };
    assert.equal(serverKnowsMtp("new-server", help("--spec-type none,draft-mtp")), true);
    assert.equal(serverKnowsMtp("new-server", help("")), true);
    assert.equal(serverKnowsMtp("old-server", help("--ctx-size N")), false);
    assert.equal(runs, 2);
  });

  test("a llama-server that cannot run counts as not knowing MTP", () => {
    assert.equal(serverKnowsMtp("missing-server", () => { throw new Error("ENOENT"); }), false);
  });

  test("the main model section carries the drafting keys and the vision bridge does not", async () => {
    const hardware = headInside();
    const ini = await buildModelsPreset({ LLAMACPP_MODEL: MODEL }, hardware);
    const sections = ini.split(/^(?=\[)/m);
    assert.match(sections.find(s => s.startsWith("[aperio-main]")), /spec-type = draft-mtp\nspec-draft-n-max = 3\n/);
    assert.doesNotMatch(sections.find(s => s.startsWith("[aperio-vlm]")), /spec-/);
    assert.doesNotMatch(buildVisionOnlyPreset({}, hardware), /spec-/);
  });
});
