import "#require-box";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareTempFolder } from "../../../mcp/tools/shell/sandbox.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "aperio-sbx-tmp-")));
after(() => rmSync(root, { recursive: true, force: true }));

function workspace(name) {
  const target = join(root, `${name}-target`);
  mkdirSync(target);
  return { dir: join(root, name), target };
}
const isFolder = (path) => lstatSync(path).isDirectory();

test("makes the folders in a workspace that does not exist yet, and keeps them", () => {
  const { dir } = workspace("fresh");
  const temp = prepareTempFolder(dir);
  assert.equal(temp, join(dir, ".sandbox-tmp"));
  writeFileSync(join(temp, "kept.txt"), "x");
  prepareTempFolder(dir);
  assert.deepEqual(readdirSync(temp).sort(), ["git-template", "kept.txt"]);
});

test("replaces a planted link and leaves its target alone", () => {
  const { dir, target } = workspace("linked");
  mkdirSync(dir);
  writeFileSync(join(target, "mine.txt"), "x");
  symlinkSync(target, join(dir, ".sandbox-tmp"));
  assert.ok(isFolder(prepareTempFolder(dir)));
  assert.deepEqual(readdirSync(target), ["mine.txt"]);
});

test("replaces a planted link in place of the git template folder", () => {
  const { dir, target } = workspace("template");
  mkdirSync(join(dir, ".sandbox-tmp"), { recursive: true });
  symlinkSync(target, join(dir, ".sandbox-tmp", "git-template"));
  assert.ok(isFolder(join(prepareTempFolder(dir), "git-template")));
  assert.deepEqual(readdirSync(target), []);
});

test("replaces a dead link and a plain file", () => {
  const { dir, target } = workspace("odd");
  mkdirSync(dir);
  symlinkSync(join(target, "missing"), join(dir, ".sandbox-tmp"));
  const temp = prepareTempFolder(dir);
  assert.deepEqual(readdirSync(target), []);
  rmSync(temp, { recursive: true });
  writeFileSync(temp, "x");
  assert.ok(isFolder(prepareTempFolder(dir)));
  assert.throws(() => readFileSync(temp));
});
