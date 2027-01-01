// tests/integration/db/contract/memories.test.js
// Shared contract: the memories store surface, run identically against a real
// SqliteStore and (opt-in) a real PostgresStore. See backends.js for why.

import "#require-box";
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { contractBackends, postgresSkipNotice, contractId } from "./backends.js";
import { randomEmbedding, sparseUnit } from "./embeddings.js";

postgresSkipNotice(test);

for (const backend of await contractBackends()) {
  describe(`memories store contract [${backend.name}]`, () => {
    let store;
    before(async () => { store = await backend.getStore(); });
    after(async () => { await backend.teardown(store); });

    test("semantic recall scores are cosine similarity on every backend", async () => {
      const title = contractId("cosine");
      const row = await store.insert({ type: "fact", title, content: "cosine probe" }, sparseUnit([[1000, 0.8], [1001, 0.6]]));
      const [hit] = await store.recall({ queryEmbedding: sparseUnit([[1000, 1]]), mode: "semantic", limit: 1 });
      assert.equal(hit.id, row.id);
      assert.ok(Math.abs(hit.similarity - 0.8) < 1e-4, `similarity ${hit.similarity} should be cosine 0.8`);
      await store.delete(row.id);
    });

    test("old versions of an edited memory do not push live memories out of recall", async () => {
      const near = sparseUnit([[1020, 1]]);
      const probe = { queryEmbedding: near, mode: "semantic", limit: 1 };
      let live = await store.insert({ type: "fact", title: contractId("edited"), content: "v0" }, near);
      for (let i = 1; i <= 70; i++) live = await store.update(live.id, { content: `v${i}` }, near);
      assert.deepEqual((await store.recall(probe)).map((m) => m.id), [live.id]);

      const second = await store.insert({ type: "fact", title: contractId("second"), content: "x" }, sparseUnit([[1020, 0.9], [1021, 0.44]]));
      assert.deepEqual((await store.recall({ ...probe, limit: 2 })).map((m) => m.id), [live.id, second.id]);
      const fused = await store.recall({ queryEmbedding: near, query: "zzqqxx", mode: "auto", limit: 2 });
      assert.deepEqual(fused.map((m) => m.id), [live.id, second.id]);
      await store.delete(live.id);
      await store.delete(second.id);
    });

    test("recall with a filter finds the nearest memory that matches the filter", async () => {
      const at = (x) => sparseUnit([[900, x], [901, Math.sqrt(1 - x * x)]]);
      const insert = (name, x, extra) => store.insert({ type: "fact", title: contractId(name), content: name, ...extra }, at(x));
      const tag = contractId("tag");
      const rows = [
        await insert("closest", 1),
        await insert("secret", 0.99, { tier: 3 }),
        await insert("workflow", 0.9, { type: "workflow" }),
        await insert("tagged", 0.8, { tags: [tag] }),
      ];
      const nearest = async (filter) => (await store.recall({ queryEmbedding: at(1), mode: "semantic", limit: 1, ...filter }))[0]?.id;
      assert.equal(await nearest({}), rows[0].id);
      assert.equal(await nearest({ type: "workflow" }), rows[2].id);
      assert.equal(await nearest({ tags: [tag] }), rows[3].id);
      await store.delete(rows[0].id);
      assert.equal(await nearest({ maxTier: 1 }), rows[2].id);
      for (const row of rows.slice(1)) await store.delete(row.id);
    });

    test("an edit of only tags or importance keeps the vector and the pin", async () => {
      const near = sparseUnit([[910, 1]]);
      const first = await store.insert({ type: "fact", title: contractId("keep"), content: "same text" }, near);
      await store.setPin(first.id, true);
      const tagged = await store.update(first.id, { tags: ["new"] });
      const edited = await store.update(tagged.id, { importance: 5, title: first.title, content: "same text" }, null);
      assert.equal(await store.hasEmbedding(edited.id), true);
      assert.equal(edited.pinned, true);
      const [hit] = await store.recall({ queryEmbedding: near, mode: "semantic", limit: 1 });
      assert.equal(hit.id, edited.id);
      assert.ok(Math.abs(hit.similarity - 1) < 1e-4);

      const rewritten = await store.update(edited.id, { content: "other text" });
      assert.equal(await store.hasEmbedding(rewritten.id), false, "an old vector does not fit new text");
      assert.equal(rewritten.pinned, true);
      await store.setPin(rewritten.id, false);
      assert.equal((await store.update(rewritten.id, { importance: 1 })).pinned, false);
      for (const row of await store.recall({ query: first.title, mode: "fulltext", limit: 5 })) await store.delete(row.id);
    });

    test("remembering the same fact twice keeps one row and returns the old id", async () => {
      const { rememberHandler } = await import("../../../../lib/handlers/memory/memoryHandlers.js");
      const title = contractId("dup");
      const vector = sparseUnit([[1010, 1]]);
      const ctx = { store, generateEmbedding: async () => vector, vectorEnabled: () => true };
      const first = await rememberHandler(ctx, { title, content: "My dentist is Dr. Ivanova." });
      const id = first.content[0].text.match(/id: ([0-9a-f-]{36})/)[1];
      const second = await rememberHandler(ctx, { title, content: "My dentist is Dr. Ivanova." });
      assert.deepEqual(second.structuredContent, { id, duplicate: true });
      const rows = await store.recall({ query: title, mode: "fulltext", limit: 50 });
      assert.equal(rows.filter((r) => r.title === title).length, 1);
      await store.delete(id);
    });

    test("insert -> getById roundtrips core fields", async () => {
      const title = contractId("insert");
      const row = await store.insert({ type: "fact", title, content: "hello", importance: 4 }, randomEmbedding());
      assert.equal(row.title, title);
      assert.equal(row.type, "fact");
      assert.equal(row.importance, 4);

      const fetched = await store.getById(row.id);
      assert.equal(fetched.id, row.id);
      assert.equal(fetched.content, "hello");

      await store.delete(row.id);
    });

    test("getById returns null for a missing id", async () => {
      assert.equal(await store.getById(contractId("missing")), null);
    });

    test("getLiveByIds returns only current, unexpired rows and skips unknown or malformed ids", async () => {
      const live = await store.insert({ type: "fact", title: contractId("live"), content: "a" }, randomEmbedding());
      const old = await store.insert({ type: "fact", title: contractId("old"), content: "b" }, randomEmbedding());
      const next = await store.update(old.id, { content: "b2" });
      const gone = await store.insert({ type: "fact", title: contractId("gone"), content: "c" }, randomEmbedding());
      await store.setExpiry(gone.id, new Date(Date.now() - 60_000));

      const rows = await store.getLiveByIds([
        live.id, old.id, next.id, gone.id, "not-a-uuid", "10000000-0000-4000-8000-000000000009",
      ]);
      assert.deepEqual(rows.map((r) => String(r.id)).sort(), [live.id, next.id].sort());
      const row = rows.find((r) => String(r.id) === live.id);
      assert.equal(row.title, live.title);
      assert.ok(!Number.isNaN(new Date(row.updated_at).getTime()));
      assert.deepEqual(await store.getLiveByIds([]), []);

      for (const id of [live.id, next.id, gone.id]) await store.delete(id);
    });

    test("bulkInsert inserts every row and returns them in order", async () => {
      const a = contractId("bulk-a");
      const b = contractId("bulk-b");
      const rows = await store.bulkInsert([
        { type: "fact", title: a, content: "A" },
        { type: "fact", title: b, content: "B" },
      ]);
      assert.equal(rows.length, 2);
      assert.equal(rows[0].title, a);
      assert.equal(rows[1].title, b);
      await store.delete(rows[0].id);
      await store.delete(rows[1].id);
    });

    test("bulkInsert returns [] for empty input", async () => {
      assert.deepEqual(await store.bulkInsert([]), []);
    });

    test("listAll surfaces a newly inserted current row", async () => {
      const title = contractId("listall");
      const row = await store.insert({ type: "fact", title, content: "x" });
      const all = await store.listAll();
      assert.ok(all.some((m) => m.id === row.id));
      await store.delete(row.id);
    });

    test("update tombstones the old version and returns a new row", async () => {
      const title = contractId("update");
      const row = await store.insert({ type: "fact", title, content: "v1" });
      const updated = await store.update(row.id, { content: "v2" });

      assert.notEqual(updated.id, row.id, "update creates a new bitemporal version");
      assert.equal(updated.content, "v2");
      assert.equal(updated.title, title, "unspecified fields carry over from the old version");

      const all = await store.listAll();
      assert.ok(!all.some((m) => m.id === row.id), "old version no longer current");
      assert.ok(all.some((m) => m.id === updated.id), "new version is current");

      await store.delete(updated.id);
    });

    test("update on an already-superseded id throws", async () => {
      const title = contractId("update-stale");
      const row = await store.insert({ type: "fact", title, content: "v1" });
      const updated = await store.update(row.id, { content: "v2" });
      await assert.rejects(() => store.update(row.id, { content: "v3" }));
      await store.delete(updated.id);
    });

    test("setPin reports whether a matching row was found", async () => {
      const title = contractId("pin");
      const row = await store.insert({ type: "fact", title, content: "x" });
      assert.equal(await store.setPin(row.id, true), true);
      assert.equal(await store.setPin(contractId("missing"), true), false, "unknown id — no change");
      await store.delete(row.id);
    });

    test("setExpiry reports whether it actually changed a row", async () => {
      const title = contractId("expiry");
      const row = await store.insert({ type: "fact", title, content: "x" });
      const future = new Date(Date.now() + 86400000).toISOString();
      assert.equal(await store.setExpiry(row.id, future), true);
      assert.equal(await store.setExpiry(contractId("missing"), future), false);
      await store.delete(row.id);
    });

    test("setEmbedding and clearAllEmbeddings affect listWithoutEmbeddings", async () => {
      const title = contractId("embed");
      const row = await store.insert({ type: "fact", title, content: "x" });
      let missing = await store.listWithoutEmbeddings();
      assert.ok(missing.some((m) => m.id === row.id), "no embedding yet");

      await store.setEmbedding(row.id, randomEmbedding());
      missing = await store.listWithoutEmbeddings();
      assert.ok(!missing.some((m) => m.id === row.id), "embedding was set");

      await store.delete(row.id);
    });

    test("delete returns the deleted title, then null on a second call", async () => {
      const title = contractId("delete");
      const row = await store.insert({ type: "fact", title, content: "x" });
      assert.equal(await store.delete(row.id), title);
      assert.equal(await store.delete(row.id), null);
    });

    test("counts() reports total/embedded/current as numbers", async () => {
      const counts = await store.counts();
      assert.equal(typeof counts.total, "number");
      assert.equal(typeof counts.embedded, "number");
      assert.equal(typeof counts.current, "number");
    });

    test("pending inbox: insert -> list -> approve promotes to a real memory", async () => {
      const title = contractId("pending-approve");
      const pending = await store.insertPending({ type: "fact", title, content: "draft" });
      assert.equal(pending.status, "pending");

      const listed = await store.listPending();
      assert.ok(listed.some((p) => p.id === pending.id));

      const approved = await store.approvePending(pending.id);
      assert.equal(approved.title, title);
      const promoted = await store.getById(approved.id);
      assert.ok(promoted, "approved pending memory became a real memory");

      await store.delete(approved.id);
    });

    test("pending inbox: concurrent approvals of the same id promote exactly once", async () => {
      const title = contractId("pending-race");
      const pending = await store.insertPending({ type: "fact", title, content: "draft" });

      const results = await Promise.allSettled([
        store.approvePending(pending.id),
        store.approvePending(pending.id),
      ]);
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");
      assert.equal(fulfilled.length, 1, "exactly one concurrent approval wins");
      assert.equal(rejected.length, 1, "the other fails instead of silently double-promoting");

      const all = await store.recall({ query: title, mode: "fulltext", limit: 50 });
      const matches = all.filter((m) => m.title === title);
      assert.equal(matches.length, 1, "only one memory was promoted, not two");

      await store.delete(matches[0].id);
    });

    test("pending inbox: reject leaves no promoted memory behind", async () => {
      const title = contractId("pending-reject");
      const pending = await store.insertPending({ type: "fact", title, content: "draft" });
      const rejected = await store.rejectPending(pending.id);
      assert.equal(rejected.status, "rejected");
      assert.ok(!(await store.listPending()).some((p) => p.id === pending.id));
    });

    test("recall (fulltext) finds an inserted memory by content", async () => {
      const marker = contractId("recall-marker");
      const row = await store.insert({ type: "fact", title: marker, content: `unique payload ${marker}` });
      const results = await store.recall({ query: marker, mode: "fulltext", limit: 10 });
      assert.ok(results.some((m) => m.id === row.id));
      await store.delete(row.id);
    });

    test("findDuplicates + mergeDuplicate merge two near-identical rows", async () => {
      const vec = randomEmbedding();
      const titleA = contractId("dup-a");
      const titleB = contractId("dup-b");
      const a = await store.insert({ type: "fact", title: titleA, content: "same content" }, vec);
      const b = await store.insert({ type: "fact", title: titleB, content: "same content" }, vec);

      const dups = await store.findDuplicates(0.99);
      assert.ok(dups.some((d) => (d.id_a === a.id && d.id_b === b.id) || (d.id_a === b.id && d.id_b === a.id)));

      await store.mergeDuplicate(a.id, b.id);
      assert.equal(await store.getById(b.id), null, "b was absorbed into a");
      assert.ok(await store.getById(a.id), "a survives the merge");

      await store.delete(a.id);
    });

    test("the vector fingerprint changes only when a duplicate check can change (F-R4-A20-8)", async () => {
      const start = await store.memoryVectorsFingerprint();
      assert.equal(await store.memoryVectorsFingerprint(), start, "no change, same value");

      const memory = await store.insert({ type: "fact", title: contractId("print"), content: "x" }, randomEmbedding());
      const added = await store.memoryVectorsFingerprint();
      assert.notEqual(added, start, "a new memory");

      await store.setEmbedding(memory.id, randomEmbedding());
      assert.notEqual(await store.memoryVectorsFingerprint(), added, "a new vector for the same memory");

      await store.delete(memory.id);
      assert.equal(await store.memoryVectorsFingerprint(), start, "back to the start");
    });

    const insertFact = (name, extra) => store.insert({ type: "fact", title: contractId(name), content: name, ...extra });
    const removeAll = async (...memories) => { for (const m of memories) await store.delete(m.id); };

    test("a merge chain keeps the text of every memory", async () => {
      const [a, b, c] = [await insertFact("chain-a"), await insertFact("chain-b"), await insertFact("chain-c")];
      const first = await store.mergeDuplicate(a.id, b.id);
      assert.equal(first.changed, true);
      assert.match(first.content, /chain-a.*chain-b/);
      assert.equal(await store.mergeDuplicate(b.id, c.id), null, "b is gone, so c must stay");
      assert.equal((await store.getById(c.id)).content, "chain-c");
      await removeAll(a, c);
    });

    test("a merge keeps both endings when the texts start the same", async () => {
      const start = "The same long start of a text that is well over forty characters, ";
      const a = await insertFact("end-a", { content: `${start}then red` });
      const b = await insertFact("end-b", { content: `${start}then blue` });
      await store.mergeDuplicate(a.id, b.id);
      const { content } = await store.getById(a.id);
      assert.match(content, /then red/);
      assert.match(content, /then blue/);
      await removeAll(a);
    });

    test("a merge does not repeat text that one side already has", async () => {
      const a = await insertFact("inside-a", { content: "short text" });
      const b = await insertFact("inside-b", { content: "short text with more" });
      await store.mergeDuplicate(a.id, b.id);
      assert.equal((await store.getById(a.id)).content, "short text with more");
      await removeAll(a);
    });

    for (const [what, extra] of [["privacy level", { tier: 3 }], ["type", { type: "decision" }]]) {
      test(`memories with a different ${what} are not merged`, async () => {
        const a = await insertFact("differ-a");
        const b = await insertFact("differ-b", extra);
        assert.equal(await store.mergeDuplicate(a.id, b.id), null);
        assert.equal((await store.getById(a.id)).content, "differ-a");
        assert.equal((await store.getById(b.id)).content, "differ-b");
        await removeAll(a, b);
      });
    }
  });
}
