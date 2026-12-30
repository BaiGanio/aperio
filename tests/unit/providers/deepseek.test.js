// tests/lib/agent/providers/deepseek.test.js
//
// Tests for runDeepSeekLoop. Mocks globalThis.fetch (HTTP) and logger.
// The real LlamaCppStreamHandler and ToolExecutor process the mock SSE
// responses (same approach as llamacpp.test.js).

import "#require-box";
import { assertStopDuringAnswerEndsTurn, assertStopDuringToolEndsTurn } from "../../helpers/stopMidTurn.js";
import { describe, test, mock, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";

// ─── Logger mock ──────────────────────────────────────────────────────────

import logger from "../../../lib/helpers/logger.js";

let infoCalls = [];
let warnCalls = [];
let errorCalls = [];

before(() => {
  mock.method(logger, "info",  (...args) => { infoCalls.push(args); });
  mock.method(logger, "warn",  (...args) => { warnCalls.push(args); });
  mock.method(logger, "error", (...args) => { errorCalls.push(args); });
});

after(() => {
  mock.restoreAll();
});

// ─── Dynamic import ───────────────────────────────────────────────────────

let runDeepSeekLoop;

before(async () => {
  const mod = await import("../../../lib/agent/providers/deepseek.js");
  runDeepSeekLoop = mod.runDeepSeekLoop;
});

// ─── Helpers ──────────────────────────────────────────────────────────────

function baseCtx(overrides = {}) {
  return {
    provider: {
      name: "deepseek",
      model: "deepseek-chat",
      baseURL: "https://api.deepseek.com",
      apiKey: "sk-test",
      contextWindow: 64000,
      vision: false,
    },
    callTool: mock.fn(),
    getSystemPrompt: () => "You are a helpful assistant.",
    getOpenAiTools: () => [],
    reasoningAdapter: {
      createState: () => ({}),
      processDelta: (delta, _state, emit) => ({ contentToken: delta?.content ?? "" }),
      thinks: false,
      stripReasoning: (t) => t,
    },
    state: { noTools: false, thinks: false },
    ...overrides,
  };
}

/** Mock SSE ReadableStream from data chunks. */
function sseStream(chunks) {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(ctrl) {
      for (const c of chunks) ctrl.enqueue(enc.encode(c));
      ctrl.close();
    },
  });
}

function mockFetchSSE(chunks) {
  mock.method(globalThis, "fetch", async (url, options) => {
    return {
      ok: true, status: 200,
      body: sseStream(chunks),
      text: async () => "",
    };
  });
}

function mockFetchError(status, body, overrides = {}) {
  mock.method(globalThis, "fetch", async () => ({
    ok: false, status, text: async () => body, body: null,
    ...overrides,
  }));
}

function reset() {
  infoCalls = [];
  warnCalls = [];
  errorCalls = [];
}

/** Build SSE chunks that stream back a text response. */
function textSSEChunks(text) {
  return [
    'data: {"id":"ds-1","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}],"usage":null}\n\n',
    ...text.match(/.{1,20}/g).map(chunk =>
      `data: {"id":"ds-1","choices":[{"index":0,"delta":{"content":"${chunk}"},"finish_reason":null}],"usage":null}\n\n`
    ),
    'data: {"id":"ds-1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":10,"output_tokens":6}}\n\n',
    'data: [DONE]\n\n',
  ];
}

// =============================================================================
// runDeepSeekLoop — successful text response
// =============================================================================
describe("runDeepSeekLoop — text response", () => {
  afterEach(() => { reset(); });

  test("returns model response text from SSE stream", async () => {
    mockFetchSSE(textSSEChunks("Hello world"));

    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };
    const ctx = baseCtx();

    const result = await runDeepSeekLoop(messages, emitter, {}, undefined, () => {}, ctx);
    assert.equal(result, "Hello world");
  });

  // NOTE: empty-content path is not tested here because ToolExecutor may
  // return null and continue the loop instead of returning empty string.
});

