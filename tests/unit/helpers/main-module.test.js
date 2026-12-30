import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isMainModule, isStartFile } from "../../../lib/helpers/mainModule.js";

const HELPER = new URL("../../../lib/helpers/mainModule.js", import.meta.url).href;

function folder(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aperio main ü ")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a file knows that it was started, also with a space in the path or through a link", (t) => {
  const dir = folder(t);
  const file = join(dir, "start me.mjs");
  writeFileSync(file, `import { isMainModule } from ${JSON.stringify(HELPER)}; console.log(isMainModule(import.meta.url));`);
  writeFileSync(join(dir, "other.mjs"), 'await import("./start me.mjs");');
  symlinkSync(file, join(dir, "link.mjs"));
  const run = (name) => execFileSync(process.execPath, [join(dir, name)], { encoding: "utf8" }).trim();
  assert.equal(run("start me.mjs"), "true");
  assert.equal(run("link.mjs"), "true");
  assert.equal(run("other.mjs"), "false");
});

test("no start file, or a missing one, is not the main module", () => {
  assert.equal(isMainModule(import.meta.url, ""), false);
  assert.equal(isStartFile("/no/such/file.js", "/no/such/file.js"), false);
});
