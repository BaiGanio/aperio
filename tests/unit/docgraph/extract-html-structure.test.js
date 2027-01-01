import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHtml } from "../../../lib/docgraph/extract-html.js";
import { DOC_EXTRACTORS } from "../../../lib/docgraph/extractors.js";

test("headings, title, scripts and large tags keep their meaning", () => {
  const html = `<html><title>The &amp; title</title><SCRIPT>var a = "<h1>no</h1>";</SCRIPT>
    intro <img src="data:${"x".repeat(20_000)}"> text
    <h1 class="a">One <b>bold</b></h1><p>first 1 < 2</p>
    <h2>Two</h2>second<style>h1 { color: red }</style>
    <h3>not closed <h2>Three</h2>third`;
  const { title, sections } = parseHtml(html, "a.html");
  assert.equal(title, "The & title");
  assert.deepEqual(sections.map((s) => [s.level, s.heading]), [[0, null], [1, "One bold"], [2, "Two"], [2, "Three"]]);
  assert.match(sections[0].text, /^The & title\s+intro text$/);
  assert.match(sections[2].text, /second/);
  assert.doesNotMatch(JSON.stringify(sections), /color|var a|data:/);
});

test("references are found by the extractor, so they come from the worker", async () => {
  const { sections } = await DOC_EXTRACTORS.md(Buffer.from("# A\n\nsee INV-20487\n\n# B\n\nnothing"), "a.md");
  assert.deepEqual(sections.map((s) => s.refs), [[{ kind: "id", value: "INV-20487" }], []]);
});
