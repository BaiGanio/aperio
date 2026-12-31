import "#require-box";
import { describe, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  factsForHf,
  getModelFactsCatalog,
  hydrateModelFacts,
  installModelFacts,
  modelDisplayName,
  resolveModelFacts,
} from "../../../lib/providers/model-facts.js";

const rows = [{
  alias: "test:7b",
  hf: "example/Test-7B-GGUF:Q4_K_M",
  sizeGB: 4.2,
  maxContext: 65536,
  kvBytesPerToken: 4096,
  architecture: "dense",
  activeParams: null,
  mmproj: null,
}];

afterEach(() => installModelFacts([]));

describe("database-backed model facts snapshot", () => {
  test("hydrates once from the store for synchronous consumers", async () => {
    let reads = 0;
    await hydrateModelFacts({
      async getModelFacts() {
        reads++;
        return rows;
      },
    });

    assert.equal(reads, 1);
    assert.deepEqual(getModelFactsCatalog(), { "test:7b": {
      hf: rows[0].hf,
      sizeGB: 4.2,
      maxContext: 65536,
      kvBytesPerToken: 4096,
      architecture: "dense",
    } });
    assert.equal(factsForHf("example/Test-7B-GGUF"), getModelFactsCatalog()["test:7b"]);
    assert.equal(modelDisplayName(rows[0].hf), "test:7b");
    assert.equal(resolveModelFacts("TEST:7B", { LLAMA_CACHE: "/definitely/not/a/cache" }),
      getModelFactsCatalog()["test:7b"]);
  });

  test("the size of an on-disk table is kept, so a model is sized right before its download (#660)", () => {
    const [withTable, without] = [{ ...rows[0], diskBackedGB: 10.7, kvFixedGB: 0.49 }, { ...rows[0], alias: "plain:7b", diskBackedGB: 0 }];
    const catalog = installModelFacts([withTable, without]);
    assert.equal(catalog["test:7b"].diskBackedGB, 10.7);
    assert.equal(catalog["test:7b"].kvFixedGB, 0.49);
    assert.equal("diskBackedGB" in catalog["plain:7b"], false);
  });

  test("DB-configured JSON overrides win before catalog facts", () => {
    installModelFacts(rows);
    const override = { sizeGB: 1, maxContext: 2048, kvBytesPerToken: 128 };
    const facts = resolveModelFacts(rows[0].hf, {
      LLAMA_CACHE: "/definitely/not/a/cache",
      APERIO_MODEL_FACTS_OVERRIDES: JSON.stringify({ "example/Test-7B-GGUF": override }),
    });
    assert.deepEqual(facts, override);
  });

  test("an empty snapshot falls back conservatively", () => {
    installModelFacts([]);
    const facts = resolveModelFacts("example/Unknown-GGUF", {
      LLAMA_CACHE: "/definitely/not/a/cache",
    });
    assert.equal(facts.sizeGB, 8);
    assert.equal(facts.kvBytesPerToken, 524288);
  });
});
