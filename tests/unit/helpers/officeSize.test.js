import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { assertOfficeSize, OfficeSizeError } from "../../../lib/helpers/officeSize.js";
import { docxBomb, officeZip, pptxBomb, xlsxBomb } from "../../helpers/officeBomb.js";

const MB = 1024 * 1024;

function lieAboutSize(buffer) {
  const copy = Buffer.from(buffer);
  copy.writeUInt32LE(10, copy.indexOf(Buffer.from("PK\x01\x02", "latin1")) + 24);
  copy.writeUInt32LE(10, 22);
  return copy;
}

describe("assertOfficeSize", () => {
  for (const [kind, bomb] of [["docx", docxBomb], ["pptx", pptxBomb], ["xlsx", xlsxBomb]]) {
    test(`a small ${kind} with too many tags is refused`, async () => {
      const buffer = bomb();
      assert.ok(buffer.length < 100 * 1024);
      await assert.rejects(assertOfficeSize(buffer, kind), OfficeSizeError);
    });
  }

  test("too many unpacked bytes are refused, also without tags", async () => {
    await assert.rejects(assertOfficeSize(officeZip({ "word/media/a.png": "a".repeat(51 * MB) }), "docx"), /expands beyond/);
  });

  test("a file that lies about its unpacked size is refused", async () => {
    await assert.rejects(assertOfficeSize(lieAboutSize(docxBomb()), "docx"), OfficeSizeError);
  });

  test("tags are counted in a part with any name", async () => {
    await assert.rejects(assertOfficeSize(officeZip({ "word/media/image.png": "<w:p/>".repeat(1_000_000) }), "docx"), OfficeSizeError);
  });

  test("too many entries are refused", async () => {
    const entries = Object.fromEntries(Array.from({ length: 2001 }, (_, i) => [`part/${i}.xml`, "x"]));
    await assert.rejects(assertOfficeSize(officeZip(entries), "docx"), /too many entries/);
  });

  test("pictures in a slide deck do not count, because they are never unpacked", async () => {
    await assertOfficeSize(officeZip({ "ppt/slides/slide1.xml": "<p/>", "ppt/media/a.bin": "a".repeat(60 * MB) }), "pptx");
  });

  test("a big normal document passes", async () => {
    const paragraph = `<w:p><w:r><w:t>${"word ".repeat(40)}</w:t></w:r></w:p>`;
    await assertOfficeSize(officeZip({ "word/document.xml": paragraph.repeat(50_000) }), "docx");
  });

  test("a file that is not a zip is a normal parse error, not a size error", async () => {
    await assert.rejects(assertOfficeSize(Buffer.from("not a zip"), "docx"), (err) => !(err instanceof OfficeSizeError));
  });
});
