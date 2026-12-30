// rendering.js builds a few status banners with innerHTML. The job-done and
// handoff banners carry server/agent-supplied text (job id, model, error,
// handoff path) that must be HTML-escaped so a crafted value cannot inject an
// element — e.g. an <iframe srcdoc> that loads script from the one CDN the CSP
// still trusts.

import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../..");

function makeDom() {
  const made = [];
  const el = () => {
    const node = {
      style: {}, dataset: {}, className: "", _html: "",
      set innerHTML(v) { this._html = v; }, get innerHTML() { return this._html; },
      setAttribute() {}, appendChild() {}, prepend() {}, remove() {},
      querySelector: () => null, classList: { add() {}, remove() {}, toggle() {} },
    };
    made.push(node);
    return node;
  };
  const chatArea = { prepend(node) { this.last = node; } };
  return {
    made, chatArea,
    document: {
      createElement: el,
      querySelector: (sel) => (sel === ".chat-area" ? chatArea : null),
      getElementById: () => null,
      addEventListener() {},
    },
  };
}

const dom = makeDom();
const ctx = createContext({
  window: { addEventListener() {}, resetContextBar() {} },
  document: dom.document,
  console, setTimeout: () => 0, clearTimeout() {}, getComputedStyle: () => ({ display: "none" }),
  // escapeHtml is a global defined by other concatenated scripts in the browser.
  escapeHtml: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
  t: (k, p) => k + (p ? JSON.stringify(p) : ""),
});
runInContext(readFileSync(resolve(root, "public/scripts/rendering.js"), "utf8"), ctx);

const EVIL = '<iframe srcdoc="<script src=https://cdn.jsdelivr.net/gh/attacker/r/x.js></script>">';

test("agent-job banner escapes job id, model and error", () => {
  dom.chatArea.last = null;
  ctx.showAgentJobBanner({ jobId: EVIL, verdict: "error", model: EVIL, error: EVIL, trigger: EVIL });
  const html = dom.chatArea.last._html;
  assert.doesNotMatch(html, /<iframe/);
  assert.match(html, /&lt;iframe/);
});

test("agent-job banner says when a job waits for approval", () => {
  dom.chatArea.last = null;
  ctx.showAgentJobBanner({ jobId: "nightly", verdict: "needs_approval" });
  assert.match(dom.chatArea.last._html, /needs approval/);
  assert.doesNotMatch(dom.chatArea.last._html, /failed|finished/);
});

test("handoff-result banner escapes the written path", () => {
  dom.chatArea.last = null;
  ctx.showHandoffResult(true, { path: EVIL, rotated: false });
  assert.doesNotMatch(dom.chatArea.last._html, /<iframe/);
  assert.match(dom.chatArea.last._html, /&lt;iframe/);
});

test("handoff-failure banner escapes the reason", () => {
  dom.chatArea.last = null;
  ctx.showHandoffResult(false, { reason: EVIL });
  assert.doesNotMatch(dom.chatArea.last._html, /<iframe/);
});
