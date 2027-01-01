// tests/integration/public/streaming-router.test.js
//
// Protocol contract for the browser streaming client. handleMessage() used to be
// one ~45-branch if-chain in handler.js; it is now a dispatch map fed by the
// domain files under public/scripts/streaming/events/. These tests pin what that
// restructuring must never lose: every message type keeps exactly one handler,
// unknown types stay a silent no-op, the page loads the modules in the order the
// shared globals require, and a full streamed turn still renders one bubble.

import "#require-box";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";

import { STREAMING_SCRIPTS } from "../../helpers/streamingScripts.js";

// Every type the client rendered before the split, plus the connection ack.
// Adding a type here without registering a handler fails; registering one
// without listing it here fails too — so the protocol surface stays explicit.
const EXPECTED_TYPES = [
  // lifecycle
  "status", "startup_breakdown", "provider", "model_status", "paths_updated", "agent_job_done",
  // turn
  "thinking", "tool", "reasoning_start", "reasoning_token", "reasoning_done",
  "stream_start", "token", "retract", "stream_end", "error",
  // context + session
  "context_compacting", "context_compacted", "handoff_written",
  "context_summarized", "summary_saved", "suggestions_saved", "session_created", "session_resumed", "session_branched",
  // knowledge
  "memories", "deleted", "ttl_chip", "skills_matched",
  "generated_file", "answer_artifacts", "no_tool_use_detected", "slow_local_turn_detected",
  // loop guards — the model lost its tools for one pass and had to answer
  "tool_repeat_break", "tool_step_limit",
  // tools + confirmations
  "tool_start", "tool_result", "delete_confirm_pending", "action_confirm_pending",
  "interrupts", "interrupt_decided", "setting_applied", "sandbox_net_ask", "sandbox_net_answered", "switch_needs_choice",
  // round table + discuss
  "roundtable_phase", "roundtable_agreed", "roundtable_no_agreement", "roundtable_error",
  "discuss_summary", "discuss_staged", "discuss_declined",
  "workflow_suggestion", "workflow_saved", "workflow_replay", "plan_step", "plan_drift", "turn_complete",
].sort();

