// Chat markdown turns model/tool output into HTML assigned via innerHTML.
// These guard two injection paths closed in the image renderer:
//   1. a src/href carrying its own [..](..) markdown can no longer be re-entered
//      by a later inline pass and break out of the attribute it sits in;
//   2. an external https image is rendered as a plain link, never an
//      auto-loading <img>, so AI/tool output cannot silently fetch a tracker.

import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../..");
const ctx = createContext({
  window: { addEventListener() {}, Prism: null, mermaid: null },
  document: { addEventListener() {}, querySelectorAll: () => [], getElementById: () => null },
  console, queueMicrotask, setTimeout,
});
runInContext(readFileSync(resolve(root, "public/scripts/markdown.js"), "utf8"), ctx);
const render = (md) => ctx.renderMarkdown(md);

test("a local /scratch image renders as an inline <img>", () => {
  const html = render("![shot](/scratch/s1/a.png)");
  assert.match(html, /<img class="chat-image" src="\/scratch\/s1\/a\.png"/);
});

test("an external https image renders as a link, never an auto-loading <img>", () => {
  const html = render("![x](https://evil.example/p.png?d=SECRET)");
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /<a [^>]*href="https:\/\/evil\.example\/p\.png\?d=SECRET"/);
});

test("a src that embeds its own markdown link cannot break out into new attributes", () => {
  // Before the fix the trailing [..](..) was rewritten INTO the emitted <img>
  // tag by the link pass, splitting it into onerror=/style= attributes.
  const html = render("![a](https://x.example/[b](https://y/onerror=alert(1)/style=position:fixed/) hi)");
  assert.doesNotMatch(html, /<img/);                  // external → link, not an image
  assert.doesNotMatch(html, /<[^>]*\sonerror\s*=/i);  // no tag carries a live onerror attribute
  assert.doesNotMatch(html, /<[^>]*\sstyle\s*=/i);    // no injected inline style attribute
});

test("a local image src that embeds markdown link syntax stays one <img> tag", () => {
  const html = render("![a](/scratch/s1/x.png?z=[b](https://y/onerror=alert(1)))");
  assert.doesNotMatch(html, /<[^>]*\sonerror\s*=/i); // the embedded markdown stayed inside the quoted src
  assert.doesNotMatch(html, /<a /);                   // link pass never re-entered the src
  assert.equal((html.match(/<img/g) || []).length, 1);
});

test("a local image inside a link renders as a clickable image", () => {
  const html = render("[![shot](/scratch/a.png)](https://example.com)");
  assert.match(html, /<a href="https:\/\/example\.com"[^>]*><img class="chat-image" src="\/scratch\/a\.png"[^>]*><\/a>/);
  assert.ok(!html.includes("\x00"), html);
});

test("an external image inside a link shows its alt text in one link", () => {
  const html = render("[![build](https://img.example/b.svg)](https://example.com)");
  assert.equal(html, '<a href="https://example.com" target="_blank" rel="noopener noreferrer">build</a>');
});

test("an external image without alt text inside a link shows its URL in one link", () => {
  const html = render("[![](https://img.example/b.svg)](https://example.com)");
  assert.equal(html, '<a href="https://example.com" target="_blank" rel="noopener noreferrer">https://img.example/b.svg</a>');
});
