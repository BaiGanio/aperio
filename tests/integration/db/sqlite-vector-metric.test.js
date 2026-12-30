import "#require-box";
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";

const DIMS = 1024;
const saved = { SQLITE_PATH: process.env.SQLITE_PATH };
let store;

function vec(...values) {
  const arr = new Array(DIMS).fill(0);
  values.forEach((v, i) => { arr[i] = v; });
  return arr;
}
const scale = (v, k) => v.map((x) => x * k);
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-4, `${actual} != ${expected}`);
const SIN = Math.sqrt(1 - 0.9 * 0.9);

before(async () => {
  process.env.SQLITE_PATH = ":memory:";
  const { SqliteStore } = await import("../../../db/sqlite.js");
  store = await SqliteStore.init();
});

after(() => {
  if (saved.SQLITE_PATH === undefined) delete process.env.SQLITE_PATH;
  else process.env.SQLITE_PATH = saved.SQLITE_PATH;
});

describe("SQLite vector search uses cosine, like Postgres", () => {
  test("wiki semantic score is the cosine similarity for unit vectors", async () => {
    await store.wiki.upsert({ slug: "cos-unit", title: "Cos unit", body_md: "b", generated_by: "t", source_hash: "h" }, vec(0.9, SIN));
    const [hit] = (await store.wiki.search({ queryEmbedding: vec(1), limit: 1, mode: "semantic" }));
    assert.equal(hit.slug, "cos-unit");
    close(hit.score, 0.9);
  });

  test("wiki semantic score ignores vector length", async () => {
    await store.wiki.upsert({ slug: "cos-unit", title: "Cos unit", body_md: "b", generated_by: "t", source_hash: "h" }, scale(vec(0.9, SIN), 3));
    const [hit] = (await store.wiki.search({ queryEmbedding: vec(2), limit: 1, mode: "semantic" }));
    close(hit.score, 0.9);
  });

  test("memory semantic search picks the nearest by cosine even when a stored vector is not unit length", async () => {
    const near = await store.insert({ type: "fact", title: "near", content: "near" }, scale(vec(0.95, Math.sqrt(1 - 0.95 * 0.95)), 5));
    await store.insert({ type: "fact", title: "far", content: "far" }, vec(0.6, 0.8));
    const [hit] = await store.recall({ queryEmbedding: vec(1), limit: 1, mode: "semantic" });
    assert.equal(hit.id, near.id);
    close(hit.similarity, 0.95);
  });
});