class FakeClassList {
  #classes = new Set();
  add(name) { this.#classes.add(name); }
  remove(name) { this.#classes.delete(name); }
  contains(name) { return this.#classes.has(name); }
  toggle(name, force) {
    const enabled = force === undefined ? !this.contains(name) : Boolean(force);
    if (enabled) this.add(name); else this.remove(name);
    return enabled;
  }
}

class FakeElement {
  constructor(tag = "div") {
    this.tagName = tag;
    this.classList = new FakeClassList();
    this.style = {};
    this.dataset = {};
    this.innerHTML = "";
    this.textContent = "";
    this.title = "";
    this.value = "";
    this.disabled = false;
    this._children = new Map();
    this.appended = [];
  }
  addEventListener() {}
  removeEventListener() {}
  removeAttribute() {}
  setAttribute() {}
  getAttribute() { return null; }
  hasAttribute() { return false; }
  focus() {}
  blur() {}
  click() {}
  remove() { this.isConnected = false; }
  appendChild(el) { this.appended.push(el); return el; }
  insertBefore(el) { this.appended.push(el); return el; }
  prepend(el) { this.appended.unshift(el); el.isConnected = true; return el; }
  append() {}
  before() {}
  after() {}
  replaceWith() {}
  replaceChild() {}
  insertAdjacentHTML() {}
  querySelector(sel) {
    if (!this._children.has(sel)) this._children.set(sel, new FakeElement());
    return this._children.get(sel);
  }
  querySelectorAll() { return []; }
}

function makeDocument() {
  const byId = new Map();
  const bySelector = new Map();
  return {
    getElementById(id) {
      if (!byId.has(id)) byId.set(id, new FakeElement());
      return byId.get(id);
    },
    querySelector(sel) {
      if (!bySelector.has(sel)) bySelector.set(sel, new FakeElement());
      return bySelector.get(sel);
    },
    createElement(tag) { return new FakeElement(tag); },
    addEventListener() {},
    removeEventListener() {},
  };
}

// One shared vm context standing in for the sequence of <script> tags that share
// a window in production (no bundler, no modules).
function loadApp() {
  const doc = makeDocument();
  const messagesEl = doc.getElementById("messages");
  const context = vm.createContext({
    console,
    document: doc,
    localStorage: { getItem: () => null, setItem() {} },
    navigator: { userAgent: "node-test" },
    setTimeout() {}, clearTimeout() {}, setInterval() {}, clearInterval() {},
    requestAnimationFrame(fn) { fn(); },
    CSS: { escape: (s) => String(s) },
    maxCtx: 0,
    window: null,
  });
  context.window = context;
  context.addEventListener = () => {};
  context.matchMedia = () => ({ matches: false, addEventListener() {} });
  context.t = (key, params) => (params ? `${key}(${JSON.stringify(params)})` : key);
  context.connect = () => {};
  context.applyRoundtableAvailability = () => {};
  context.syncModelSelection = () => {};
  context.syncChipStateLabel = () => {};
  context.messagesEl = messagesEl;
  context.escapeHtml = (s) => String(s ?? "");
  context.scrollToBottom = () => {};

  vm.runInContext(
    readFileSync(new URL("../../../public/index.js", import.meta.url), "utf8"),
    context, { filename: "public/index.js" },
  );
  for (const filename of STREAMING_SCRIPTS) {
    vm.runInContext(
      readFileSync(new URL(`../../../${filename}`, import.meta.url), "utf8"),
      context, { filename },
    );
  }
  return { context, doc, messagesEl };
}

// ─── Load-order contract ─────────────────────────────────────────────────────

test("index.html loads exactly the streaming modules the tests exercise, in order", () => {
  const html = readFileSync(resolve("public/index.html"), "utf8");
  const loaded = [...html.matchAll(/<script src="(scripts\/streaming\/[^"]+)"><\/script>/g)]
    .map(m => `public/${m[1]}`);
  assert.deepEqual(loaded, STREAMING_SCRIPTS,
    "public/index.html and tests/helpers/streamingScripts.js drifted apart");
});

test("the router is defined before the event files that register into it", () => {
  assert.equal(STREAMING_SCRIPTS[0], "public/scripts/streaming/state.js");
  assert.equal(STREAMING_SCRIPTS[1], "public/scripts/streaming/handler.js");
  const firstEvent = STREAMING_SCRIPTS.findIndex(f => f.includes("/events/"));
  assert.ok(firstEvent > 1, "event domain files must load after handler.js");
});

// ─── Dispatch completeness ───────────────────────────────────────────────────

test("every supported message type has exactly one registered handler", () => {
  const { context } = loadApp();
  // Spread into this realm: the vm's Array has a different prototype identity.
  assert.deepEqual([...context.window.Aperio.streamRouter.types()], EXPECTED_TYPES);
});

test("registering a second handler for a type is a load-time error", () => {
  const { context } = loadApp();
  assert.throws(
    () => context.window.Aperio.streamRouter.on("stream_end", () => {}),
    /duplicate handler registered for "stream_end"/,
  );
});

test("an unknown or malformed message is ignored rather than thrown", () => {
  const { context } = loadApp();
  assert.doesNotThrow(() => context.handleMessage({ type: "type_from_a_newer_server" }));
  assert.doesNotThrow(() => context.handleMessage({}));
  assert.doesNotThrow(() => context.handleMessage(null));
});

// ─── One streamed turn, end to end ───────────────────────────────────────────

test("a full streamed turn renders one answer bubble and settles the UI", () => {
  const { context } = loadApp();
  const finalized = [];
  const bubble = { wrap: new FakeElement(), bubble: new FakeElement() };
  context.createStreamingBubble = () => bubble;
  context.finalizeStreamingBubble = (b, text) => finalized.push(text);
  context.addThinking = () => {};
  context.removeThinking = () => {};
  context.removeToolIndicator = () => {};
  context.setStatus = () => {};
  context.settleTurnTimer = () => {};
  context.updateContextBar = () => {};
  context._scheduleStreamRender = () => {};
  context._refineStartupBanner = () => {};
  context._annotateTokenBadges = () => {};
  context.chatInput = new FakeElement();
  context.sendBtn = new FakeElement();
  context.stopBtn = new FakeElement();

  context.handleMessage({ type: "thinking" });
  context.handleMessage({ type: "stream_start" });
  context.handleMessage({ type: "token", text: "Hello" });
  context.handleMessage({ type: "token", text: ", world" });
  context.handleMessage({ type: "stream_end", usage: { output_tokens: 4, input_tokens: 10 } });

  assert.deepEqual(finalized, ["Hello, world"], "the turn produced exactly one finalized bubble");
  assert.equal(vm.runInContext("streamingBubble", context), null, "bubble state is released");
  assert.equal(vm.runInContext("streamingText", context), "", "buffered text is released");
  assert.equal(vm.runInContext("isThinking", context), false);
  assert.equal(context.stopBtn.style.display, "none", "the stop button is retired");
});

test("aggregate Codex work metrics never update context occupancy", () => {
  const { context } = loadApp();
  const finalized = [];
  const contextBarCalls = [];
  const bubble = { wrap: new FakeElement(), bubble: new FakeElement() };
  context.createStreamingBubble = () => bubble;
  context.finalizeStreamingBubble = (b, text, stats) => finalized.push({ text, stats });
  context.addThinking = () => {};
  context.removeThinking = () => {};
  context.removeToolIndicator = () => {};
  context.setStatus = () => {};
  context.settleTurnTimer = () => {};
  context.updateContextBar = (...args) => contextBarCalls.push(args);
  context._scheduleStreamRender = () => {};
  context._refineStartupBanner = () => {};
  context._annotateTokenBadges = () => {};
  context.chatInput = new FakeElement();
  context.sendBtn = new FakeElement();
  context.stopBtn = new FakeElement();
  vm.runInContext("requestStartTime = Date.now() - 1000", context);

  context.handleMessage({ type: "stream_start" });
  context.handleMessage({ type: "token", text: "Done" });
  context.handleMessage({ type: "stream_end", usage: {
    input_tokens: 900000,
    input_tokens_kind: "aggregate",
    output_tokens: 10,
    tool_calls: 12,
    internal_steps: 24,
    elapsed_ms: 4500,
  } });

  assert.equal(contextBarCalls.length, 0);
  assert.equal(finalized.length, 1);
  assert.equal(finalized[0].stats.inputTokensKind, "aggregate");
  assert.equal(finalized[0].stats.toolCalls, 12);
  assert.equal(finalized[0].stats.internalSteps, 24);
  assert.equal(finalized[0].stats.workElapsedMs, 4500);
});

test("a retract drops the streamed bubble and its buffered text", () => {
  const { context } = loadApp();
  const bubble = { wrap: new FakeElement(), bubble: new FakeElement() };
  context.createStreamingBubble = () => bubble;
  context.removeThinking = () => {};
  context.removeToolIndicator = () => {};
  context.setStatus = () => {};
  context._scheduleStreamRender = () => {};
  context.chatInput = new FakeElement();
  context.sendBtn = new FakeElement();
  context.stopBtn = new FakeElement();

  context.handleMessage({ type: "stream_start" });
  context.handleMessage({ type: "token", text: '{"name":"read_file"' });
  context.handleMessage({ type: "retract" });

  assert.equal(vm.runInContext("streamingBubble", context), null);
  assert.equal(vm.runInContext("streamingText", context), "");
});

function loadReasoningApp() {
  const { context, doc, messagesEl } = loadApp();
  doc.createTextNode = (text) => ({ textContent: text });
  const store = new Map();
  context.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  messagesEl.querySelectorAll = (sel) => sel === ".reasoning-wrap"
    ? messagesEl.appended.filter(el => el.className === "reasoning-wrap")
    : [];
  context.createStreamingBubble = () => ({ wrap: new FakeElement(), bubble: new FakeElement() });
  context.finalizeStreamingBubble = () => {};
  context.addThinking = () => {};
  context.removeThinking = () => {};
  context.removeToolIndicator = () => {};
  context.setStatus = () => {};
  context.settleTurnTimer = () => {};
  context.updateContextBar = () => {};
  context._scheduleStreamRender = () => {};
  context._refineStartupBanner = () => {};
  context.chatInput = new FakeElement();
  context.sendBtn = new FakeElement();
  context.stopBtn = new FakeElement();
  const reasoningWraps = () => messagesEl.appended.filter(el => el.className === "reasoning-wrap");
  return { context, store, reasoningWraps };
}

const thinkingChips = (wrap) => wrap.querySelector(".reasoning-flat-label").appended.map(el => el.textContent);

test("a later turn's thinking count never lands on an earlier turn's reasoning block", () => {
  const { context, store, reasoningWraps } = loadReasoningApp();
  const turn = (thinking) => {
    context.handleMessage({ type: "thinking" });
    context.handleMessage({ type: "reasoning_start" });
    context.handleMessage({ type: "reasoning_token", text: "short thought" });
    context.handleMessage({ type: "reasoning_done" });
    context.handleMessage({ type: "stream_start" });
    context.handleMessage({ type: "token", text: "Hello." });
    context.handleMessage({ type: "stream_end", usage: { output_tokens: 8, thinking_tokens: thinking, input_tokens: 100 } });
  };

  turn(314);
  store.set("aperio-reasoning", "false");
  turn(434);
  turn(135);

  const wraps = reasoningWraps();
  assert.equal(wraps.length, 1, "only the first turn showed a reasoning block");
  assert.deepEqual(thinkingChips(wraps[0]), ["🧠 +314"]);
});

test("thinking that was stopped keeps its count and says when it was stopped", () => {
  const { context, reasoningWraps } = loadReasoningApp();
  let stats = null;
  context.finalizeStreamingBubble = (_bubble, _text, s) => { stats = s; };
  vm.runInContext("requestStartTime = Date.now() - 1000", context);
  for (const message of [
    { type: "thinking" }, { type: "stream_start" }, { type: "reasoning_start" },
    { type: "reasoning_token", text: "short thought" },
    { type: "reasoning_done", stopped_after_ms: 180000 },
    { type: "stream_start" }, { type: "token", text: "Hello." }, { type: "reasoning_done" },
    { type: "stream_end", usage: { output_tokens: 700, thinking_tokens: 0, discarded_thinking_tokens: 347, input_tokens: 100 } },
  ]) context.handleMessage(message);

  const [wrap] = reasoningWraps();
  assert.deepEqual(thinkingChips(wrap), ["🧠 +347"]);
  assert.equal(wrap.querySelector(".reasoning-bubble summary span").textContent, 'msg_reasoning_stopped({"time":"3 min"})');
  assert.equal(stats.outputTokens - stats.thinkingTokens, 700, "the answer count is the retry's own output");
});

function loadBannerApp() {
  const { context, doc } = loadApp();
  const timers = new Map();
  let nextTimer = 1;
  context.setTimeout = (fn, ms) => { timers.set(nextTimer, { fn, ms }); return nextTimer++; };
  context.clearTimeout = (id) => { timers.delete(id); };
  vm.runInContext(readFileSync(resolve("public/scripts/rendering.js"), "utf8"), context);
  const runTimers = () => {
    while (timers.size) {
      const [id, { fn }] = timers.entries().next().value;
      timers.delete(id);
      fn();
    }
  };
  const banners = () => doc.querySelector(".chat-area").appended.filter(el => el.isConnected);
  const bannerText = () => banners()[0]?.querySelector(".ctx-banner-text").textContent;
  const meter = () => doc.getElementById("ctxText").textContent;
  return { context, runTimers, banners, bannerText, meter };
}

const COMPACTING = { type: "context_compacting", used: 13111, max: 15073, pct: 87 };
const COMPACTED = { type: "context_compacted", ok: true, used: 9676, max: 15073, pct: 64 };

test("the banner and the header show the same percentage when a compact starts", () => {
  const { context, banners, bannerText, meter } = loadBannerApp();
  context.updateContextBar(14000, 15073);
  context.handleMessage(COMPACTING);

  assert.equal(banners().length, 1);
  assert.equal(bannerText(), 'ctx_compacting({"pct":87})');
  assert.match(meter(), /· 87%$/);
});

test("the header goes down after a compact and follows the next turn from there", () => {
  const { context, banners, bannerText, meter } = loadBannerApp();
  context.handleMessage(COMPACTING);
  context.handleMessage(COMPACTED);

  assert.equal(banners().length, 1, "the done text replaces the start text");
  assert.equal(bannerText(), "ctx_compacted");
  assert.match(meter(), /· 64%$/);
  context.updateContextBar(9800, 15073, 100);
  assert.match(meter(), /· 66%$/);
});

test("the done banner goes away by itself, and a stopped compact leaves no banner", () => {
  const { context, runTimers, banners } = loadBannerApp();
  context.handleMessage(COMPACTING);
  context.handleMessage(COMPACTED);
  runTimers();
  assert.equal(banners().length, 0);

  context.handleMessage(COMPACTING);
  context.handleMessage({ ...COMPACTING, type: "context_compacted", ok: false });
  runTimers();
  assert.equal(banners().length, 0);
});

test("a second compact keeps its banner when the first done timer was still open", () => {
  const { context, runTimers, banners, bannerText } = loadBannerApp();
  context.handleMessage(COMPACTING);
  context.handleMessage(COMPACTED);
  context.handleMessage(COMPACTING);
  runTimers();
  assert.equal(banners().length, 1);
  assert.equal(bannerText(), 'ctx_compacting({"pct":87})');
});

test("the page asks before it saves a summary, and asks again when the save fails", () => {
  const { context, banners, bannerText } = loadBannerApp();
  const sent = [];
  context.safeSend = (raw) => sent.push(JSON.parse(raw));
  context.handleMessage({ type: "context_summarized", ok: true });
  assert.match(banners()[0].innerHTML, /ctx_summary_ask[\s\S]*saveSummary[\s\S]*skipSummary/);
  assert.deepEqual(sent, [], "nothing is saved before the answer");

  context.saveSummary();
  assert.equal(banners().length, 0);
  context.handleMessage({ type: "summary_saved", ok: false });
  assert.match(banners()[0].innerHTML, /ctx_summary_failed[\s\S]*saveSummary/);

  context.saveSummary();
  context.handleMessage({ type: "summary_saved", ok: true });
  assert.equal(bannerText(), "ctx_summary_saved");
  assert.deepEqual(sent, [{ type: "save_summary", accepted: true }, { type: "save_summary", accepted: true }]);
});

test("No thanks closes the summary question and tells the server", () => {
  const { context, banners } = loadBannerApp();
  const sent = [];
  context.safeSend = (raw) => sent.push(JSON.parse(raw));
  context.handleMessage({ type: "context_summarized", ok: true });
  context.skipSummary();
  assert.equal(banners().length, 0);
  assert.deepEqual(sent, [{ type: "save_summary", accepted: false }]);
});
