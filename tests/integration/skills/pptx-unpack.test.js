import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import JSZip from "jszip";

const SCRIPT = resolve(import.meta.dirname, "../../../skills/pptx/scripts/unpack.js");

async function unpack(t, entries) {
  const root = mkdtempSync(join(tmpdir(), "aperio-unpack-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  const input = join(root, "in.pptx");
  writeFileSync(input, await zip.generateAsync({ type: "nodebuffer" }));
  const run = spawnSync(process.execPath, [SCRIPT, input, join(root, "out")], { encoding: "utf8" });
  return { root, run };
}

test("unpack writes the files of a normal pptx", async (t) => {
  const { root, run } = await unpack(t, { "ppt/slide.xml": "<a><b/></a>" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(readFileSync(join(root, "out/ppt/slide.xml"), "utf8"), /<b\/>/);
});

test("unpack refuses an entry that points outside the output folder", async (t) => {
  const { root, run } = await unpack(t, { "ppt/slide.xml": "<a/>", "../evil.xml": "<a/>" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Unsafe path in pptx/);
  assert.ok(!existsSync(join(root, "out")));
  assert.ok(!existsSync(join(root, "evil.xml")));
});
