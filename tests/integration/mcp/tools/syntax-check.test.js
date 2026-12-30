import "#require-box";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syntaxCheckHandler } from "../../../../mcp/tools/shell.js";
import { runWithPaths } from "../../../../lib/routes/paths.js";

const FAKE = "FAKE-SECRET-VALUE";
const root = realpathSync(mkdtempSync(join(tmpdir(), "aperio-syntax-check-")));
after(() => rmSync(root, { recursive: true, force: true }));

const place = (name, content) => {
  writeFileSync(join(root, name), content);
  return join(root, name);
};
const link = (name, target) => {
  symlinkSync(target, join(root, name));
  return join(root, name);
};
const check = async (path) => (await runWithPaths([root], [root], null, () => syntaxCheckHandler({ path }))).content[0].text;

test("a link to a secret file shows nothing of it", async () => {
  for (const [index, name] of [".env", ".pgpass", "server.key"].entries()) {
    const text = await check(link(`secret-${index}.js`, place(name, `host ${FAKE} here\n`)));
    assert.match(text, /❌/, name);
    assert.ok(!text.includes(FAKE), text);
  }
});

test("a link to a file that is not JavaScript shows nothing of it", async () => {
  const text = await check(link("notes.js", place("notes.txt", `some ${FAKE} text\n`)));
  assert.match(text, /Only \.js/);
  assert.ok(!text.includes(FAKE), text);
});

test("a folder with a JavaScript name is refused", async () => {
  mkdirSync(join(root, "folder.js"));
  assert.match(await check(join(root, "folder.js")), /not found/);
});

test("a link to a JavaScript file still works", async () => {
  assert.match(await check(link("good-link.js", place("good.js", "const a = 1;\n"))), /✅ Syntax OK/);
  assert.match(await check(link("bad-link.js", place("bad.js", "const = ;\n"))), /❌ Syntax errors/);
});
