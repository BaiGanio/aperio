// tests/integration/db/contract/self-memory.test.js
// Shared contract: the self_memories store surface, run identically against a
// real SqliteStore and (opt-in) a real PostgresStore. See backends.js for why.

import "#require-box";
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { contractBackends, postgresSkipNotice, contractId } from "./backends.js";
import { randomEmbedding, sparseUnit } from "./embeddings.js";

postgresSkipNotice(test);

for (const backend of await contractBackends()) {
  describe(`self-memory store contract [${backend.name}]`, () => {
    let store;
    before(async () => { store = await backend.getStore(); });
    after(async () => { await backend.teardown(store); });

    test("semantic self-recall scores are cosine similarity on every backend", async () => {
      const title = contractId("self-cosine");
      const row = await store.insertSelf({ title, content: "cosine probe" }, sparseUnit([[1000, 0.8], [1001, 0.6]]));
      const [hit] = await store.recallSelf({ queryEmbedding: sparseUnit([[1000, 1]]), mode: "semantic", limit: 1 });
      assert.equal(hit.id, row.id);
      assert.ok(Math.abs(hit.similarity - 0.8) < 1e-4, `similarity ${hit.similarity} should be cosine 0.8`);
      await store.deleteSelf(row.id);
    });

    test("the retry queue writes the vector of the newest text", async (t) => {
      t.mock.timers.enable({ apis: ["setInterval"] });
      const { createEmbeddingQueue } = await import("../../../../lib/helpers/embedding-queue.js");
      const vectors = { first: sparseUnit([[920, 1]]), second: sparseUnit([[921, 1]]) };
      const title = contractId("self-queue");
      const row = await store.insertSelf({ title, content: "first" });
      let written;
      const done = new Promise((resolve) => { written = resolve; });
      const queue = createEmbeddingQueue({
        store, storeName: "self_memories",
        generateEmbedding: async (text) => vectors[text.endsWith("first") ? "first" : "second"],
        setEmbedding: async (id, vector) => { await store.setSelfEmbedding(id, vector); written(); },
      });
      queue.enqueue(row.id, `${title}. first`);
      await store.updateSelf(row.id, { content: "second" }, vectors.second);
      t.mock.timers.tick(60_000);
      await done;
      const [hit] = await store.recallSelf({ queryEmbedding: vectors.second, mode: "semantic", limit: 1 });
      assert.equal(hit.id, row.id);
      assert.ok(Math.abs(hit.similarity - 1) < 1e-4);
      queue.shutdown();
      await store.deleteSelf(row.id);
    });

    test("insertSelf -> getSelfById roundtrips core fields", async () => {
      const title = contractId("self-insert");
      const row = await store.insertSelf({ title, content: "note to self", importance: 4 }, randomEmbedding());
      assert.equal(row.title, title);
      assert.equal(row.importance, 4);

      const fetched = await store.getSelfById(row.id);
      assert.equal(fetched.title, title);

      await store.deleteSelf(row.id);
    });

    test("getSelfById returns null for a missing id", async () => {
      assert.equal(await store.getSelfById(contractId("missing")), null);
    });

    test("listSelf clamps its limit and includes a newly inserted row", async () => {
      const title = contractId("self-list");
      const row = await store.insertSelf({ title, content: "x", importance: 5 });
      const list = await store.listSelf(500); // above the 200 cap
      assert.ok(Array.isArray(list));
      assert.ok(list.length <= 200);
      assert.ok(list.some((m) => m.id === row.id));
      await store.deleteSelf(row.id);
    });

    test("updateSelf edits in place — same id, new content", async () => {
      const title = contractId("self-update");
      const row = await store.insertSelf({ title, content: "v1", importance: 3 });
      const updated = await store.updateSelf(row.id, { content: "v2", importance: 1 });
      assert.equal(updated.id, row.id, "self-memory updates in place, no versioning");
      assert.equal(updated.content, "v2");
      assert.equal(updated.importance, 1);
      await store.deleteSelf(row.id);
    });

    test("setSelfEmbedding replaces the vector without erroring", async () => {
      const title = contractId("self-embed");
      const row = await store.insertSelf({ title, content: "x" });
      await store.setSelfEmbedding(row.id, randomEmbedding());
      await store.deleteSelf(row.id);
    });

    test("deleteSelf returns the deleted title, then null on a second call", async () => {
      const title = contractId("self-delete");
      const row = await store.insertSelf({ title, content: "x" });
      assert.equal(await store.deleteSelf(row.id), title);
      assert.equal(await store.deleteSelf(row.id), null);
    });

    test("recallSelf (fulltext) finds an inserted self-memory by content", async () => {
      const marker = contractId("self-recall");
      const row = await store.insertSelf({ title: marker, content: `unique self payload ${marker}` });
      const results = await store.recallSelf({ query: marker, mode: "fulltext", limit: 10 });
      assert.ok(results.some((m) => m.id === row.id));
      await store.deleteSelf(row.id);
    });

    test("a self-memory never appears in the user recall/listAll surface", async () => {
      const marker = contractId("self-wall");
      const row = await store.insertSelf({ title: marker, content: marker, importance: 5 });
      const recall = await store.recall({ query: marker, mode: "fulltext", limit: 50 });
      const all = await store.listAll();
      assert.ok(!recall.some((m) => m.title === marker), "user recall leaked a self-note");
      assert.ok(!all.some((m) => m.title === marker), "user listAll leaked a self-note");
      await store.deleteSelf(row.id);
    });

    test("listSelfWithoutEmbeddings finds an unembedded row and excludes an embedded one (Gap 1 P1 backfill)", async () => {
      const noEmbedTitle = contractId("self-noembed");
      const embedTitle = contractId("self-embed-present");
      const noEmbed = await store.insertSelf({ title: noEmbedTitle, content: "x" });
      const withEmbed = await store.insertSelf({ title: embedTitle, content: "x" }, randomEmbedding());

      const pending = await store.listSelfWithoutEmbeddings();
      assert.ok(pending.some((r) => r.id === noEmbed.id), "unembedded row must be listed as pending");
      assert.ok(!pending.some((r) => r.id === withEmbed.id), "already-embedded row must not be listed as pending");

      await store.deleteSelf(noEmbed.id);
      await store.deleteSelf(withEmbed.id);
    });

    test("listSelfWithoutEmbeddings picks a row back up after clearAllEmbeddings", async () => {
      const title = contractId("self-cleared");
      const row = await store.insertSelf({ title, content: "x" }, randomEmbedding());
      assert.ok(!(await store.listSelfWithoutEmbeddings()).some((r) => r.id === row.id));

      await store.clearAllEmbeddings();
      const pending = await store.listSelfWithoutEmbeddings();
      assert.ok(pending.some((r) => r.id === row.id), "clearAllEmbeddings must make the row reappear as pending");

      await store.deleteSelf(row.id);
    });
  });
}
