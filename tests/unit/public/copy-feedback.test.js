import "#require-box";
import test from "node:test";
import assert from "node:assert/strict";
import { loadMarkdownScript } from "./markdown-context.js";

function fakeButton() {
  const classes = new Set();
  return { innerHTML: "Copy", classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) }, classes };
}

function withClipboard(writeText) {
  const ctx = loadMarkdownScript();
  ctx.navigator = { clipboard: { writeText } };
  return ctx;
}

test("the button says copied only after the text reached the clipboard", async () => {
  const written = [];
  const ctx = withClipboard(async (text) => { written.push(text); });
  const btn = fakeButton();
  assert.equal(await ctx.copyWithFeedback(btn, "hello", "Copied", "Copy", 1), true);
  assert.deepEqual(written, ["hello"]);
  assert.equal(btn.innerHTML, "Copied");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(btn.innerHTML, "Copy");
  assert.equal(btn.classes.size, 0);
});

test("a refused clipboard leaves the button alone and does not throw", async () => {
  const ctx = withClipboard(async () => { throw new Error("NotAllowedError"); });
  const btn = fakeButton();
  assert.equal(await ctx.copyWithFeedback(btn, "hello", "Copied", "Copy"), false);
  assert.equal(btn.innerHTML, "Copy");
});

test("a page with no clipboard access does not throw", async () => {
  const ctx = loadMarkdownScript();
  ctx.navigator = {};
  assert.equal(await ctx.copyWithFeedback(fakeButton(), "hello", "Copied", "Copy"), false);
});
