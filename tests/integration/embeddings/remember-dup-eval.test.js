import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG } from "../../../lib/config.js";

const FIXTURES = fileURLToPath(new URL("../../fixtures/remember-dup/", import.meta.url));
const { cases } = JSON.parse(await readFile(join(FIXTURES, "remember-dup.json"), "utf8"));
const { memories } = JSON.parse(await readFile(join(FIXTURES, "memories.json"), "utf8"));
const BAR = Number(CONFIG.find((e) => e.key === "APERIO_REMEMBER_DUP_SCORE").default);
const MODEL = "mixedbread-ai/mxbai-embed-large-v1";
const CACHE = (process.env.TRANSFORMERS_CACHE || "~/.cache/aperio/transformers").replace(/^~(?=\/|$)/, homedir());
const gate = existsSync(join(CACHE, MODEL, "onnx")) ? {} : { skip: `${MODEL} is not in ${CACHE}` };

const by = (label) => cases.filter((c) => c.label === label);
const contentOf = (text) => text.replace(/^.*?remember(\s+that)?\s*:?\s*/i, "").replace(/\s+(Thanks|That is all)\.$/, "");
const titleOf = (content) => content.split(/\s+/).filter(Boolean).slice(0, 8).join(" ");

test("fixture shape: 30 save, 4 duplicate, unique ids", () => {
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  assert.equal(by("save").length, 30);
  assert.equal(by("duplicate").length, 4);
});

describe("remember duplicate bar, real embedder, v1 text shape (title. content)", gate, () => {
  const env = {};
  let store;
  let generateEmbedding;
  let rememberHandler;
  let ctx;

  before(async () => {
    for (const key of ["SQLITE_PATH", "EMBEDDING_DIMS", "EMBEDDING_PROVIDER"]) env[key] = process.env[key];
    process.env.SQLITE_PATH = ":memory:";
    process.env.EMBEDDING_DIMS = "1024";
    process.env.EMBEDDING_PROVIDER = "transformers";
    ({ generateEmbedding } = await import("../../../lib/helpers/embeddings.js"));
    ({ rememberHandler } = await import("../../../lib/handlers/memory/memoryHandlers.js"));
    const { SqliteStore } = await import("../../../db/sqlite.js");
    store = await SqliteStore.init();
    for (const m of memories.filter((row) => row.seed !== false)) {
      await store.insert({ type: m.type, title: m.title, content: m.content }, await generateEmbedding(`${m.title}. ${m.content}`));
    }
    ctx = { store, generateEmbedding, vectorEnabled: () => true };
  });

  after(async () => {
    await store?.close?.();
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  const nearest = async (text) => {
    const content = contentOf(text);
    const embedding = await generateEmbedding(`${titleOf(content)}. ${content}`);
    const [hit] = await store.recall({ queryEmbedding: embedding, mode: "semantic", limit: 1 });
    return { title: hit?.title, score: hit?.similarity ?? 0 };
  };

  test("the bar sits in the gap: every duplicate scores at or above it, every new fact below it", async (t) => {
    const dup = [];
    for (const c of by("duplicate")) dup.push({ id: c.id, want: c.duplicateOf, ...(await nearest(c.text)) });
    const save = [];
    for (const c of by("save")) save.push({ id: c.id, ...(await nearest(c.text)) });
    const saveMax = save.reduce((m, x) => (x.score > m.score ? x : m));
    t.diagnostic(JSON.stringify({ bar: BAR, dup: dup.map((d) => [d.id, +d.score.toFixed(3)]), saveMax: [saveMax.id, +saveMax.score.toFixed(3)] }));
    for (const d of dup) {
      assert.equal(d.title, d.want, `${d.id} finds its seeded row`);
      assert.ok(d.score >= BAR, `${d.id}: ${d.score} >= ${BAR}`);
    }
    for (const s of save) assert.ok(s.score < BAR, `${s.id}: ${s.score} < ${BAR}`);
  });

  test("remember returns duplicate: true for every duplicate case and saves no row", async () => {
    const before = (await store.listAll()).length;
    for (const c of by("duplicate")) {
      const content = contentOf(c.text);
      const r = await rememberHandler(ctx, { title: titleOf(content), content });
      assert.equal(r.structuredContent?.duplicate, true, c.id);
    }
    assert.equal((await store.listAll()).length, before);
  });
});