// =============================================================================
// runDeepSeekLoop — Stop/abort latch (F-R2-04)
// =============================================================================
describe("runDeepSeekLoop — Stop/abort latch (F-R2-04)", () => {
  afterEach(() => { reset(); });

  test("Stop pressed during prepareModelContext is not lost even after wsHandler nulls its abortController reference", async () => {
    let requestCount = 0;
    let currentController = null;
    const getAbort = () => currentController;
    const setAbort = (c) => { currentController = c; };

    const prepareModelContext = mock.fn(async () => {
      currentController.abort();
      currentController = null;
      return { messages: [{ role: "user", content: "hi" }], systemPrompt: "sys", tools: [] };
    });
    mock.method(globalThis, "fetch", async () => {
      requestCount++;
      return { ok: true, status: 200, body: sseStream([]), text: async () => "" };
    });

    const ctx = baseCtx({ prepareModelContext });
    const messages = [{ role: "user", content: "Hello" }];
    const emitter = { send: mock.fn() };

    const result = await runDeepSeekLoop(messages, emitter, {}, getAbort, setAbort, ctx);

    assert.equal(result, "");
    assert.equal(requestCount, 0, "must never open a fetch request once Stop was observed during context prep");
    const last = emitter.send.mock.calls[emitter.send.mock.calls.length - 1].arguments[0];
    assert.equal(last.type, "stream_end");
    assert.equal(last.text, "");
  });

  test("Stop during a tool ends the turn: no next tool, no next request (F-R4-A17-1)", () =>
    assertStopDuringToolEndsTurn(runDeepSeekLoop, (extra) => baseCtx(extra)));

  test("Stop during an answer ends the turn without an error (F-R4-A17-1)", () =>
    assertStopDuringAnswerEndsTurn(runDeepSeekLoop, (extra) => baseCtx(extra)));
});

// =============================================================================
// runDeepSeekLoop — error paths
// =============================================================================
describe("runDeepSeekLoop — error paths", () => {
  afterEach(() => { reset(); });

  test("an error in the stream is shown: no tool runs and nothing is saved (F-R4-A06-5)", async () => {
    mockFetchSSE([
      'data: {"choices":[{"index":0,"delta":{"content":"Half an answer"}}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"t1","function":{"name":"write_file","arguments":"{}"}}]}}]}\n\n',
      'data: {"error":{"message":"server overloaded"}}\n\n',
    ]);
    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };
    const ctx = baseCtx({ getOpenAiTools: () => [{ type: "function", function: { name: "write_file", parameters: {} } }] });
    const result = await runDeepSeekLoop(messages, emitter, {}, undefined, () => {}, ctx);
    const sent = emitter.send.mock.calls.map(call => call.arguments[0]);
    assert.equal(result, "server overloaded");
    assert.ok(sent.some(event => event.type === "token" && /DeepSeek error: server overloaded/.test(event.text)));
    assert.equal(sent.at(-1).failed, true);
    assert.equal(ctx.callTool.mock.callCount(), 0);
    assert.equal(messages.length, 1);
  });

  test("returns error when API returns non-200", async () => {
    mockFetchError(401, JSON.stringify({ error: { message: "Invalid API key" } }));

    const messages = [{ role: "user", content: "Hello" }];
    const emitter = { send: mock.fn() };
    const ctx = baseCtx();

    const result = await runDeepSeekLoop(messages, emitter, {}, undefined, () => {}, ctx);
    assert.ok(result.includes("Invalid API key"));
  });

  test("returns timeout error when fetch times out", async () => {
    mock.method(globalThis, "fetch", async () => {
      const e = new Error("The user aborted a request.");
      e.name = "AbortError";
      throw e;
    });

    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };
    const ctx = baseCtx();

    const result = await runDeepSeekLoop(messages, emitter, {}, undefined, () => {}, ctx);
    assert.equal(result, ""); // AbortError returns empty
  });

  test("a request timeout set after import ends a hung request at the new value", { timeout: 5000 }, async () => {
    const saved = process.env.DEEPSEEK_FETCH_TIMEOUT_MS;
    process.env.DEEPSEEK_FETCH_TIMEOUT_MS = "50";
    try {
      mock.method(globalThis, "fetch", async (url, init) => new Promise((_, reject) =>
        init.signal.addEventListener("abort", () => reject(Object.assign(new Error("timed out"), { name: "TimeoutError" })))));
      await runDeepSeekLoop([{ role: "user", content: "Hi" }], { send: mock.fn() }, {}, undefined, () => {}, baseCtx());
      assert.ok(warnCalls.some(([m]) => /timed out after 0\.05s/.test(String(m))), "should time out after the 50ms set after import");
    } finally {
      if (saved === undefined) delete process.env.DEEPSEEK_FETCH_TIMEOUT_MS;
      else process.env.DEEPSEEK_FETCH_TIMEOUT_MS = saved;
    }
  });

  test("logs error on failed request", async () => {
    mock.method(globalThis, "fetch", async () => { throw new Error("Network failure"); });

    const messages = [{ role: "user", content: "Test" }];
    const emitter = { send: mock.fn() };
    const ctx = baseCtx();

    const result = await runDeepSeekLoop(messages, emitter, {}, undefined, () => {}, ctx);
    assert.ok(result.includes("Network failure"));
    assert.ok(errorCalls.some(a => a[0].includes("request failed")));
  });
});

