// tests/integration/db/contract/wiki.test.js
// Shared contract: wiki articles, run identically against a real SqliteStore
// and (opt-in) a real PostgresStore. See backends.js for why.
//
// Postgres has no store.wiki/store.selfWiki sub-store — its wiki logic lives
// in lib/handlers/wiki/wikiQueries.js as raw SQL behind `if (store.wiki) {...}
// else {...}` branches. Two coverage layers follow from that split:
//   1. Store-level: proposeWikiDraft/listWikiDrafts/publishWikiDraft exist
//      symmetrically on both stores (top-level convenience methods), so they
//      get the normal loop-driven contract test like every other domain.
//   2. Handler-level: the read path (search/list/get — hybrid RRF ranking,
//      tag/status filters) is the more complex, more drift-prone logic, and
//      it only exists unified in lib/handlers/wiki/wikiQueries.js. Those tests
//      call the wikiQueries functions directly against each real store.
// Self-wiki is out of scope here — see the follow-up GitHub issue.

import "#require-box";
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { useEmbedder } from "../../../helpers/useEmbedder.js";
import { contractBackends, postgresSkipNotice, contractId } from "./backends.js";
import { randomEmbedding } from "./embeddings.js";
import { searchArticles, listArticles, getArticle } from "../../../../lib/handlers/wiki/wikiQueries.js";

postgresSkipNotice(test);

const generateEmbedding = async () => randomEmbedding();

