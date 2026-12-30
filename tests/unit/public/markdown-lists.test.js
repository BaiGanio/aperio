import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMarkdownScript } from "./markdown-context.js";

const { renderMarkdown } = loadMarkdownScript();

test("numbered items separated by blank lines stay one list", () => {
  const html = renderMarkdown("1. **Token budget.** Cheap.\n\n2. **Semantic preload.** Best.\n\n3. **TOC pattern.** Scales.");
  assert.equal(html.match(/<ol/g).length, 1, html);
  assert.equal(html.match(/<li>/g).length, 3, html);
  assert.ok(!html.includes("<br>"), html);
});

test("bullet items separated by blank lines stay one list", () => {
  const html = renderMarkdown("- one\n\n- two\n\n- three");
  assert.equal(html, "<ul><li>one</li><li>two</li><li>three</li></ul>");
});

test("a numbered list keeps the number it starts at", () => {
  const html = renderMarkdown("1. first\n\nSome words between.\n\n2. second");
  assert.match(html, /<ol><li>first<\/li><\/ol>/);
  assert.match(html, /<ol start="2"><li>second<\/li><\/ol>/);
});

test("text after a list still starts after the blank line", () => {
  const html = renderMarkdown("1. a\n2. b\n\nMy ranking: a.");
  assert.equal(html, "<ol><li>a</li><li>b</li></ol><br>My ranking: a.");
});

test("a blank line between a numbered and a bullet list still splits them", () => {
  const html = renderMarkdown("1. a\n\n- b");
  assert.match(html, /^<ol><li>a<\/li><\/ol>/);
  assert.match(html, /<ul><li>b<\/li><\/ul>$/);
});
