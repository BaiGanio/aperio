import "#require-box";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const saved = { SQLITE_PATH: process.env.SQLITE_PATH, APERIO_RUNTIME_ROOT: process.env.APERIO_RUNTIME_ROOT };
const root = realpathSync(mkdtempSync(join(tmpdir(), "aperio-private-data-")));
process.env.APERIO_RUNTIME_ROOT = join(root, "runtime");
process.env.SQLITE_PATH = join(root, "custom", "My.db");

const { deleteFileHandler, grepFilesHandler, readFileHandler, writeFileHandler, editFileHandler } = await import("../../../../mcp/tools/files.js");
const { gatedRead, isSecretFile, runWithPaths } = await import("../../../../lib/routes/paths.js");

const FAKE = "FAKE-PRIVATE-MEMORY";
const text = (result) => result.content[0].text;
const allowed = (fn) => runWithPaths([root], [root], null, fn);

describe("file tools and Aperio's own database", () => {
  const database = process.env.SQLITE_PATH;
  const defaults = join(root, "runtime", ".sqlite");
  const files = [database, `${database}-wal`, `${database}-shm`, `${database}.encrypted.bak`, join(defaults, "aperio.db"), join(defaults, "extraction", "x.db")];

  before(() => {
    for (const dir of [join(root, "custom"), join(defaults, "extraction"), join(root, "project", ".sqlite")]) mkdirSync(dir, { recursive: true });
    for (const file of files) writeFileSync(file, FAKE);
  });

  after(() => {
    rmSync(root, { recursive: true, force: true });
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  for (const file of files) {
    test(`cannot open or change ${file.slice(root.length + 1)}`, () => allowed(async () => {
      assert.ok(!text(await readFileHandler({ path: file })).includes(FAKE));
      assert.ok(!text(await grepFilesHandler({ pattern: "PRIVATE", path: file })).includes(FAKE));
      await writeFileHandler({}, { path: file, content: "changed" });
      await editFileHandler({}, { path: file, old_string: "FAKE", new_string: "changed" });
      await deleteFileHandler({ path: file }).catch(() => {});
      assert.equal(readFileSync(file, "utf8"), FAKE);
    }));
  }

  const chats = ["var/sessions/chat.json", "var/logs/app.log", "var/handoffs/plan.md", "var/roundtables/talk.md", "var/redaction-maps/map.json", "var/bootstrap.log"];
  for (const name of chats) {
    test(`cannot open Aperio's own ${name}`, () => allowed(async () => {
      const file = join(root, "runtime", name);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, FAKE);
      assert.ok(!text(await readFileHandler({ path: file })).includes(FAKE));
      assert.ok(!text(await grepFilesHandler({ pattern: "PRIVATE", path: join(root, "runtime") })).includes(FAKE));
    }));
  }

  test("work files, uploads and own skills stay open, and so does a var folder of another project", () => allowed(async () => {
    for (const name of ["runtime/var/scratch/s1/a.md", "runtime/var/uploads/a.md", "runtime/var/skills/mine/SKILL.md", "runtime/var/home/export.json", "project/var/sessions/a.md"]) {
      const file = join(root, name);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "hello");
      assert.match(text(await readFileHandler({ path: file })), /hello/, name);
    }
  }));

  test("a search in the whole folder leaves the database out", () => allowed(async () => {
    writeFileSync(join(root, "project", "notes.md"), "PRIVATE is only a word here");
    const found = text(await grepFilesHandler({ pattern: "PRIVATE", path: root }));
    assert.match(found, /notes\.md/);
    assert.ok(!found.includes(FAKE), found);
  }));

  test("a link to the database does not open it", () => allowed(async () => {
    const link = join(root, "project", "innocent.txt");
    symlinkSync(database, link);
    assert.equal((await gatedRead(link)).code, "E_SECRET");
    rmSync(link);
  }));

  test("other databases and other .sqlite folders stay open", () => allowed(async () => {
    for (const name of ["other.db", ".sqlite/app.db", "My.db.md"]) {
      const file = join(root, "project", name);
      writeFileSync(file, "hello");
      assert.match(text(await readFileHandler({ path: file })), /hello/, name);
    }
  }));

  test("the open copy of an encrypted database is private too", () => {
    assert.equal(isSecretFile(join(realpathSync(tmpdir()), "aperio-db-0123.sqlite")), true);
    assert.equal(isSecretFile(join(tmpdir(), "aperio-db-0123.sqlite")), true);
  });

  test("capital letters do not get around the rule on disks that ignore them", () => {
    assert.equal(isSecretFile(database.toUpperCase()), true);
  });
});
