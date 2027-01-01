import "#require-box";
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, existsSync, symlinkSync } from "node:fs";
import { xlsxBomb } from "../../helpers/officeBomb.js";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createRequire } from "node:module";
import { mock } from "node:test";

const require = createRequire(import.meta.url);
const cp = require("child_process");
const spawnCalls = [];
mock.method(cp, "spawn", (...args) => {
  spawnCalls.push(args);
  throw new Error("spawn must not run in this test");
});

const { setAllowlist, getUserPaths } = await import("../../../lib/routes/paths.js");
const { officeConvertHandler, register, scanWorkbook } = await import("../../../mcp/tools/office.js");
const { findSoffice } = await import("../../../mcp/tools/office/libreoffice.js");
const { ALLOWED_CMDS } = await import("../../../mcp/tools/shell/command.js");

const root = realpathSync(mkdtempSync(join(tmpdir(), "aperio-office-unit-")));
const allowed = join(root, "allowed");
const outside = join(root, "outside");
const text = (r) => r.content[0].text;
let saved;

before(async () => {
  mkdirSync(allowed, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(allowed, "a.docx"), "x");
  writeFileSync(join(allowed, "a.xlsx"), "x");
  writeFileSync(join(allowed, "empty.docx"), "");
  writeFileSync(join(allowed, "a.txt"), "x");
  writeFileSync(join(outside, "b.docx"), "x");
  writeFileSync(join(allowed, ".env"), "KEY=fake");
  writeFileSync(join(allowed, "bomb.xlsx"), xlsxBomb());
  symlinkSync(join(allowed, ".env"), join(allowed, "envlink.odt"));
  symlinkSync(join(allowed, ".env"), join(allowed, "secretout.docx"));
  symlinkSync(join(allowed, "a.txt"), join(allowed, "textlink.docx"));
  symlinkSync(join(outside, "b.docx"), join(allowed, "outlink.docx"));
  saved = getUserPaths();
  await setAllowlist([allowed], "office-unit");
});

after(async () => {
  await setAllowlist(saved, "office-unit");
  rmSync(root, { recursive: true, force: true });
  assert.equal(spawnCalls.length, 0);
});

describe("office_convert refusals (LibreOffice never starts)", () => {
  const cases = [
    ["input outside the allowed folders", { job: "to_pdf", input: join(outside, "b.docx") }, /Not allowed to read/],
    ["relative input", { job: "to_pdf", input: "a.docx" }, /absolute path/],
    ["relative output", { job: "to_pdf", input: join(allowed, "a.docx"), output: "out" }, /absolute path/],
    ["wrong file type for the job", { job: "recalc", input: join(allowed, "a.docx") }, /only \.xlsx/],
    ["unsupported file type", { job: "to_pdf", input: join(allowed, "a.txt") }, /only/],
    ["missing file", { job: "to_pdf", input: join(allowed, "nope.docx") }, /File not found/],
    ["empty file", { job: "to_pdf", input: join(allowed, "empty.docx") }, /empty/],
    ["output folder outside", { job: "to_pdf", input: join(allowed, "a.docx"), output: outside }, /Not allowed to write/],
    ["output folder missing", { job: "to_pdf", input: join(allowed, "a.docx"), output: join(allowed, "none") }, /Output folder not found/],
    ["output file outside", { job: "accept_changes", input: join(allowed, "a.docx"), output: join(outside, "c.docx") }, /Not allowed to write/],
    ["output with another type", { job: "recalc", input: join(allowed, "a.xlsx"), output: join(allowed, "c.csv") }, /must be a \.xlsx/],
    ["a link to a secret file", { job: "to_pdf", input: join(allowed, "envlink.odt") }, /Not allowed to read/],
    ["a link to another file type", { job: "to_pdf", input: join(allowed, "textlink.docx") }, /takes only/],
    ["a link to a file outside", { job: "to_pdf", input: join(allowed, "outlink.docx") }, /Not allowed to read/],
    ["output over a link to a secret file", { job: "accept_changes", input: join(allowed, "a.docx"), output: join(allowed, "secretout.docx") }, /Not allowed to write/],
    ["unknown job", { job: "macro", input: join(allowed, "a.docx") }, /Unknown job/],
  ];
  for (const [name, args, expected] of cases) {
    test(name, async () => {
      assert.match(text(await officeConvertHandler(args)), expected);
    });
  }
});

test("a workbook that unpacks too big is not scanned", async () => {
  await assert.rejects(scanWorkbook(join(allowed, "bomb.xlsx")), /expands beyond/);
});

describe("office_convert schema", () => {
  let schema;
  before(() => {
    register({ registerTool: (name, def) => { if (name === "office_convert") schema = def.inputSchema; } });
  });

  test("accepts the three jobs", () => {
    for (const job of ["to_pdf", "recalc", "accept_changes"]) {
      assert.ok(schema.safeParse({ job, input: "/x/a.docx" }).success, job);
    }
  });

  test("rejects extra fields such as free LibreOffice flags", () => {
    assert.equal(schema.safeParse({ job: "to_pdf", input: "/x/a.docx", args: ["-env:UserInstallation=file:///tmp"] }).success, false);
    assert.equal(schema.safeParse({ job: "to_pdf", input: "/x/a.docx", macro: "vnd.sun.star.script:x" }).success, false);
  });

  test("rejects other jobs", () => {
    assert.equal(schema.safeParse({ job: "run_macro", input: "/x/a.docx" }).success, false);
  });
});

describe("findSoffice", () => {
  test("finds soffice on PATH", () => {
    const soffice = join("/b", "soffice");
    assert.equal(findSoffice({ env: { PATH: ["/a", "/b"].join(delimiter) }, platform: "linux", exists: (p) => p === soffice }), soffice);
  });

  test("falls back to the macOS app", () => {
    const app = "/Applications/LibreOffice.app/Contents/MacOS/soffice";
    assert.equal(findSoffice({ env: { PATH: "/a" }, platform: "darwin", exists: (p) => p === app }), app);
  });

  test("returns null when LibreOffice is missing", () => {
    assert.equal(findSoffice({ env: { PATH: "/a" }, platform: "linux", exists: () => false }), null);
  });
});

describe("one LibreOffice path only", () => {
  test("run_shell no longer allows soffice", () => {
    assert.equal(ALLOWED_CMDS.has("soffice"), false);
  });

  test("the skill copies of the soffice helpers are gone", () => {
    const repo = new URL("../../../", import.meta.url).pathname;
    for (const path of [
      "skills/docx/scripts/office/soffice.py",
      "skills/xlsx/scripts/office/soffice.py",
      "skills/xlsx/scripts/soffice.js",
      "skills/xlsx/scripts/recalc.js",
      "skills/xlsx/scripts/recalc.py",
      "skills/docx/scripts/accept_changes.py",
    ]) assert.equal(existsSync(join(repo, path)), false, path);
  });
});
