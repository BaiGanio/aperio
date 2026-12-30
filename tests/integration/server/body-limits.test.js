import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { listen } from "../../helpers/listen.js";
import { jsonBody } from "../../../lib/server/jsonBody.js";
import { mountDataRoutes } from "../../../lib/routes/api-data.js";
import { mountMemoryRoutes } from "../../../lib/routes/api-memories.js";

const KB = 1024;

async function start(t) {
  const none = { memories: 0, wiki: 0, self_memories: 0 };
  const store = {
    importAll: async () => ({ imported: none, skipped: none, rejected: [], importedIds: [] }),
    bulkInsert: async () => {},
    listWithoutEmbeddings: async () => [],
  };
  const app = express();
  app.use(jsonBody());
  const router = express.Router();
  mountDataRoutes(router, { store });
  mountMemoryRoutes(router, { store });
  router.post("/other", (req, res) => res.json({ raw: req.rawBody.length }));
  app.use("/api", router);
  const base = await listen(t, app);
  return async (path, size) => (await fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ memories: [{ title: "T", content: "x" }], pad: "a".repeat(size) }),
  })).status;
}

test("each import route uses its own size limit", async (t) => {
  const post = await start(t);
  assert.equal(await post("/api/data/import", 300 * KB), 200);
  assert.equal(await post("/API/Data/Import/", 300 * KB), 200);
  assert.equal(await post("/api/data/import", 3 * KB * KB), 200);
  assert.equal(await post("/api/data/import", 51 * KB * KB), 413);
  assert.equal(await post("/api/memories/import", 300 * KB), 200);
  assert.equal(await post("/api/memories/import", 600 * KB), 413);
});

test("other routes keep the small limit and the raw body", async (t) => {
  const post = await start(t);
  assert.equal(await post("/api/other", 10 * KB), 200);
  assert.equal(await post("/api/other", 300 * KB), 413);
});

test("the memories import keeps the privacy level and refuses an unknown one", async (t) => {
  const saved = [];
  const app = express();
  app.use(jsonBody());
  const router = express.Router();
  mountMemoryRoutes(router, { store: { bulkInsert: async (rows) => { saved.push(...rows); }, listWithoutEmbeddings: async () => [] } });
  app.use("/api", router);
  const base = await listen(t, app);
  const memories = [{ tier: 3 }, { tags: ["local-only"] }, {}, { tier: 9 }].map((extra) => ({ title: "T", content: "x", ...extra }));
  const res = await fetch(`${base}/api/memories/import`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ memories }),
  });
  assert.deepEqual(saved.map((row) => row.tier), [3, 2, 1]);
  assert.match((await res.json()).errors[0].reason, /tier/);
});