// =============================================================================
// runDeepSeekLoop — image error retry
// =============================================================================
describe("runDeepSeekLoop — image error retry", () => {
  afterEach(() => { reset(); });

  test("retries without images when API rejects image content", async () => {
    let fetchCount = 0;

    mock.method(globalThis, "fetch", async (url, options) => {
      fetchCount++;
      const body = JSON.parse(options.body);
      const hasImages = body.messages.some(m =>
        Array.isArray(m.content) && m.content.some(b => b.type === "image_url")
      );

      if (fetchCount === 1 && hasImages) {
        // First request has images → reject
        return {
          ok: false, status: 400,
          text: async () => JSON.stringify({ error: { message: "unknown variant `image_url`" } }),
          body: null,
        };
      }

      // Retry succeeds
      return {
        ok: true, status: 200,
        body: sseStream(textSSEChunks("Text-only response")),
        text: async () => "",
      };
    });

    const messages = [{
      role: "user",
      content: [
        { type: "text", text: "Describe this image" },
        { type: "image", source: { media_type: "image/png", data: "abc" } },
      ],
    }];
    const emitter = { send: mock.fn() };
    // Use a vision-capable provider so the bridge is skipped — exercises the
    // native image_url path itself, independent of whether any real DeepSeek
    // model currently sets vision:true.
    const ctx = baseCtx({
      provider: { ...baseCtx().provider, vision: true },
    });

    const result = await runDeepSeekLoop(messages, emitter, {}, undefined, () => {}, ctx);
    assert.equal(result, "Text-only response");
    assert.equal(fetchCount, 2, "should retry once after image error");
    assert.ok(warnCalls.some(a => a[0].includes("rejected image content")),
      "should warn about image rejection");
  });
});

// =============================================================================
// runDeepSeekLoop — tool call cycle
// =============================================================================
describe("runDeepSeekLoop — tool call cycle", () => {
  afterEach(() => { reset(); });

  test("executes tool calls and returns final text", async () => {
    let fetchCount = 0;

    mock.method(globalThis, "fetch", async () => {
      fetchCount++;
      if (fetchCount === 1) {
        // First response returns a tool call
        return {
          ok: true, status: 200,
          body: sseStream([
            'data: {"id":"ds-t1","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}],"usage":null}\n\n',
            'data: {"id":"ds-t1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"name":"get_time","arguments":"{}"},"id":"call-1"}]},"finish_reason":null}],"usage":null}\n\n',
            'data: {"id":"ds-t1","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"input_tokens":20,"output_tokens":5}}\n\n',
            'data: [DONE]\n\n',
          ]),
          text: async () => "",
        };
      }
      // Second response returns text
      return {
        ok: true, status: 200,
        body: sseStream(textSSEChunks("The time is now.")),
        text: async () => "",
      };
    });

    const messages = [{ role: "user", content: "What time is it?" }];
    const emitter = { send: mock.fn() };
    const ctx = baseCtx({ callTool: async () => "12:00" });

    const result = await runDeepSeekLoop(messages, emitter, {}, undefined, () => {}, ctx);
    assert.equal(result, "The time is now.");
    assert.equal(fetchCount, 2, "should make 2 fetch calls (tool + text)");
  });
});

