import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { aperioReadProblem } from "../../../lib/db-connect/aperio-guard.js";
import { queryHandler } from "../../../lib/handlers/database/databaseHandlers.js";

const TABLES = ["memories", "wiki_articles", "settings", "agent_interrupts", "self_memories", "memories_fts_content"];
const problem = (sql) => aperioReadProblem(sql, TABLES, { providerIsLocal: true });

describe("aperioReadProblem", () => {
  for (const sql of [
    "SELECT COUNT(*) FROM memories",
    "SELECT slug FROM wiki_articles ORDER BY slug LIMIT 5",
    "WITH m AS (SELECT * FROM memories) SELECT type, count(*) FROM m GROUP BY type",
    "SELECT name FROM sqlite_master WHERE type IN ('table')",
    "SELECT * FROM memories WHERE title LIKE ?",
  ]) test(`allows ${sql}`, () => assert.equal(problem(sql), null));

  for (const sql of [
    "SELECT * FROM settings",
    "SELECT * FROM SETTINGS",
    'SELECT * FROM "settings"',
    "SELECT * FROM 'settings'",
    "SELECT * FROM [settings]",
    "SELECT * FROM main.settings",
    "SELECT * FROM public.settings",
    "TABLE settings",
    "SELECT (SELECT value FROM settings LIMIT 1) FROM memories",
    "SELECT id FROM agent_interrupts",
    "SELECT * FROM self_memories",
    "SELECT * FROM memories_fts_content",
    "SELECT * FROM sqlite_dbpage",
    "SELECT * FROM pg_stats",
    "SELECT query_to_xml('select * from set' || 'tings', true, false, '')",
    "SELECT \"query_to_xml\" ('x')",
    'SELECT * FROM U&"\\0073ettings"',
    "SELECT '\\', query_to_xml/**/('x')",
    "PRAGMA journal_mode=DELETE",
    "SHOW ALL",
  ]) test(`refuses ${sql}`, () => assert.equal(typeof problem(sql), "string"));

  test("blocks a table that a later migration adds", () => {
    assert.match(aperioReadProblem("SELECT * FROM new_secrets", ["new_secrets"]), /private/);
  });
});

describe("db_query on the aperio connection", () => {
  function makeStore(t) {
    const db = new Database(":memory:");
    t.after(() => db.close());
    db.exec(`
      CREATE TABLE memories (id TEXT, title TEXT);
      CREATE TABLE settings (key TEXT, value TEXT);
      CREATE TABLE agent_interrupts (id TEXT);
      INSERT INTO memories VALUES ('m1', 'about settings');
      INSERT INTO settings VALUES ('config.ANTHROPIC_API_KEY', 'fake-key');
      INSERT INTO agent_interrupts VALUES ('del_fake');
    `);
    return { db, getSetting: async () => null };
  }
  const run = async (store, args, providerIsLocal = true) => (await queryHandler({ store, providerIsLocal }, { connection: "aperio", ...args })).content[0].text;

  test("reads memories and accepts any search text in params", async (t) => {
    const text = await run(makeStore(t), { sql: "SELECT id FROM memories WHERE title LIKE ?", params: ["%settings%"] });
    assert.deepEqual(JSON.parse(text).rows, [{ id: "m1" }]);
  });

  test("keeps memories away from a cloud model, also when the provider is unknown", async (t) => {
    const store = makeStore(t);
    for (const providerIsLocal of [false, null]) {
      for (const sql of ["SELECT * FROM memories", "SELECT COUNT(*) FROM main.Memories"]) {
        const text = await run(store, { sql }, providerIsLocal);
        assert.match(text, /cloud model/);
        assert.doesNotMatch(text, /m1|about/);
      }
    }
  });

  test("lets a cloud model read a table with no memory text", () => {
    assert.equal(aperioReadProblem("SELECT path FROM cg_files", [...TABLES, "cg_files"], { providerIsLocal: false }), null);
  });

  test("never returns an API key or a confirm token", async (t) => {
    const store = makeStore(t);
    for (const sql of ["SELECT * FROM settings", "SELECT * FROM 'settings'", "SELECT * FROM agent_interrupts"]) {
      const text = await run(store, { sql });
      assert.match(text, /private/);
      assert.doesNotMatch(text, /fake-key|del_fake/);
    }
  });
});

test("a cloud model cannot read wiki text with SQL, a local model can", () => {
  const tables = ["wiki_articles", "wiki_article_revisions", "wiki_article_sources"];
  for (const table of tables) {
    const sql = `SELECT * FROM ${table}`;
    assert.match(aperioReadProblem(sql, tables, { providerIsLocal: false }), /private memories/);
    assert.equal(aperioReadProblem(sql, tables, { providerIsLocal: true }), null);
  }
});
