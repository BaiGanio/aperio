import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, "../../../public/scripts/markdown.js"), "utf8");
const ctx = createContext({
  window: { addEventListener() {}, Prism: null, mermaid: null },
  document: { addEventListener() {}, querySelectorAll: () => [] },
  console,
  queueMicrotask,
  setTimeout,
});
runInContext(source, ctx);
const renderMarkdown = ctx.renderMarkdown;

const anchor = (url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;

test("a bare URL in parentheses becomes a link without the closing parenthesis", () => {
  const html = renderMarkdown("Spain won (https://en.wikipedia.org/wiki/2026_FIFA_World_Cup)");
  assert.ok(html.includes("(" + anchor("https://en.wikipedia.org/wiki/2026_FIFA_World_Cup") + ")"), html);
});

test("a URL with balanced parentheses keeps them", () => {
  const html = renderMarkdown("see https://en.wikipedia.org/wiki/Mercury_(planet) now");
  assert.ok(html.includes(anchor("https://en.wikipedia.org/wiki/Mercury_(planet)")), html);
});

test("sentence punctuation after a URL stays outside the link", () => {
  const html = renderMarkdown("Read https://example.com/page. Then https://example.org, too");
  assert.ok(html.includes(anchor("https://example.com/page") + "."), html);
  assert.ok(html.includes(anchor("https://example.org") + ","), html);
});

test("a URL in a list item becomes a link", () => {
  const html = renderMarkdown("- **FOX Sports:** Spain won (https://www.fox.com/soccer/fifa-world-cup/scores)");
  assert.ok(html.includes(anchor("https://www.fox.com/soccer/fifa-world-cup/scores")), html);
});

test("a markdown link is not linked twice", () => {
  const html = renderMarkdown("[home](https://example.com)");
  assert.equal(html.match(/<a /g).length, 1, html);
});

test("URLs in inline code, code blocks and images stay as they are", () => {
  const code = renderMarkdown("run `curl https://example.com`");
  assert.ok(!code.includes("<a "), code);
  const block = renderMarkdown("```\ncurl https://example.com\n```");
  assert.ok(!block.includes("<a "), block);
  const img = renderMarkdown("![chart](https://example.com/a.png)");
  assert.ok(!img.includes("<a "), img);
});

test("a URL in angle brackets does not swallow the escaped bracket", () => {
  const html = renderMarkdown("<https://example.com>");
  assert.ok(html.includes("&lt;" + anchor("https://example.com") + "&gt;"), html);
});

test("a query string is escaped once and a quote cannot open an attribute", () => {
  const amp = renderMarkdown("go https://example.com/?a=1&b=2 now");
  assert.ok(amp.includes('href="https://example.com/?a=1&amp;b=2"'), amp);
  const quote = renderMarkdown('x https://example.com/" onmouseover="alert(1)');
  assert.ok(!/<a [^>]*onmouseover/.test(quote), quote);
});

test("text without a scheme is not linked", () => {
  assert.ok(!renderMarkdown("visit example.com or https:// alone").includes("<a "));
});