// =============================================================================
// Per-turn tool-step cap (APERIO_TURN_MAX_TOOL_STEPS)
//
// Same guard, same wording as llamacpp.js — the two loops share the code and
// must not drift. The repeated-call breaker only sees an IDENTICAL call issued
// over and over; a model walking a different tool each pass resets it, so the
// step cap is what actually bounds this `while (true)`.
// =============================================================================
describe("runDeepSeekLoop — per-turn tool-step cap", () => {
  afterEach(() => { reset(); delete process.env.APERIO_TURN_MAX_TOOL_STEPS; });

  // Every walked name is a REAL registered tool, so nothing upstream of the cap
  // can reject the call first.
  const walkedTools = Array.from({ length: 9 }, (_, i) => ({
    type: "function",
    function: { name: `probe_${i + 1}`, description: "", parameters: { type: "object", properties: {} } },
  }));
  const walkingSSE = n => [
    `data: {"id":"ds-${n}","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}],"usage":null}\n\n`,
    `data: {"id":"ds-${n}","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"name":"probe_${n}","arguments":"{\\"n\\":${n}}"},"id":"call-${n}"}]},"finish_reason":null}],"usage":null}\n\n`,
    `data: {"id":"ds-${n}","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"input_tokens":20,"output_tokens":5}}\n\n`,
    "data: [DONE]\n\n",
  ];

  test("alternating tool calls hit the cap, lose the tools and must answer", async () => {
    process.env.APERIO_TURN_MAX_TOOL_STEPS = "3";
    const bodies = [];
    let fetchCount = 0;
    mock.method(globalThis, "fetch", async (_url, opts) => {
      const body = JSON.parse(opts.body);
      bodies.push(body);
      fetchCount++;
      // Guard rail on the test itself: without the cap this never stops.
      assert.ok(fetchCount <= 6, "the loop did not break — the model was still offered tools");
      return {
        ok: true, status: 200,
        body: sseStream(body.tools ? walkingSSE(fetchCount) : textSSEChunks("Done.")),
        text: async () => "",
      };
    });

    const emitter = { send: mock.fn() };
    const ctx = baseCtx({ getOpenAiTools: () => walkedTools, callTool: mock.fn(async () => "probe result") });

    const result = await runDeepSeekLoop([{ role: "user", content: "Look into it." }], emitter, {}, undefined, () => {}, ctx);

    assert.equal(result, "Done.", "the turn ends with a real answer, not a timeout");
    assert.equal(fetchCount, 4, "three tool passes, then exactly one tool-free pass");
    assert.ok(bodies.slice(0, 3).every(b => Array.isArray(b.tools)), "tools stay available up to the cap");
    assert.equal(bodies[3].tools, undefined, "the forced pass carries no tool schemas at all");
    assert.equal(bodies[3].messages.at(-1).role, "user", "the hint is a trailing user message");
    assert.match(bodies[3].messages.at(-1).content, /reached the per-reply limit/);
    assert.equal(bodies[3].messages[0].content, bodies[0].messages[0].content, "the system prompt keeps its bytes");
    assert.equal(ctx.callTool.mock.calls.length, 3, "every distinct call really ran");
    const capped = emitter.send.mock.calls.map(c => c.arguments[0]).find(m => m.type === "tool_step_limit");
    assert.ok(capped, "the cap is observable to the UI");
    assert.equal(capped.steps, 3);
    assert.equal(capped.limit, 3);
  });

  test("a turn that finishes under the cap keeps its tools and emits nothing", async () => {
    process.env.APERIO_TURN_MAX_TOOL_STEPS = "8";
    const bodies = [];
    let fetchCount = 0;
    mock.method(globalThis, "fetch", async (_url, opts) => {
      bodies.push(JSON.parse(opts.body));
      fetchCount++;
      return {
        ok: true, status: 200,
        body: sseStream(fetchCount <= 2 ? walkingSSE(fetchCount) : textSSEChunks("Done.")),
        text: async () => "",
      };
    });

    const emitter = { send: mock.fn() };
    const ctx = baseCtx({ getOpenAiTools: () => walkedTools, callTool: mock.fn(async () => "probe result") });

    const result = await runDeepSeekLoop([{ role: "user", content: "Look into it." }], emitter, {}, undefined, () => {}, ctx);

    assert.equal(result, "Done.");
    assert.ok(bodies.every(b => Array.isArray(b.tools)), "the cap must not fire on legitimate work");
    assert.equal(emitter.send.mock.calls.map(c => c.arguments[0]).filter(m => m.type === "tool_step_limit").length, 0);
  });
});

describe("runDeepSeekLoop — reports the real input count", () => {
  afterEach(() => { reset(); });

  test("calls observeInputTokens once with usage.prompt_tokens", async () => {
    mockFetchSSE([
      'data: {"id":"ds-1","choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":null}],"usage":null}\n\n',
      'data: {"id":"ds-1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":42,"completion_tokens":2}}\n\n',
      'data: [DONE]\n\n',
    ]);
    const observeInputTokens = mock.fn();
    await runDeepSeekLoop([{ role: "user", content: "Hi" }], { send: mock.fn() }, {}, undefined, () => {}, baseCtx({ observeInputTokens }));
    assert.deepEqual(observeInputTokens.mock.calls.map(c => c.arguments[0]), [42]);
  });

  test("a request sent without tools is not used as a sample", async () => {
    mockFetchSSE(textSSEChunks("Hello"));
    const observeInputTokens = mock.fn();
    await runDeepSeekLoop([{ role: "user", content: "Hi" }], { send: mock.fn() }, { noTools: true }, undefined, () => {}, baseCtx({ observeInputTokens }));
    assert.equal(observeInputTokens.mock.callCount(), 0);
  });
});

