import "#require-box";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const PARSERS = ["mammoth", "exceljs", "adm-zip", "pdfjs-dist"];
const loaded = new Set();
const loadedParsers = () => PARSERS.filter((name) => [...loaded].some((url) => url.includes(`/node_modules/${name}/`)));

let hooks;
let extractors;

before(async () => {
  hooks = registerHooks({
    load(url, context, nextLoad) {
      loaded.add(url);
      return nextLoad(url, context);
    },
  });
  await import("../../../lib/server.js");
  await import("../../../mcp/tools/files/read.js");
  await import("../../../mcp/tools/office.js");
  ({ DOC_EXTRACTORS: extractors } = await import("../../../lib/docgraph/extractors.js"));
});

after(() => hooks.deregister());

describe("document parsers load on first use", () => {
  test("the server and the file tools start without any parser", () => {
    assert.deepEqual(loadedParsers(), []);
  });

  test("a Markdown file loads no parser", async () => {
    const { sections } = await extractors.md(Buffer.from("# Title\n\nBody\n"), "a.md");
    assert.equal(sections[0].heading, "Title");
    assert.deepEqual(loadedParsers(), []);
  });

  test("a Word file loads only the Word parser and the zip reader for the size check, and its error reaches the caller", async () => {
    await assert.rejects(extractors.docx(Buffer.from("not a docx"), "a.docx"));
    assert.deepEqual(loadedParsers(), ["mammoth", "adm-zip"]);
  });
});
