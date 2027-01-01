import "#require-box";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { contractBackends, postgresSkipNotice } from "./backends.js";
import { MEMORY_CORRECTIONS, WIKI_CORRECTIONS } from "../../../../db/seed-corrections.js";
import { seedDatabase } from "../../../../db/sqlite/bootstrap.js";

postgresSkipNotice(test);

const DISK_NOTE = MEMORY_CORRECTIONS.find(({ title }) => title === "Where Aperio stores things on disk");

test("every correction changes the text", () => {
  for (const { title, content, retired } of MEMORY_CORRECTIONS) assert.ok(!retired.includes(content), title);
  assert.ok(WIKI_CORRECTIONS.length > 0);
});

const sqliteTools = (store) => ({
  rows: async () => store.db.prepare("SELECT id, content FROM memories WHERE title = ? AND valid_until IS NULL").all(DISK_NOTE.title),
  setText: async (text) => store.db.prepare("UPDATE memories SET content = ? WHERE title = ?").run(text, DISK_NOTE.title),
  article: async (slug) => store.db.prepare("SELECT body_md, revision FROM wiki_articles WHERE slug = ?").get(slug),
  setArticle: async (slug, body, revision) => store.db.prepare("UPDATE wiki_articles SET body_md = ?, revision = ? WHERE slug = ?").run(body, revision, slug),
  forgetRevisions: async () => store.db.prepare("DELETE FROM wiki_article_revisions").run(),
  start: async () => seedDatabase(store.db),
});
const postgresTools = (store) => ({
  rows: async () => (await store.pool.query("SELECT id, content FROM memories WHERE title = $1 AND valid_until IS NULL", [DISK_NOTE.title])).rows,
  setText: (text) => store.pool.query("UPDATE memories SET content = $1 WHERE title = $2", [text, DISK_NOTE.title]),
  article: async (slug) => (await store.pool.query("SELECT body_md, revision FROM wiki_articles WHERE slug = $1", [slug])).rows[0],
  setArticle: (slug, body, revision) => store.pool.query("UPDATE wiki_articles SET body_md = $1, revision = $2 WHERE slug = $3", [body, revision, slug]),
  forgetRevisions: () => store.pool.query("DELETE FROM wiki_article_revisions WHERE article_id = (SELECT id FROM wiki_articles WHERE slug = $1)", [WIKI_CORRECTIONS[0].slug]),
  start: () => store.seedBaseline(),
});

for (const backend of await contractBackends()) {
  describe(`T-A1 old seed notes [${backend.name}]`, () => {
    let store, db;
    before(async () => {
      store = await backend.getStore();
      db = backend.name === "sqlite" ? sqliteTools(store) : postgresTools(store);
    });
    after(() => backend.teardown(store));

    test("a new install has the right text", async () => {
      const [{ content }] = await db.rows();
      assert.match(content, /Config page/);
      assert.equal(content, DISK_NOTE.content);
    });

    test("an old text is replaced once and keeps its id", async () => {
      for (const retired of DISK_NOTE.retired) {
        const [{ id }] = await db.rows();
        await db.setText(retired);
        await store.setEmbedding(id, new Array(1024).fill(0.1));
        await db.start();
        assert.deepEqual(await db.rows(), [{ id, content: DISK_NOTE.content }]);
        assert.equal(await store.hasEmbedding(id), false);
        await store.setEmbedding(id, new Array(1024).fill(0.1));
        await db.start();
        assert.equal(await store.hasEmbedding(id), true);
      }
    });

    test("a note that the user edited is unchanged", async () => {
      const edited = `${DISK_NOTE.retired[0]} My own line.`;
      await db.setText(edited);
      await db.start();
      assert.equal((await db.rows())[0].content, edited);
      await db.setText(DISK_NOTE.content);
    });

    test("an old wiki sentence is replaced, an edited article is not", async () => {
      const [{ slug, was, now }] = WIKI_CORRECTIONS;
      const { body_md: current } = await db.article(slug);
      const old = current.replace(now, was);
      await db.setArticle(slug, old, 2);
      await db.start();
      assert.equal((await db.article(slug)).body_md, old);
      await db.forgetRevisions();
      await db.setArticle(slug, old, 1);
      await db.forgetRevisions();
      await db.start();
      assert.deepEqual({ ...await db.article(slug) }, { body_md: current, revision: 2 });
      await db.setArticle(slug, `${current} My own line.`, 3);
      await db.start();
      assert.match((await db.article(slug)).body_md, /My own line/);
    });

    test("a deleted note does not come back", async () => {
      const [{ id }] = await db.rows();
      await store.delete(id);
      await db.start();
      assert.deepEqual(await db.rows(), []);
    });
  });
}
