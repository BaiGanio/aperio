import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const STORE_URL = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), "../../../db/sqlite.js")).href;

function runStore(cwd, env, body) {
  const script = `const { SqliteStore } = await import(${JSON.stringify(STORE_URL)});
const store = await SqliteStore.init();
try { ${body} } finally { store.close(); }`;
  return execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd, env, encoding: "utf8" }).trim().split("\n").pop();
}

test("the store opens the same database file from any working folder", (t) => {
  const made = ["runtime", "first-cwd", "second-cwd"].map((name) => realpathSync(mkdtempSync(join(tmpdir(), `aperio-674-${name}-`))));
  t.after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
  const [runtime, firstCwd, secondCwd] = made;
  const env = { ...process.env, APERIO_RUNTIME_ROOT: runtime, DB_BACKEND: "sqlite", EMBEDDING_PROVIDER: "none", APERIO_DB_ENCRYPT: "" };
  delete env.SQLITE_PATH;

  runStore(firstCwd, env, 'await store.setSetting("issue-674", "same-file");');
  const seen = runStore(secondCwd, env, 'console.log(await store.getSetting("issue-674"));');

  assert.equal(seen, "same-file");
  assert.ok(existsSync(join(runtime, ".sqlite", "aperio.db")), "the database lives under the runtime folder");
  assert.equal(existsSync(join(firstCwd, ".sqlite")), false, "no database is made in the working folder");
  assert.equal(existsSync(join(secondCwd, ".sqlite")), false, "no database is made in the working folder");
});
