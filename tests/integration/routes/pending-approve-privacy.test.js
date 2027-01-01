import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { useEmbedder } from "../../helpers/useEmbedder.js";
import { mountMemoryRoutes } from "../../../lib/routes/api-memories.js";

test("approving a private inbox memory sends nothing to Voyage", async (t) => {
  useEmbedder(t, "voyage");
  process.env.VOYAGE_API_KEY = "test-key";
  t.after(() => { delete process.env.VOYAGE_API_KEY; });

  const realFetch = globalThis.fetch;
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (!String(url).includes("voyageai.com")) return realFetch(url, opts);
    sent.push(JSON.parse(opts.body).input[0]);
    return { ok: true, json: async () => ({ data: [{ embedding: [0.1] }] }) };
  });

  const rows = [
    { id: "open", title: "Open", content: "x", tier: 1 },
    { id: "hidden", title: "Hidden", content: "y", tier: 3 },
    { id: "tagged", title: "Tagged", content: "z", tier: 1, tags: ["local-only"] },
  ];
  const router = express.Router();
  mountMemoryRoutes(router, { store: { listPending: async () => rows, approvePending: async (id) => ({ id }) } });
  const server = express().use("/api", router).listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  t.after(() => server.close());

  for (const { id } of rows) {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/memories/pending/${id}/approve`, { method: "POST" });
    assert.equal(res.status, 200);
  }
  assert.deepEqual(sent, ["Open. x"]);
});
