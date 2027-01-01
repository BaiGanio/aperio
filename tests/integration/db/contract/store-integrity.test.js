import "#require-box";
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { contractBackends, postgresSkipNotice, contractId } from "./backends.js";
import { randomEmbedding } from "./embeddings.js";

postgresSkipNotice(test);

const vectorRows = async (store) => {
  if (store.db) return store.db.prepare("SELECT count(*) AS c FROM vec_memories").get().c;
  const { rows } = await store.pool.query("SELECT count(*)::int AS c FROM memories WHERE embedding IS NOT NULL");
  return rows[0].c;
};
const sameInstant = (a, b) => assert.equal(new Date(a).toISOString(), new Date(b).toISOString());

for (const backend of await contractBackends()) {
  describe(`store integrity contract [${backend.name}]`, () => {
    let store;
    before(async () => { store = await backend.getStore(); });
    after(async () => { await backend.teardown(store); });

    test("delete removes the memory's vector", async () => {
      const before = await vectorRows(store);
      const row = await store.insert({ type: "fact", title: contractId("del"), content: "x" }, randomEmbedding());
      assert.equal(await vectorRows(store), before + 1);
      await store.delete(row.id);
      assert.equal(await vectorRows(store), before);
    });

    test("deleteByTagsAndSource removes every deleted memory's vector", async () => {
      const tag = contractId("purge");
      const before = await vectorRows(store);
      for (let i = 0; i < 3; i++) await store.insert({ type: "fact", title: contractId("p"), content: "x", tags: [tag], source: "docgraph" }, randomEmbedding());
      assert.equal(await store.deleteByTagsAndSource([tag], "docgraph"), 3);
      assert.equal(await vectorRows(store), before);
    });

    test("a content update with no new vector leaves no vector on the new version", async () => {
      const oldVec = randomEmbedding();
      const row = await store.insert({ type: "fact", title: contractId("upd"), content: "the old meaning" }, oldVec);
      const updated = await store.update(row.id, { content: "a new meaning" });
      assert.equal(await store.hasEmbedding(updated.id), false);
      const hits = await store.recall({ queryEmbedding: oldVec, mode: "semantic", limit: 50 });
      assert.ok(!hits.some((h) => h.id === updated.id || h.id === row.id), "search must not find the row by its old meaning");
      assert.ok((await store.listWithoutEmbeddings()).some((r) => r.id === updated.id), "the new version is listed for backfill");
      await store.delete(updated.id);
      await store.delete(row.id);
    });

    test("approvePending saves the vector it is given", async () => {
      const pending = await store.insertPending({ type: "fact", title: contractId("approve"), content: "from the inbox" });
      const approved = await store.approvePending(pending.id, randomEmbedding());
      assert.equal(await store.hasEmbedding(approved.id), true);
      await store.delete(approved.id);
    });

    test("a proposed memory keeps the privacy tag and can be approved with a short language name", async () => {
      const { proposeMemoryHandler } = await import("../../../../lib/handlers/memory/memoryHandlers.js");
      const title = contractId("propose");
      await proposeMemoryHandler({ store }, { title, content: "my private note", tags: ["Local-Only"], lang: "en" });
      const pending = (await store.listPending()).find((row) => row.title === title);
      assert.equal(Number(pending.tier), 2);
      assert.equal(pending.lang, "english");
      const approved = await store.approvePending(pending.id);
      assert.equal(Number((await store.getById(approved.id)).tier), 2);
      await store.delete(approved.id);
    });

    test("an old proposal with a raw language and tag is corrected when it is approved", async () => {
      const pending = await store.insertPending({ title: contractId("old-proposal"), content: "x", tags: ["local-only"], lang: "en" });
      const row = await store.getById((await store.approvePending(pending.id)).id);
      assert.equal(Number(row.tier), 2);
      assert.equal(row.lang, "english");
      await store.delete(row.id);
    });

    test("adding the local-only tag in an edit makes the memory private", async () => {
      const { updateMemoryHandler } = await import("../../../../lib/handlers/memory/memoryHandlers.js");
      const memory = await store.insert({ type: "fact", title: contractId("edit-tag"), content: "x" });
      const edit = async (id, fields) => {
        const { content } = await updateMemoryHandler({ store, vectorEnabled: () => false }, { id, ...fields });
        return store.getById(content[0].text.match(/new id: ([0-9a-f-]{36})/)[1]);
      };
      const open = await edit(memory.id, { tags: ["work"] });
      assert.equal(Number(open.tier), 1);
      const hidden = await edit(open.id, { tags: ["work", "local-only"] });
      assert.equal(Number(hidden.tier), 2);
      const still = await edit(hidden.id, { tags: [] });
      assert.equal(Number(still.tier), 2, "removing the tag does not open a private memory");
      await store.delete(still.id);
    });

    test("approvePending with no vector saves the row and lists it for backfill", async () => {
      const pending = await store.insertPending({ type: "fact", title: contractId("approve-bare"), content: "from the inbox" });
      const approved = await store.approvePending(pending.id);
      assert.equal(await store.hasEmbedding(approved.id), false);
      assert.ok((await store.listWithoutEmbeddings()).some((r) => r.id === approved.id));
      await store.delete(approved.id);
    });

    test("a private memory is never merged into an open one", async () => {
      const vector = randomEmbedding();
      const insert = (name, content, tier) => store.insert({ type: "fact", title: contractId(name), content, tier }, vector);
      const open = await insert("open", "the open text", 1);
      const hidden = await insert("hidden", "the hidden text", 3);
      const found = (await store.findDuplicates(0.99)).find((p) => [p.id_a, p.id_b].includes(open.id) && [p.id_a, p.id_b].includes(hidden.id));
      assert.deepEqual([found.tier_a, found.tier_b].map(Number).sort(), [1, 3]);
      await store.mergeDuplicate(open.id, hidden.id);
      const kept = await store.getById(open.id);
      assert.equal(kept.content, "the open text");
      assert.equal(Number(kept.tier), 1);
      assert.equal((await store.getById(hidden.id)).content, "the hidden text");
      await store.delete(open.id);
      await store.delete(hidden.id);
    });

    test("listWithoutEmbeddings can leave out private memories", async () => {
      const normal = await store.insert({ type: "fact", title: contractId("t1"), content: "x", tier: 1 }, null);
      const hidden = await store.insert({ type: "fact", title: contractId("t3"), content: "x", tier: 3 }, null);
      const ids = (rows) => rows.map((r) => r.id).filter((id) => [normal.id, hidden.id].includes(id));
      assert.deepEqual(ids(await store.listWithoutEmbeddings({ maxTier: 1 })), [normal.id]);
      assert.equal(ids(await store.listWithoutEmbeddings()).length, 2);
      await store.delete(normal.id);
      await store.delete(hidden.id);
    });

    test("export carries created_at and updated_at, and import keeps them", async () => {
      const id = randomUUID();
      const created_at = "2025-01-02T03:04:05.000Z";
      const updated_at = "2025-02-03T04:05:06.000Z";
      const result = await store.importAll({ memories: [{ id, type: "fact", title: contractId("dates"), content: "old row", created_at, updated_at }] });
      assert.equal(result.imported.memories, 1);
      const row = await store.getById(id);
      sameInstant(row.created_at, created_at);
      sameInstant(row.updated_at, updated_at);
      const exported = (await store.exportAll()).memories.find((m) => m.id === id);
      sameInstant(exported.created_at, created_at);
      sameInstant(exported.updated_at, updated_at);
      await store.delete(id);
    });

    test("export and import keep the privacy level; an old local-only tag counts as sensitive", async () => {
      const [sensitive, secret, legacy, plain] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      const row = (id, extra) => ({ id, type: "fact", title: contractId("tier"), content: "x", ...extra });
      await store.importAll({ memories: [
        row(sensitive, { tier: 2 }), row(secret, { tier: 3 }), row(legacy, { tags: ["local-only"] }), row(plain, {}),
      ] });
      const tiers = {};
      for (const id of [sensitive, secret, legacy, plain]) tiers[id] = Number((await store.getById(id)).tier);
      assert.deepEqual(tiers, { [sensitive]: 2, [secret]: 3, [legacy]: 2, [plain]: 1 });
      const exported = (await store.exportAll()).memories.find((m) => m.id === secret);
      assert.equal(Number(exported.tier), 3);
      const bad = await store.importAll({ memories: [row(randomUUID(), { tier: 7 })] });
      assert.equal(bad.rejected[0].field, "tier");
      for (const id of [sensitive, secret, legacy, plain]) await store.delete(id);
    });

    test("an import accepts short and full language names", async () => {
      const row = (lang) => ({ id: randomUUID(), type: "fact", title: contractId("lang"), content: "x", lang });
      const given = [row("en"), row("de"), row("german"), row("xx"), row(undefined)];
      await store.importAll({ memories: given });
      const langs = [];
      for (const { id } of given) { langs.push((await store.getById(id)).lang); await store.delete(id); }
      assert.deepEqual(langs, ["english", "german", "german", "english", "english"]);
    });

    test("import reports a row that breaks a rule instead of skipping it silently", async () => {
      const good = randomUUID();
      const bad = randomUUID();
      const result = await store.importAll({ memories: [
        { id: good, type: "fact", title: contractId("good"), content: "fine" },
        { id: bad, type: "fact", title: contractId("bad"), content: "importance out of range", importance: 9 },
      ] });
      assert.equal(result.imported.memories, 1);
      assert.equal(result.skipped.memories, 0);
      assert.deepEqual(result.rejected.map((r) => [r.id, r.field]), [[bad, "importance"]]);
      assert.equal(typeof result.rejected[0].why, "string");
      assert.equal(await store.getById(bad), null);
      await store.delete(good);
    });

    test("import reports a wiki source that points at a missing memory", async () => {
      const slug = contractId("wiki-src");
      const missing = randomUUID();
      const result = await store.importAll({ wiki_articles: [{ slug, title: "Sources", body_md: "body", source_memory_ids: [missing] }] });
      assert.equal(result.imported.wiki, 1);
      assert.deepEqual(result.rejected.map((r) => [r.id, r.field]), [[slug, "source_memory_ids"]]);
      assert.match(result.rejected[0].why, new RegExp(missing));
    });

    test("import lists the ids it imported, so only those get embedded", async () => {
      const existing = await store.insert({ type: "fact", title: contractId("existing"), content: "already here" });
      const fresh = randomUUID();
      const result = await store.importAll({ memories: [
        { id: existing.id, type: "fact", title: existing.title, content: existing.content },
        { id: fresh, type: "fact", title: contractId("fresh"), content: "new" },
      ] });
      assert.deepEqual(result.importedIds, [fresh]);
      await store.delete(existing.id);
      await store.delete(fresh);
    });
  });
}
