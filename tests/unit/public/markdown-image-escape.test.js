// tests/unit/public/markdown-image-escape.test.js
//
// renderMarkdown() builds inline image/link tags fed to innerHTML. A LOCAL
// (/scratch, /uploads) image renders as an <img>; its src is escaped exactly
// once (the shared entity pass already ran, so only the remaining " is
// encoded). An EXTERNAL https image is NOT an auto-loading <img> (it could
// silently fetch a tracker) — it renders as a link instead. These guard both.
//
// markdown.js is a plain browser script with no exports and one top-level
// window.addEventListener, so it is evaluated in a vm context with a stub
// window rather than imported.

import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMarkdownScript } from "./markdown-context.js";

const ctx = loadMarkdownScript();
const renderMarkdown = ctx.renderMarkdown;

test("an external image renders as a link with its URL escaped once", () => {
  const html = renderMarkdown("![pic](https://example.com/image.png?w=100&h=100)");
  assert.doesNotMatch(html, /<img/);
  assert.ok(
    html.includes('href="https://example.com/image.png?w=100&amp;h=100"'),
    `href was not escaped exactly once: ${html}`
  );
  assert.ok(!html.includes("&amp;amp;"), `href was double-encoded: ${html}`);
});

test("a /scratch image URL with a query string is not double-escaped", () => {
  const html = renderMarkdown("![pic](/scratch/out.png?w=100&h=100)");
  assert.ok(
    html.includes('src="/scratch/out.png?w=100&amp;h=100"'),
    `src was not escaped exactly once: ${html}`
  );
  assert.ok(!html.includes("&amp;amp;"), `src was double-encoded: ${html}`);
});

test("a /uploads image URL with a query string is not double-escaped", () => {
  const html = renderMarkdown("![pic](/uploads/out.png?w=100&h=100)");
  assert.ok(
    html.includes('src="/uploads/out.png?w=100&amp;h=100"'),
    `src was not escaped exactly once: ${html}`
  );
  assert.ok(!html.includes("&amp;amp;"), `src was double-encoded: ${html}`);
});

test("a quote in an external image URL cannot break out of the href attribute", () => {
  const html = renderMarkdown('![pic](https://example.com/"onerror="x)');
  assert.ok(!/onerror="x/.test(html), `event handler leaked into markup: ${html}`);
  assert.match(html, /<a [^>]*href="[^"]*&quot;onerror=&quot;x"/);
});

test("unsupported schemes are not rendered as images", () => {
  const html = renderMarkdown("![pic](javascript:alert(1))");
  assert.ok(!html.includes('<img'), `unsafe scheme was rendered as an image: ${html}`);
  const html2 = renderMarkdown("![pic](data:text/html,<script>alert(1)</script>)");
  assert.ok(!html2.includes('<img'), `unsafe scheme was rendered as an image: ${html2}`);
});

test("alt text with quotes stays safely escaped on a local image", () => {
  const html = renderMarkdown(`![Bob's "great" pic](/scratch/image.png)`);
  assert.ok(
    html.includes('alt="Bob&#39;s &quot;great&quot; pic"'),
    `alt text was not escaped correctly: ${html}`
  );
});