for (const backend of await contractBackends()) {
  describe(`wiki store contract [${backend.name}]`, () => {
    let store;
    before(async () => { store = await backend.getStore(); });
    after(async () => { await backend.teardown(store); });

    test("wiki_write links live source memories and drops tombstoned or unknown ids", async () => {
      const { wikiWriteHandler } = await import("../../../../lib/handlers/wiki/wikiHandlers.js");
      const live = await store.insert({ type: "fact", title: contractId("src-live"), content: "a" }, randomEmbedding());
      const old = await store.insert({ type: "fact", title: contractId("src-old"), content: "b" }, randomEmbedding());
      const next = await store.update(old.id, { content: "b2" });
      const slug = contractId("wiki-src");

      const result = await wikiWriteHandler({ store, generateEmbedding }, {
        slug, title: "Sourced", body_md: "# body",
        source_memory_ids: [live.id, old.id, "10000000-0000-4000-8000-000000000009"],
      });
      const text = result.content[0].text;
      assert.match(text, /sources: 1/);
      assert.match(text, /2 unrecognized source id\(s\) omitted/);

      const article = await getArticle(store, slug);
      assert.deepEqual(article.sources.map((s) => ({ id: String(s.id), title: s.title })), [{ id: live.id, title: live.title }]);

      for (const id of [live.id, next.id]) await store.delete(id);
    });

    test("search applies the status and tag filters in every mode, before the limit", async () => {
      const word = contractId("filterword").replaceAll("-", "");
      const near = new Array(1024).fill(0); near[930] = 1;
      const embed = async () => near;
      const { wikiWriteHandler } = await import("../../../../lib/handlers/wiki/wikiHandlers.js");
      const prefix = contractId("wiki-filter");
      const write = (name, tags, body = word) => wikiWriteHandler({ store, generateEmbedding: embed }, { slug: `${prefix}-${name}`, title: name, body_md: body, tags });
      for (let i = 0; i < 65; i++) await write(`noise${i}`, ["noise"], `${word} ${word} ${word}`);
      await write("red", ["red", "x"]);
      await write("blue", ["blue"]);
      await write("old", ["red"]);
      const setStatus = (name, status) => (store.pool
        ? store.pool.query("UPDATE wiki_articles SET status = $1 WHERE slug = $2", [status, `${prefix}-${name}`])
        : store.db.prepare("UPDATE wiki_articles SET status = ? WHERE slug = ?").run(status, `${prefix}-${name}`));
      await setStatus("old", "archived");
      await setStatus("blue", "stale");
      const find = async (args) => (await searchArticles(store, embed, { query: word, limit: 25, ...args }))
        .filter((row) => row.slug.startsWith(prefix)).map((row) => row.slug.slice(prefix.length + 1)).sort();
      for (const mode of ["auto", "fulltext", "semantic"]) {
        assert.deepEqual(await find({ mode, tags: ["red", "blue"] }), ["blue", "red"], mode);
        assert.deepEqual(await find({ mode, tags: ["red"] }), ["red"], `${mode}: archived is hidden`);
        assert.deepEqual(await find({ mode, status: "archived" }), ["old"], mode);
        assert.deepEqual(await find({ mode, status: "stale" }), ["blue"], mode);
        assert.deepEqual(await find({ mode, tags: ["nothing"] }), [], mode);
      }
      assert.deepEqual(await searchArticles(store, async () => null, { query: "???" }), []);
    });

    test("a write for an old revision is refused and changes nothing", async () => {
      const { wikiWriteHandler } = await import("../../../../lib/handlers/wiki/wikiHandlers.js");
      const slug = contractId("wiki-revision");
      const write = async (body_md, expected_revision) => (await wikiWriteHandler({ store, generateEmbedding }, { slug, title: "R", body_md, expected_revision })).content[0].text;
      await write("one");
      await write("two");
      assert.match(await write("from an old reader", 1), /❌.*changed/);
      const article = await getArticle(store, slug);
      assert.deepEqual([article.body_md, article.revision], ["two", 2]);
      assert.match(await write("three", 2), /✅/);
    });

    test("an edit of a memory marks its articles as stale and links them to the new version", async () => {
      const { wikiWriteHandler } = await import("../../../../lib/handlers/wiki/wikiHandlers.js");
      const memory = await store.insert({ type: "fact", title: contractId("wiki-edit"), content: "a" }, randomEmbedding());
      const slug = contractId("wiki-edit");
      await wikiWriteHandler({ store, generateEmbedding }, { slug, title: "Edited", body_md: "# body", source_memory_ids: [memory.id] });
      assert.equal((await getArticle(store, slug)).status, "fresh");

      const next = await store.update(memory.id, { content: "b" });

      const article = await getArticle(store, slug);
      assert.equal(article.status, "stale");
      assert.deepEqual(article.sources.map((s) => s.id), [next.id]);
      await store.delete(next.id);
    });

    test("an article that uses a private memory is not sent to Voyage, on write or on backfill", async (t) => {
      useEmbedder(t, "voyage");
      const { wikiWriteHandler } = await import("../../../../lib/handlers/wiki/wikiHandlers.js");
      const { getWikiPending } = await import("../../../../lib/helpers/embeddings.js");
      const open = await store.insert({ type: "fact", title: contractId("open"), content: "a" }, null);
      const hidden = await store.insert({ type: "fact", title: contractId("hidden"), content: "b", tier: 3 }, null);
      const sent = [];
      const write = (slug, ids, vector) => wikiWriteHandler(
        { store, generateEmbedding: async (text) => { sent.push(text); return vector; } },
        { slug, title: slug, body_md: "# body", source_memory_ids: ids },
      );
      const pendingSlugs = async () => (await getWikiPending(store)).map((row) => row.title);

      const openSlug = contractId("wiki-open");
      const hiddenSlug = contractId("wiki-hidden");
      await write(openSlug, [open.id], null);
      await write(hiddenSlug, [open.id, hidden.id], randomEmbedding());
      assert.equal(sent.length, 1);
      assert.ok(sent[0].startsWith(openSlug));
      assert.ok((await pendingSlugs()).includes(openSlug));
      assert.ok(!(await pendingSlugs()).includes(hiddenSlug));

      process.env.EMBEDDING_PROVIDER = "transformers";
      assert.ok((await pendingSlugs()).includes(hiddenSlug));
      for (const { id } of [open, hidden]) await store.delete(id);
    });

    test("search and list can leave out articles that use private memories, in every mode", async () => {
      const { wikiWriteHandler } = await import("../../../../lib/handlers/wiki/wikiHandlers.js");
      const word = contractId("zebra").replace(/[^a-z0-9]/gi, "");
      const vector = randomEmbedding();
      const embed = async () => vector;
      const open = await store.insert({ type: "fact", title: contractId("o"), content: "a" }, null);
      const hidden = await store.insert({ type: "fact", title: contractId("h"), content: "b", tier: 2 }, null);
      const openSlug = contractId("wiki-shown");
      const hiddenSlug = contractId("wiki-private");
      for (const [slug, ids] of [[openSlug, [open.id]], [hiddenSlug, [open.id, hidden.id]]]) {
        await wikiWriteHandler({ store, generateEmbedding: embed }, { slug, title: word, body_md: word, tags: [word], source_memory_ids: ids });
      }
      const slugs = (rows) => rows.map((r) => r.slug).filter((s) => [openSlug, hiddenSlug].includes(s)).sort();
      for (const mode of ["auto", "fulltext", "semantic"]) {
        assert.deepEqual(slugs(await searchArticles(store, embed, { query: word, mode, maxTier: 1 })), [openSlug], mode);
        assert.equal(slugs(await searchArticles(store, embed, { query: word, mode })).length, 2, mode);
      }
      assert.deepEqual(slugs(await listArticles(store, { tag: word, maxTier: 1 })), [openSlug]);
      assert.equal(slugs(await listArticles(store, { tag: word })).length, 2);
      for (const { id } of [open, hidden]) await store.delete(id);
    });

    test("a rewrite with no new vector leaves no old vector on the article", async () => {
      const { wikiWriteHandler } = await import("../../../../lib/handlers/wiki/wikiHandlers.js");
      const { getWikiPending } = await import("../../../../lib/helpers/embeddings.js");
      const slug = contractId("wiki-rewrite");
      for (const vector of [randomEmbedding(), null]) {
        await wikiWriteHandler({ store, generateEmbedding: async () => vector }, { slug, title: slug, body_md: `# ${vector ? "old" : "new"}` });
      }
      assert.ok((await getWikiPending(store)).some((row) => row.title === slug));
    });

    test("proposeWikiDraft creates a draft that appears in listWikiDrafts", async () => {
      const slug = contractId("wiki-draft");
      const proposed = await store.proposeWikiDraft({
        slug, title: "Draft title", summary: "s", body_md: "# body", tags: ["contract"],
      });
      assert.equal(proposed.slug, slug);

      const drafts = await store.listWikiDrafts();
      assert.ok(drafts.some((d) => d.slug === slug));
    });

    test("a draft with an unknown source is saved, with the sources that exist (F-R4-A14-7)", async () => {
      const slug = contractId("wiki-draft-sources");
      const known = await store.insert({ type: "fact", title: slug, content: "known source" });
      await store.proposeWikiDraft({
        slug, title: "Draft title", body_md: "# body", source_memory_ids: [randomUUID(), known.id, "not-a-uuid", known.id],
      });

      assert.ok((await store.listWikiDrafts()).some((d) => d.slug === slug), "the draft is really saved");
      assert.deepEqual((await getArticle(store, slug)).sources.map((s) => s.id), [known.id]);
      await store.delete(known.id);
    });

    test("publishWikiDraft flips a draft to fresh and removes it from listWikiDrafts", async () => {
      const slug = contractId("wiki-publish");
      await store.proposeWikiDraft({ slug, title: "To publish", body_md: "# body" });
      const published = await store.publishWikiDraft(slug);
      assert.equal(published.slug, slug);

      const drafts = await store.listWikiDrafts();
      assert.ok(!drafts.some((d) => d.slug === slug), "no longer a draft");
    });

    test("publishWikiDraft throws for an unknown slug", async () => {
      await assert.rejects(() => store.publishWikiDraft(contractId("missing")));
    });

    test("handler-level read path: list -> get -> fulltext search agree after publishing", async () => {
      const slug = contractId("wiki-read");
      const marker = contractId("marker");
      await store.proposeWikiDraft({
        slug, title: `Read path ${marker}`, summary: "summary",
        body_md: `# Heading\n\nBody mentioning ${marker}.`, tags: ["contract-read"],
      });
      await store.publishWikiDraft(slug);

      const listed = await listArticles(store, { tag: "contract-read" });
      assert.ok(listed.some((a) => a.slug === slug));

      const got = await getArticle(store, slug);
      assert.equal(got.slug, slug);
      assert.equal(got.status, "fresh");
      assert.ok(Array.isArray(got.sources));

      const results = await searchArticles(store, generateEmbedding, { query: marker, mode: "fulltext", limit: 10 });
      assert.ok(results.some((a) => a.slug === slug));
    });

    test("getArticle returns null for an unknown slug", async () => {
      assert.equal(await getArticle(store, contractId("missing")), null);
    });
  });
}
