import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, existsSync, statSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import JSZip from "jszip";
import ExcelJS from "exceljs";
import PptxGenJS from "pptxgenjs";
import { Document, Packer, Paragraph, TextRun, InsertedTextRun, DeletedTextRun } from "docx";

process.env.APERIO_SANDBOX = "on";
process.env.APERIO_ENABLE_SHELL = "1";

const { SandboxManager } = await import("@anthropic-ai/sandbox-runtime");
const { setAllowlist, getUserPaths, runWithPaths } = await import("../../../../lib/routes/paths.js");
const { officeConvertHandler } = await import("../../../../mcp/tools/office.js");
const { findSoffice } = await import("../../../../mcp/tools/office/libreoffice.js");
const shell = await import("../../../../mcp/tools/shell.js");
const { sandboxAvailable } = await import("../../../../mcp/tools/shell/sandbox.js");

const REPO = realpathSync(fileURLToPath(new URL("../../../../", import.meta.url)));
const skip = findSoffice() ? false : "LibreOffice is not installed";
const hasPdftoppm = (() => { try { execFileSync("pdftoppm", ["-v"], { stdio: "ignore" }); return true; } catch { return false; } })();
const sandbox = await sandboxAvailable();
const skipPictures = skip || (!hasPdftoppm && "pdftoppm is not installed") || (!sandbox.ok && `OS sandbox not available: ${sandbox.reason}`);
const REAL_PROFILE = process.platform === "darwin"
  ? join(homedir(), "Library", "Application Support", "LibreOffice")
  : join(homedir(), ".config", "libreoffice");

const root = realpathSync(mkdtempSync(join(tmpdir(), "aperio-office-")));
const work = join(root, "work dir");
const text = (r) => r.content[0].text;
const inPaths = (fn) => runWithPaths(getUserPaths(), getUserPaths(), work, fn);
const profileStamp = () => (existsSync(REAL_PROFILE) ? statSync(REAL_PROFILE).mtimeMs : null);
let saved;
let profileBefore;

async function documentXml(path) {
  const zip = await JSZip.loadAsync(readFileSync(path));
  return zip.file("word/document.xml").async("string");
}

before(async () => {
  mkdirSync(work, { recursive: true });
  const date = "2026-01-01T00:00:00Z";
  const doc = new Document({ sections: [{ children: [new Paragraph({ children: [
    new TextRun("Hello "),
    new InsertedTextRun({ text: "added", id: 1, author: "t", date }),
    new DeletedTextRun({ text: "removed", id: 2, author: "t", date }),
  ] })] }] });
  writeFileSync(join(work, "my doc.docx"), await Packer.toBuffer(doc));
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("S");
  sheet.getCell("A1").value = 2;
  sheet.getCell("A2").value = 3;
  sheet.getCell("A3").value = { formula: "A1+A2" };
  sheet.getCell("A4").value = { formula: "1/0" };
  await workbook.xlsx.writeFile(join(work, "sheet.xlsx"));
  const deck = new PptxGenJS();
  deck.addSlide().addText("One", { x: 1, y: 1 });
  deck.addSlide().addText("Two", { x: 1, y: 1 });
  await deck.writeFile({ fileName: join(work, "deck.pptx") });
  saved = getUserPaths();
  await setAllowlist([work, REPO], "office-test");
  profileBefore = profileStamp();
});

after(async () => {
  await setAllowlist(saved, "office-test");
  rmSync(root, { recursive: true, force: true });
  if (sandbox.ok) await SandboxManager.reset();
});

describe("office_convert with real LibreOffice", { skip }, () => {
  test("docx to pdf, file name with spaces", async () => {
    const r = await officeConvertHandler({ job: "to_pdf", input: join(work, "my doc.docx") });
    assert.match(text(r), /PDF saved at/, text(r));
    assert.equal(readFileSync(join(work, "my doc.pdf")).subarray(0, 5).toString(), "%PDF-");
  });

  test("recalc fills cached values and reports formula errors", async () => {
    const r = await officeConvertHandler({ job: "recalc", input: join(work, "sheet.xlsx") });
    assert.match(text(r), /"#DIV\/0!"/, text(r));
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(join(work, "sheet.xlsx"));
    assert.equal(workbook.getWorksheet("S").getCell("A3").value.result, 5);
  });

  test("accept_changes leaves no tracked changes", async () => {
    const r = await officeConvertHandler({ job: "accept_changes", input: join(work, "my doc.docx") });
    assert.match(text(r), /Clean document saved at/, text(r));
    assert.match(await documentXml(join(work, "my doc.docx")), /<w:(ins|del)\b/);
    const clean = await documentXml(join(work, "my doc-accepted.docx"));
    assert.doesNotMatch(clean, /<w:(ins|del)\b/);
    assert.match(clean, /added/);
    assert.doesNotMatch(clean, /removed/);
  });

  test("two jobs at once both finish", async () => {
    const [a, b] = await Promise.all([
      officeConvertHandler({ job: "to_pdf", input: join(work, "sheet.xlsx") }),
      officeConvertHandler({ job: "to_pdf", input: join(work, "deck.pptx") }),
    ]);
    assert.match(text(a), /PDF saved at/, text(a));
    assert.match(text(b), /PDF saved at/, text(b));
  });

  test("the user's own LibreOffice profile is not touched", () => {
    assert.equal(profileStamp(), profileBefore);
  });
});

describe("slide pictures in the OS sandbox", { skip: skipPictures }, () => {
  test("pdftoppm through run_shell makes one picture per slide", async () => {
    const pdf = join(work, "deck.pdf");
    if (!existsSync(pdf)) await officeConvertHandler({ job: "to_pdf", input: join(work, "deck.pptx") });
    const r = await inPaths(() => shell.runShellHandler({ steps: [{ program: "pdftoppm", args: ["-jpeg", "-r", "50", pdf, join(work, "slide")] }], cwd: work }));
    assert.ok(existsSync(join(work, "slide-1.jpg")) && existsSync(join(work, "slide-2.jpg")), text(r));
  });

  test("thumbnail.js builds a grid from the PDF", async () => {
    const r = await inPaths(() => shell.runNodeScriptHandler({
      script: join(REPO, "skills", "pptx", "scripts", "thumbnail.js"),
      args: [join(work, "deck.pdf"), join(work, "grid")],
    }));
    assert.match(text(r), /APERIO_PPTX:.*"slides":2/, text(r));
    assert.ok(existsSync(join(work, "grid.jpg")));
  });

  test("thumbnail.js refuses a pptx and names office_convert", async () => {
    const r = await inPaths(() => shell.runNodeScriptHandler({
      script: join(REPO, "skills", "pptx", "scripts", "thumbnail.js"),
      args: [join(work, "deck.pptx")],
    }));
    assert.match(text(r), /office_convert/, text(r));
  });
});