// =============================================================================
// #644 group C: pinned request body and failure events
// =============================================================================

const PNG = { media_type: "image/png", data: "QUJD" };
function richConversation() {
  return [
    { role: "user", content: [{ type: "text", text: "look at this" }, { type: "image", source: { ...PNG } }] },
    { role: "assistant", content: [{ type: "text", text: "checking" }, { type: "tool_use", id: "t1", name: "recall", input: { query: "x" } }], reasoning_content: "thought one" },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "found it" }, { type: "image", source: { ...PNG } }] }] },
    { role: "assistant", content: [{ type: "tool_use", id: "t2", name: "recall", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t2", content: "plain result" }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t3", content: [{ type: "image", source: { ...PNG } }] }] },
    { role: "assistant", content: "ok", reasoning_content: "thought two" },
    { role: "user", content: "next question" },
  ];
}

function captureDeepSeekBody() {
  const bodies = [];
  mock.method(globalThis, "fetch", async (url, options) => {
    bodies.push(JSON.parse(options.body));
    return { ok: true, status: 200, body: sseStream(textSSEChunks("done")), text: async () => "" };
  });
  return bodies;
}

describe("runDeepSeekLoop — pinned request body (#644)", () => {
  afterEach(() => { reset(); mock.restoreAll(); });

  for (const vision of [true, false]) {
    test(`messages sent to DeepSeek with vision=${vision}`, async (t) => {
      const bodies = captureDeepSeekBody();
      const ctx = baseCtx();
      ctx.provider.vision = vision;
      const messages = richConversation();
      if (!vision) messages[0] = { role: "user", content: "look at this" };
      await runDeepSeekLoop(messages, { send: mock.fn() }, {}, undefined, () => {}, ctx);
      t.assert.snapshot(bodies[0].messages);
    });
  }
});

describe("runDeepSeekLoop — failure events (#644)", () => {
  afterEach(() => { reset(); mock.restoreAll(); });

  test("a failed request emits start, a warning token and the end, and returns the message", async () => {
    mock.method(globalThis, "fetch", async () => { throw new Error("boom"); });
    const emitter = { send: mock.fn() };
    const result = await runDeepSeekLoop([{ role: "user", content: "Hi" }], emitter, {}, undefined, () => {}, baseCtx());
    assert.equal(result, "boom");
    assert.deepEqual(emitter.send.mock.calls.map((c) => c.arguments[0]).map(({ type, text }) => ({ type, text })), [
      { type: "stream_start", text: undefined },
      { type: "token", text: "⚠️ boom" },
      { type: "stream_end", text: "boom" },
    ]);
  });

  test("an API error emits the DeepSeek error token", async () => {
    mockFetchError(500, "server down");
    const emitter = { send: mock.fn() };
    const result = await runDeepSeekLoop([{ role: "user", content: "Hi" }], emitter, {}, undefined, () => {}, baseCtx());
    assert.equal(result, "server down");
    const events = emitter.send.mock.calls.map((c) => c.arguments[0]);
    assert.deepEqual(events.map((e) => e.type), ["stream_start", "token", "stream_end"]);
    assert.equal(events[1].text, "⚠️ DeepSeek error: server down");
  });

  test("three identical tool calls in a row trip the repeat breaker", async () => {
    const toolCall = 'data: {"id":"ds","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"recall","arguments":"{\\"query\\":\\"same\\"}"}}]},"finish_reason":null}],"usage":null}\n\n';
    const finish = 'data: {"id":"ds","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"input_tokens":5,"output_tokens":5}}\n\n';
    let calls = 0;
    mock.method(globalThis, "fetch", async () => {
      calls++;
      const chunks = calls <= 3 ? [toolCall, finish, "data: [DONE]\n\n"] : textSSEChunks("final answer");
      return { ok: true, status: 200, body: sseStream(chunks), text: async () => "" };
    });
    const ctx = baseCtx({ getOpenAiTools: () => [{ type: "function", function: { name: "recall", description: "r", parameters: { type: "object", properties: {} } } }] });
    ctx.callTool = mock.fn(async () => "same result");
    const emitter = { send: mock.fn() };
    await runDeepSeekLoop([{ role: "user", content: "Hi" }], emitter, {}, undefined, () => {}, ctx);
    const broke = emitter.send.mock.calls.map((c) => c.arguments[0]).filter((m) => m.type === "tool_repeat_break");
    assert.equal(broke.length, 1);
    assert.equal(broke[0].model, ctx.provider.model);
  });
});
