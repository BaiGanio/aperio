import "#require-box";
import { after, before, mock, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const childProcess = createRequire(import.meta.url)("node:child_process");
const root = mkdtempSync(join(tmpdir(), "aperio-bootstrap-encrypted-"));
const dbPath = join(root, "aperio.db");
const saved = { path: process.env.SQLITE_PATH, encrypt: process.env.APERIO_DB_ENCRYPT };

let SqliteStore;

const fileIsPlain = () => readFileSync(dbPath).toString("utf8", 0, 15) === "SQLite format 3";

before(async () => {
  const fakeKeyStore = () => "ab".repeat(32);
  mock.method(childProcess, "execSync", fakeKeyStore);
  mock.method(childProcess, "execFileSync", fakeKeyStore);
  process.env.SQLITE_PATH = dbPath;
  process.env.APERIO_DB_ENCRYPT = "1";
  ({ SqliteStore } = await import("../../../db/sqlite.js"));
});

after(() => {
  mock.restoreAll();
  for (const [key, value] of [["SQLITE_PATH", saved.path], ["APERIO_DB_ENCRYPT", saved.encrypt]]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

test("an encrypted database keeps its data, and turning encryption off makes it plain", {
  skip: process.platform !== "darwin" ? "the fake key store answers only like the macOS one" : false,
}, async () => {
  const first = await SqliteStore.init();
  await first.setSetting("probe", { kept: true });
  await first.close();
  assert.equal(fileIsPlain(), false);

  const second = await SqliteStore.init();
  assert.deepEqual(await second.getSetting("probe"), { kept: true });
  await second.close();

  process.env.APERIO_DB_ENCRYPT = "0";
  const third = await SqliteStore.init();
  assert.deepEqual(await third.getSetting("probe"), { kept: true });
  await third.close();
  assert.equal(fileIsPlain(), true);
});
