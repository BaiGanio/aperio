import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sqlitePath } from "../../../db/sqlite/path.js";

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function withEnv(t, vars) {
  const saved = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

test("the default path is under APERIO_RUNTIME_ROOT", (t) => {
  const root = resolve("/runtime-root-674");
  withEnv(t, { APERIO_RUNTIME_ROOT: root, SQLITE_PATH: undefined });
  assert.equal(sqlitePath(), join(root, ".sqlite", "aperio.db"));
});

test("a relative SQLITE_PATH is under APERIO_RUNTIME_ROOT", (t) => {
  const root = resolve("/runtime-root-674");
  withEnv(t, { APERIO_RUNTIME_ROOT: root, SQLITE_PATH: "./data/mine.db" });
  assert.equal(sqlitePath(), join(root, "data", "mine.db"));
});

test("without APERIO_RUNTIME_ROOT, a relative path is under the Aperio folder, not the working folder", (t) => {
  const elsewhere = mkdtempSync(join(tmpdir(), "aperio-cwd-674-"));
  const cwd = process.cwd();
  process.chdir(elsewhere);
  t.after(() => {
    process.chdir(cwd);
    rmSync(elsewhere, { recursive: true, force: true });
  });
  withEnv(t, { APERIO_RUNTIME_ROOT: undefined, SQLITE_PATH: undefined });
  assert.equal(sqlitePath(), join(APP_ROOT, ".sqlite", "aperio.db"));
});

test("an absolute path and :memory: stay as they are", (t) => {
  const absolute = resolve("/data/aperio.db");
  withEnv(t, { APERIO_RUNTIME_ROOT: resolve("/runtime-root-674"), SQLITE_PATH: absolute });
  assert.equal(sqlitePath(), absolute);
  process.env.SQLITE_PATH = ":memory:";
  assert.equal(sqlitePath(), ":memory:");
});
