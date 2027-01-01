import "#require-box";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";

const TABLES = ["memories", "wiki_articles", "self_memories", "agent_jobs"];
const saved = { path: process.env.SQLITE_PATH, encrypt: process.env.APERIO_DB_ENCRYPT };

let opened;
let seedDatabase;

const counts = () => Object.fromEntries(TABLES.map((table) => [table, opened.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n]));

before(async () => {
  process.env.SQLITE_PATH = ":memory:";
  process.env.APERIO_DB_ENCRYPT = "off";
  const bootstrap = await import("../../../db/sqlite/bootstrap.js");
  seedDatabase = bootstrap.seedDatabase;
  opened = await bootstrap.openDatabase();
});

after(() => {
  opened.db.close();
  for (const [key, value] of [["SQLITE_PATH", saved.path], ["APERIO_DB_ENCRYPT", saved.encrypt]]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("SQLite bootstrap", () => {
  test("opening creates the tables and leaves them empty", () => {
    assert.deepEqual(counts(), { memories: 0, wiki_articles: 0, self_memories: 0, agent_jobs: 0 });
    assert.equal(opened.dbPath, ":memory:");
    assert.equal(opened.sharedCopy, null);
  });

  test("seeding fills each table once", () => {
    seedDatabase(opened.db);
    const first = counts();
    for (const table of TABLES) assert.ok(first[table] > 0, table);
    seedDatabase(opened.db);
    assert.deepEqual(counts(), first);
  });

  test("only an empty table is filled again", () => {
    const full = counts();
    opened.db.prepare("DELETE FROM self_memories").run();
    opened.db.prepare("DELETE FROM memories WHERE rowid = (SELECT MAX(rowid) FROM memories)").run();
    seedDatabase(opened.db);
    assert.deepEqual(counts(), { ...full, memories: full.memories - 1 });
  });
});
