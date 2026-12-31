// tests/lib/agent/providers/anthropic.test.js
//
// Tests for runAnthropicLoop. Mocks provider.client.messages.stream
// to return a mock async generator of SDK events, and mocks logger.

import "#require-box";
import { describe, test, mock, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";

// ─── Logger mock ──────────────────────────────────────────────────────────

import logger from "../../../lib/helpers/logger.js";
import { EMPTY_RESPONSE_FALLBACK } from "../../../lib/tools/executor.js";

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

let runAnthropicLoop;

before(async () => {
  const mod = await import("../../../lib/agent/providers/anthropic.js");
  runAnthropicLoop = mod.runAnthropicLoop;
});

// ─── Helpers ──────────────────────────────────────────────────────────────

function testProvider(streamImpl) {
  return {
    name: "anthropic",
    model: "claude-sonnet-4-20250514",
    contextWindow: 64000,
    client: { messages: { stream: streamImpl } },
  };
}

function baseCtx(overrides = {}) {
  return {
    provider: testProvider(async function*() {}),
    callTool: mock.fn(async () => "Tool result"),
    getSystemPrompt: () => "You are a helpful assistant.",
    getAnthropicTools: () => [],
    ...overrides,
  };
}

// ─── Stream factories ─────────────────────────────────────────────────────

async function* textStream() {
  yield { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 0 } } };
  yield { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } };
  yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } };
  yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: " world" } };
  yield { type: "content_block_stop", index: 0 };
  yield { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 6 } };
}

async function* toolStream() {
    yield { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 0 } } };
    yield { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } };
    yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Let me check" } };
    yield { type: "content_block_stop", index: 0 };
    yield { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu-1", name: "get_time", input: {} } };
    yield { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{}" } };
    yield { type: "content_block_stop", index: 1 };
    yield { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 15 } };
}

function reset() {
  infoCalls = [];
  warnCalls = [];
  errorCalls = [];
}

// =============================================================================
// Text response
// =============================================================================
describe("runAnthropicLoop — text response", () => {
  afterEach(() => { reset(); });

  test("returns model response text", async () => {
    const ctx = baseCtx({ provider: testProvider(textStream) });
    const messages = [{ role: "user", content: "Hello" }];
    const emitter = { send: mock.fn() };

    const result = await runAnthropicLoop(messages, emitter, {}, undefined, undefined, ctx);
    assert.equal(result, "Hello world");
  });

  test("emits stream_start and stream_end", async () => {
    const ctx = baseCtx({ provider: testProvider(textStream) });
    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };

    await runAnthropicLoop(messages, emitter, {}, undefined, undefined, ctx);
    const types = emitter.send.mock.calls.map(c => c.arguments[0].type);
    assert.ok(types.includes("stream_start"));
    assert.ok(types.includes("stream_end"));
  });

  test("appends assistant message to messages array", async () => {
    const ctx = baseCtx({ provider: testProvider(textStream) });
    const messages = [{ role: "user", content: "Hello" }];
    const emitter = { send: mock.fn() };

    await runAnthropicLoop(messages, emitter, {}, undefined, undefined, ctx);
    const lastMsg = messages[messages.length - 1];
    assert.equal(lastMsg.role, "assistant");
    assert.equal(lastMsg.content[0].type, "text");
    assert.ok(lastMsg.content[0].text.includes("Hello world"));
  });

  test("uses prepared canonical context and serializes tools in the adapter", async () => {
    let wireRequest;
    const provider = testProvider(request => {
      wireRequest = request;
      return textStream();
    });
    const prepareModelContext = mock.fn(async () => ({
      messages: [{ role: "user", content: "prepared message" }],
      systemPrompt: "prepared system",
      tools: [{
        name: "recall",
        description: "Search memory",
        inputSchema: {
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"],
        },
      }],
    }));
    const ctx = baseCtx({
      provider,
      prepareModelContext,
      getSystemPrompt: () => { throw new Error("legacy prompt path used"); },
      getAnthropicTools: () => { throw new Error("legacy tool path used"); },
    });

    await runAnthropicLoop([{ role: "user", content: "raw message" }], { send: mock.fn() }, {}, undefined, undefined, ctx);

    assert.equal(prepareModelContext.mock.callCount(), 1);
    // System and the final message each carry a prompt-cache breakpoint (#290).
    assert.deepEqual(wireRequest.system, [
      { type: "text", text: "prepared system", cache_control: { type: "ephemeral" } },
    ]);
    // A bare-string content is never reshaped to hold a marker (#290), so the
    // prepared message goes out exactly as prepareModelContext produced it.
    assert.deepEqual(wireRequest.messages, [{ role: "user", content: "prepared message" }]);
    assert.deepEqual(wireRequest.tools, [{
      name: "recall",
      description: "Search memory",
      input_schema: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
    }]);
  });
});

// =============================================================================
// Tool call cycle
// =============================================================================
describe("runAnthropicLoop — tool call cycle", () => {
  afterEach(() => { reset(); });

  test("executes tool calls and loops back for text response", async () => {
    let callCount = 0;
    const switchingStream = () => {
      callCount++;
      return callCount === 1 ? toolStream() : textStream();
    };

    const ctx = baseCtx({
      provider: testProvider(switchingStream),
      callTool: async () => "12:00",
    });

    const messages = [{ role: "user", content: "What time is it?" }];
    const emitter = { send: mock.fn() };

    const result = await runAnthropicLoop(messages, emitter, {}, undefined, undefined, ctx);
    assert.equal(result, "Hello world");

    assert.ok(messages.some(m =>
      m.role === "assistant" && Array.isArray(m.content) && m.content.some(b => b.type === "tool_use")
    ), "should have tool_use in assistant message");

    assert.ok(messages.some(m =>
      m.role === "user" && Array.isArray(m.content) && m.content.some(b => b.type === "tool_result")
    ), "should have tool_result in user message");
  });

  // findPriorToolResult dedup (executor.js) is wired into every provider's
  // native tool-dispatch loop, not just llamacpp/deepseek's ToolExecutor —
  // an identical repeated call within the turn must be served from the
  // in-turn cache, not re-executed for real.
  test("dedups an identical repeated tool call within the turn instead of re-executing it", async () => {
    let callCount = 0;
    const script = () => {
      callCount++;
      return callCount <= 2 ? toolStream() : textStream();
    };
    const callTool = mock.fn(async () => "12:00");

    const ctx = baseCtx({ provider: testProvider(script), callTool });
    const messages = [{ role: "user", content: "What time is it?" }];
    const emitter = { send: mock.fn() };

    await runAnthropicLoop(messages, emitter, {}, undefined, undefined, ctx);

    assert.equal(callTool.mock.callCount(), 1, "the second identical call must be served from cache, not re-executed");

    const toolResultMsgs = messages.filter(m =>
      m.role === "user" && Array.isArray(m.content) && m.content.some(b => b.type === "tool_result")
    );
    assert.equal(toolResultMsgs.length, 2);
    const secondResult = toolResultMsgs[1].content.find(b => b.type === "tool_result").content;
    assert.ok(secondResult.includes("already called"), "second result should carry the reuse note");
    assert.ok(secondResult.includes("12:00"), "reuse note should carry the original result");
  });
});

// =============================================================================
// Error handling — WS5 test group E, E1 (deepseek error contract: no throw,
// stream the ⚠️ bubble, return the error text)
// =============================================================================
describe("runAnthropicLoop — error handling (group E)", () => {
  afterEach(() => { reset(); });

  test("E1 edge: stream creation failure (before stream_start) still produces the bubble pair, no throw", async () => {
    const ctx = baseCtx({
      provider: testProvider(() => { throw new Error("API connection failed"); }),
    });
    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };

    const result = await runAnthropicLoop(messages, emitter, {}, undefined, undefined, ctx);
    assert.equal(result, "API connection failed");

    const events = emitter.send.mock.calls.map(c => c.arguments[0]);
    const tokenEvent = events.find(e => e.type === "token");
    assert.ok(tokenEvent, "must emit a token event even when the stream never opened");
    assert.ok(tokenEvent.text.startsWith("⚠️"));
    const endEvent = events.find(e => e.type === "stream_end");
    assert.ok(endEvent);
    assert.equal(endEvent.text, "API connection failed");
  });

  test("E1: stream iteration error does not propagate; emits ⚠️ token then stream_end with the error text", async () => {
    const throwingStream = async function*() {
      yield { type: "message_start", message: { usage: { input_tokens: 5, output_tokens: 0 } } };
      throw new Error("Stream interrupted");
    };

    const ctx = baseCtx({ provider: testProvider(throwingStream) });
    const messages = [{ role: "user", content: "Hello" }];
    const emitter = { send: mock.fn() };

    const result = await runAnthropicLoop(messages, emitter, {}, undefined, undefined, ctx);
    assert.equal(result, "Stream interrupted");

    const events = emitter.send.mock.calls.map(c => c.arguments[0]);
    const tokenIdx = events.findIndex(e => e.type === "token");
    const endIdx = events.findIndex(e => e.type === "stream_end");
    assert.ok(tokenIdx !== -1 && tokenIdx < endIdx, "⚠️ token must precede stream_end");
    assert.ok(events[tokenIdx].text.startsWith("⚠️"));
    assert.equal(events[endIdx].text, "Stream interrupted");
  });
});

// =============================================================================
// Abort (Stop button) — WS2 test group B, B1
// =============================================================================
describe("runAnthropicLoop — abort", () => {
  afterEach(() => { reset(); });

  test("registers its AbortController via setAbort before the stream opens", async () => {
    let setAbortCallsAtStreamOpen = null;
    const setAbort = mock.fn();
    const provider = testProvider(() => {
      setAbortCallsAtStreamOpen = setAbort.mock.calls.length;
      return textStream();
    });
    const ctx = baseCtx({ provider });
    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };

    await runAnthropicLoop(messages, emitter, {}, () => null, setAbort, ctx);

    assert.equal(setAbort.mock.calls.length, 1);
    assert.ok(setAbort.mock.calls[0].arguments[0] instanceof AbortController);
    assert.equal(setAbortCallsAtStreamOpen, 1, "setAbort must be called before the stream opens");
  });

  test("aborting the captured controller mid-stream returns '' and settles on a bare stream_end", async () => {
    const neverEndingStream = (params, options) => (async function*() {
      yield { type: "message_start", message: { usage: { input_tokens: 5, output_tokens: 0 } } };
      await new Promise((_, reject) => {
        options.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "APIUserAbortError" })));
      });
    })();

    const setAbort = mock.fn();
    const ctx = baseCtx({ provider: testProvider(neverEndingStream) });
    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };

    const resultPromise = runAnthropicLoop(messages, emitter, {}, () => null, setAbort, ctx);
    await new Promise(r => setTimeout(r, 10));
    assert.equal(setAbort.mock.calls.length, 1, "controller must already be registered by the time the stream is open");
    setAbort.mock.calls[0].arguments[0].abort();

    const result = await resultPromise;
    assert.equal(result, "");

    const events = emitter.send.mock.calls.map(c => c.arguments[0]);
    const last = events[events.length - 1];
    assert.equal(last.type, "stream_end");
    assert.equal(last.text, "");
    assert.equal(events.filter(e => e.type === "stream_end").length, 1, "no events after stream_end");
  });

  test("abort observed between a tool call and the next request iteration terminates the loop", async () => {
    let requestCount = 0;
    const ctx = baseCtx({
      provider: testProvider(() => { requestCount++; return toolStream(); }),
      callTool: async () => "12:00",
    });
    const messages = [{ role: "user", content: "What time is it?" }];
    const emitter = { send: mock.fn() };

    let calls = 0;
    const getAbort = () => ({ signal: { aborted: calls++ > 0 } });

    const result = await runAnthropicLoop(messages, emitter, {}, getAbort, () => {}, ctx);

    assert.equal(result, "");
    assert.equal(requestCount, 1, "should not open a second stream once the abort is observed");
    const last = emitter.send.mock.calls[emitter.send.mock.calls.length - 1].arguments[0];
    assert.equal(last.type, "stream_end");
    assert.equal(last.text, "");
  });

  // Regression: wsHandler's `case "stop"` (lib/emitters/handlers/wsHandler.js)
  // aborts its controller AND nulls its own closure reference in the same
  // synchronous tick — so getAbort() can no longer see the abort once control
  // returns to the loop. A Stop pressed while callTool()/prepareModelContext()
  // is in flight (no fetch/stream listening on the signal at that moment) must
  // still be honored via a locally-latched flag, not just a live getAbort() read.
  test("Stop pressed during tool execution is not lost even after wsHandler nulls its abortController reference", async () => {
    let requestCount = 0;
    let currentController = null;
    const getAbort = () => currentController;
    const setAbort = (c) => { currentController = c; };

    const ctx = baseCtx({
      provider: testProvider(() => { requestCount++; return toolStream(); }),
      callTool: async () => {
        // Simulate wsHandler's stop handler firing mid-tool-call.
        currentController.abort();
        currentController = null;
        return "12:00";
      },
    });
    const messages = [{ role: "user", content: "What time is it?" }];
    const emitter = { send: mock.fn() };

    const result = await runAnthropicLoop(messages, emitter, {}, getAbort, setAbort, ctx);

    assert.equal(result, "");
    assert.equal(requestCount, 1, "must not start a follow-up generation after Stop was observed mid-tool-call");
    const last = emitter.send.mock.calls[emitter.send.mock.calls.length - 1].arguments[0];
    assert.equal(last.type, "stream_end");
    assert.equal(last.text, "");
  });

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
    const ctx = baseCtx({
      provider: testProvider(() => { requestCount++; return textStream(); }),
      prepareModelContext,
    });
    const messages = [{ role: "user", content: "Hello" }];
    const emitter = { send: mock.fn() };

    const result = await runAnthropicLoop(messages, emitter, {}, getAbort, setAbort, ctx);

    assert.equal(result, "");
    assert.equal(requestCount, 0, "must never open the stream once Stop was observed during context prep");
    const last = emitter.send.mock.calls[emitter.send.mock.calls.length - 1].arguments[0];
    assert.equal(last.type, "stream_end");
    assert.equal(last.text, "");
  });
});

// =============================================================================
// Context trimming
// =============================================================================
describe("runAnthropicLoop — context trimming", () => {
  afterEach(() => { reset(); });

  test("handles large message history gracefully", async () => {
    const ctx = baseCtx({
      provider: {
        name: "anthropic", model: "claude-sonnet",
        contextWindow: 200,
        client: { messages: { stream: textStream } },
      },
    });

    const messages = [{ role: "user", content: "Start" }];
    for (let i = 0; i < 8; i++) {
      messages.push({ role: "assistant", content: `Response ${i}` });
      messages.push({ role: "user", content: `Message ${i}` });
    }

    const emitter = { send: mock.fn() };
    const result = await runAnthropicLoop(messages, emitter, {}, undefined, undefined, ctx);
    assert.equal(result, "Hello world");
  });
});

// =============================================================================
// Empty-response fallback — WS5 test group E, E2
// =============================================================================
describe("runAnthropicLoop — empty-response fallback (group E, E2)", () => {
  afterEach(() => { reset(); });

  test("E2: empty completion with no tool calls emits the shared fallback instead of a silent stream_end", async () => {
    async function* emptyStream() {
      yield { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 0 } } };
      yield { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } };
      yield { type: "content_block_stop", index: 0 };
      yield { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 0 } };
    }
    const ctx = baseCtx({ provider: testProvider(emptyStream) });
    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };

    const result = await runAnthropicLoop(messages, emitter, {}, undefined, undefined, ctx);
    assert.equal(result, EMPTY_RESPONSE_FALLBACK);

    const events = emitter.send.mock.calls.map(c => c.arguments[0]);
    const end = events.find(e => e.type === "stream_end");
    assert.equal(end.text, EMPTY_RESPONSE_FALLBACK);
    assert.ok(events.some(e => e.type === "token" && e.text === EMPTY_RESPONSE_FALLBACK));
  });

  test("E2 edge: whitespace-only completion counts as empty", async () => {
    async function* whitespaceStream() {
      yield { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 0 } } };
      yield { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } };
      yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "   " } };
      yield { type: "content_block_stop", index: 0 };
      yield { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } };
    }
    const ctx = baseCtx({ provider: testProvider(whitespaceStream) });
    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };

    const result = await runAnthropicLoop(messages, emitter, {}, undefined, undefined, ctx);
    assert.equal(result, EMPTY_RESPONSE_FALLBACK);
  });
});

// =============================================================================
// Reasoning parity (WS4 / group D)
// =============================================================================
describe("runAnthropicLoop — reasoning parity (group D)", () => {
  afterEach(() => { reset(); delete process.env.ANTHROPIC_THINKING_BUDGET; });

  // Shape verified live (2026-07-21) against a real thinking-capable turn via
  // the claude-agent-sdk, which shares this exact BetaRawMessageStreamEvent
  // wire format with @anthropic-ai/sdk's messages.stream().
  async function* thinkingStream() {
    yield { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 0 } } };
    yield { type: "content_block_start", index: 0, content_block: { type: "thinking" } };
    yield { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Let me work through this." } };
    yield { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-abc" } };
    yield { type: "content_block_stop", index: 0 };
    yield { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } };
    yield { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "42" } };
    yield { type: "content_block_stop", index: 1 };
    yield { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 50, output_tokens_details: { thinking_tokens: 34 } } };
  }

  test("D1: emits reasoning_start -> reasoning_token -> reasoning_done before the first answer token, with a real signature", async () => {
    process.env.ANTHROPIC_THINKING_BUDGET = "2048";
    const ctx = baseCtx({ provider: testProvider(thinkingStream) });
    const messages = [{ role: "user", content: "What is 6 times 7?" }];
    const emitter = { send: mock.fn() };

    const result = await runAnthropicLoop(messages, emitter, {}, undefined, undefined, ctx);
    assert.equal(result, "42");

    const events = emitter.send.mock.calls.map(c => c.arguments[0]);
    const types = events.map(e => e.type);
    const startIdx = types.indexOf("reasoning_start");
    const tokenIdx = types.indexOf("reasoning_token");
    const doneIdx = types.indexOf("reasoning_done");
    const answerTokenIdx = events.findIndex(e => e.type === "token" && e.text === "42");

    assert.ok(startIdx !== -1 && tokenIdx !== -1 && doneIdx !== -1, "all three reasoning events must fire");
    assert.ok(startIdx < tokenIdx && tokenIdx < doneIdx && doneIdx < answerTokenIdx);
    assert.equal(events[tokenIdx].text, "Let me work through this.");
    assert.ok(!events.some(e => e.type === "token" && e.text.includes("work through")), "no token event may carry reasoning text");

    // The thinking block (with its signature) must ride back in history for a
    // later tool-use turn to validate against.
    const assistantMsg = messages.find(m => m.role === "assistant");
    const thinkingBlock = assistantMsg.content.find(b => b.type === "thinking");
    assert.equal(thinkingBlock.thinking, "Let me work through this.");
    assert.equal(thinkingBlock.signature, "sig-abc");
  });

  test("D1 edge: thinking disabled (budget unset) never requests or emits reasoning events", async () => {
    let wireRequest;
    const provider = testProvider(request => { wireRequest = request; return textStream(); });
    const ctx = baseCtx({ provider });
    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };

    await runAnthropicLoop(messages, emitter, {}, undefined, undefined, ctx);

    assert.equal("thinking" in wireRequest, false);
    const types = emitter.send.mock.calls.map(c => c.arguments[0].type);
    assert.equal(types.includes("reasoning_start"), false);
    assert.equal(types.includes("reasoning_token"), false);
    assert.equal(types.includes("reasoning_done"), false);
  });

  test("D1 edge: an empty thinking_delta still opens/closes the bubble without an empty reasoning_token", async () => {
    process.env.ANTHROPIC_THINKING_BUDGET = "2048";
    async function* redactedThinkingStream() {
      yield { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 0 } } };
      yield { type: "content_block_start", index: 0, content_block: { type: "thinking" } };
      yield { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "" } };
      yield { type: "content_block_stop", index: 0 };
      yield { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } };
      yield { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "42" } };
      yield { type: "content_block_stop", index: 1 };
      yield { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 50, output_tokens_details: { thinking_tokens: 12 } } };
    }
    const ctx = baseCtx({ provider: testProvider(redactedThinkingStream) });
    const emitter = { send: mock.fn() };

    await runAnthropicLoop([{ role: "user", content: "Hi" }], emitter, {}, undefined, undefined, ctx);

    const types = emitter.send.mock.calls.map(c => c.arguments[0].type);
    assert.equal(types.filter(t => t === "reasoning_start").length, 1);
    assert.equal(types.filter(t => t === "reasoning_done").length, 1);
    assert.equal(types.includes("reasoning_token"), false);
  });

  // P1 review fix: a genuine `redacted_thinking` content block (opaque `data`,
  // no deltas — a distinct block type from an empty-text `thinking` block above)
  // must be preserved verbatim when it's replayed as history on the very next
  // request, or Anthropic rejects the tool-use turn that followed it.
  test("P1: a redacted_thinking block preceding tool_use is preserved verbatim in the replayed history", async () => {
    process.env.ANTHROPIC_THINKING_BUDGET = "2048";
    async function* redactedThenToolStream() {
      yield { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 0 } } };
      yield { type: "content_block_start", index: 0, content_block: { type: "redacted_thinking", data: "encrypted-blob-abc" } };
      yield { type: "content_block_stop", index: 0 };
      yield { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu-1", name: "get_time", input: {} } };
      yield { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{}" } };
      yield { type: "content_block_stop", index: 1 };
      yield { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 15, output_tokens_details: { thinking_tokens: 5 } } };
    }

    const wireRequests = [];
    let callCount = 0;
    const provider = testProvider(request => {
      wireRequests.push(request);
      callCount++;
      return callCount === 1 ? redactedThenToolStream() : textStream();
    });
    const ctx = baseCtx({ provider, callTool: async () => "12:00" });
    const messages = [{ role: "user", content: "What time is it?" }];
    const emitter = { send: mock.fn() };

    const result = await runAnthropicLoop(messages, emitter, {}, undefined, undefined, ctx);
    assert.equal(result, "Hello world");

    // Preserved in the mutated `messages` history...
    const assistantMsg = messages.find(m => m.role === "assistant" && Array.isArray(m.content) && m.content.some(b => b.type === "tool_use"));
    const redactedBlock = assistantMsg.content.find(b => b.type === "redacted_thinking");
    assert.ok(redactedBlock, "redacted_thinking block must survive into the assistant history entry");
    assert.equal(redactedBlock.data, "encrypted-blob-abc");

    // ...and actually replayed on the wire for the very next (tool-continuation) request.
    assert.equal(wireRequests.length, 2);
    const secondRequestAssistantMsg = wireRequests[1].messages.find(m => m.role === "assistant" && Array.isArray(m.content));
    const replayedBlock = secondRequestAssistantMsg?.content.find(b => b.type === "redacted_thinking");
    assert.ok(replayedBlock, "the second request must replay the redacted_thinking block verbatim");
    assert.equal(replayedBlock.data, "encrypted-blob-abc");

    // No visible reasoning text for a fully redacted block, but the bubble
    // still opens/closes (consistent with the empty-thinking_delta case).
    const types = emitter.send.mock.calls.map(c => c.arguments[0].type);
    assert.ok(types.includes("reasoning_start"));
    assert.ok(types.includes("reasoning_done"));
    assert.equal(types.includes("reasoning_token"), false);
  });

  test("D2: thinking_tokens comes from the real API breakdown, not the encode-diff estimate", async () => {
    process.env.ANTHROPIC_THINKING_BUDGET = "2048";
    const ctx = baseCtx({ provider: testProvider(thinkingStream) });
    const emitter = { send: mock.fn() };

    await runAnthropicLoop([{ role: "user", content: "What is 6 times 7?" }], emitter, {}, undefined, undefined, ctx);

    const end = emitter.send.mock.calls.map(c => c.arguments[0]).find(e => e.type === "stream_end");
    assert.equal(end.usage.thinking_tokens, 34);
  });

  test("D2 edge: falls back to the encode-diff estimate when the API reports no breakdown, never NaN/negative", async () => {
    const ctx = baseCtx({ provider: testProvider(textStream) });
    const emitter = { send: mock.fn() };

    await runAnthropicLoop([{ role: "user", content: "Hi" }], emitter, {}, undefined, undefined, ctx);

    const end = emitter.send.mock.calls.map(c => c.arguments[0]).find(e => e.type === "stream_end");
    assert.ok(Number.isFinite(end.usage.thinking_tokens));
    assert.ok(end.usage.thinking_tokens >= 0);
  });

  test("requests extended thinking with budget_tokens and grows max_tokens past it; sets state.thinks", async () => {
    process.env.ANTHROPIC_THINKING_BUDGET = "2048";
    let wireRequest;
    const provider = testProvider(request => { wireRequest = request; return thinkingStream(); });
    const state = { thinks: false };
    const ctx = baseCtx({ provider, state });
    const emitter = { send: mock.fn() };

    await runAnthropicLoop([{ role: "user", content: "Hi" }], emitter, {}, undefined, undefined, ctx);

    assert.deepEqual(wireRequest.thinking, { type: "enabled", budget_tokens: 2048 });
    assert.ok(wireRequest.max_tokens > 2048, "max_tokens must exceed budget_tokens (SDK requirement)");
    assert.equal(state.thinks, true);
  });
});

// =============================================================================
// Prompt caching (#290) — cache_control breakpoints + cache usage reporting
// =============================================================================
describe("runAnthropicLoop — prompt caching (#290)", () => {
  afterEach(() => { reset(); });

  test("marks the system prompt with an ephemeral breakpoint (caches tools + system)", async () => {
    let wireRequest;
    const provider = testProvider(request => { wireRequest = request; return textStream(); });
    const ctx = baseCtx({ provider });

    await runAnthropicLoop([{ role: "user", content: "Hello" }], { send: mock.fn() }, {}, undefined, undefined, ctx);

    assert.deepEqual(wireRequest.system, [
      { type: "text", text: "You are a helpful assistant.", cache_control: { type: "ephemeral" } },
    ]);
    // Never more than the 4 breakpoints a request may carry.
    const marks = JSON.stringify(wireRequest).match(/"cache_control"/g) ?? [];
    assert.ok(marks.length <= 4, `expected ≤4 breakpoints, got ${marks.length}`);
  });

  test("never reshapes a bare-string message to carry a marker", async () => {
    let wireRequest;
    const provider = testProvider(request => { wireRequest = request; return textStream(); });
    const ctx = baseCtx({ provider });

    await runAnthropicLoop([{ role: "user", content: "Hello" }], { send: mock.fn() }, {}, undefined, undefined, ctx);

    // Same shape on every request is what makes the cached prefix match; a
    // string promoted to a text block here and left a string next time would
    // not be a byte-identical prefix.
    assert.deepEqual(wireRequest.messages, [{ role: "user", content: "Hello" }]);
  });

  test("falls back one message so a plain chat still caches its history", async () => {
    let wireRequest;
    const provider = testProvider(request => { wireRequest = request; return textStream(); });
    const ctx = baseCtx({ provider });
    const messages = [
      { role: "user", content: "First" },
      { role: "assistant", content: [{ type: "text", text: "Earlier answer" }] },
      { role: "user", content: "Follow-up" },
    ];

    await runAnthropicLoop(messages, { send: mock.fn() }, {}, undefined, undefined, ctx);

    const assistant = wireRequest.messages.find(m => m.role === "assistant");
    assert.deepEqual(assistant.content.at(-1).cache_control, { type: "ephemeral" });
    assert.equal(wireRequest.messages.at(-1).content, "Follow-up", "the trailing line stays outside the cached span");
  });

  test("does not leak cache_control into the persistent messages history", async () => {
    const ctx = baseCtx({ provider: testProvider(textStream) });
    const original = { role: "assistant", content: [{ type: "text", text: "Earlier answer" }] };
    const messages = [{ role: "user", content: "Hi" }, original];

    await runAnthropicLoop(messages, { send: mock.fn() }, {}, undefined, undefined, ctx);

    assert.equal(messages[1], original, "the history entry must not be replaced");
    assert.equal(JSON.stringify(messages.slice(0, 2)).includes("cache_control"), false);
  });

  test("moves the message breakpoint onto the tool_result turn on the next loop iteration", async () => {
    const wireRequests = [];
    let callCount = 0;
    const provider = testProvider(request => {
      wireRequests.push(request);
      callCount++;
      return callCount === 1 ? toolStream() : textStream();
    });
    const ctx = baseCtx({ provider, callTool: async () => "12:00" });

    await runAnthropicLoop([{ role: "user", content: "What time is it?" }], { send: mock.fn() }, {}, undefined, undefined, ctx);

    assert.equal(wireRequests.length, 2);
    const last = wireRequests[1].messages.at(-1);
    assert.equal(last.role, "user");
    assert.equal(last.content.at(-1).type, "tool_result");
    assert.deepEqual(last.content.at(-1).cache_control, { type: "ephemeral" });
    // Only the final block is marked — earlier tool_result blocks stay clean.
    const marked = wireRequests[1].messages
      .flatMap(m => (Array.isArray(m.content) ? m.content : []))
      .filter(b => b.cache_control);
    assert.equal(marked.length, 1);
  });

  test("skips the message breakpoint when no lookback block can carry cache_control", async () => {
    let wireRequest;
    const provider = testProvider(request => { wireRequest = request; return textStream(); });
    const ctx = baseCtx({ provider });
    const messages = [
      { role: "user", content: "Hi" },
      { role: "assistant", content: [{ type: "thinking", thinking: "hmm", signature: "sig" }] },
      { role: "user", content: "And again" },
    ];

    await runAnthropicLoop(messages, { send: mock.fn() }, {}, undefined, undefined, ctx);

    const marked = wireRequest.messages
      .flatMap(m => (Array.isArray(m.content) ? m.content : []))
      .filter(b => b.cache_control);
    assert.equal(marked.length, 0, "a thinking block must never be given a cache_control marker");
    assert.ok(Array.isArray(wireRequest.system), "the system breakpoint still applies");
  });

  test("surfaces cache_read/cache_creation tokens and keeps input_tokens the full prompt", async () => {
    async function* cachedStream() {
      yield { type: "message_start", message: { usage: {
        input_tokens: 12, cache_read_input_tokens: 4000, cache_creation_input_tokens: 800, output_tokens: 0,
      } } };
      yield { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } };
      yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } };
      yield { type: "content_block_stop", index: 0 };
      yield { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: {
        input_tokens: 12, cache_read_input_tokens: 4000, cache_creation_input_tokens: 800, output_tokens: 6,
      } };
    }
    const ctx = baseCtx({ provider: testProvider(cachedStream) });
    const emitter = { send: mock.fn() };

    await runAnthropicLoop([{ role: "user", content: "Hello" }], emitter, {}, undefined, undefined, ctx);

    const end = emitter.send.mock.calls.map(c => c.arguments[0]).find(e => e.type === "stream_end");
    assert.equal(end.usage.cache_read_input_tokens, 4000);
    assert.equal(end.usage.cache_creation_input_tokens, 800);
    // Cumulative totals are assigned, not accumulated, across the two events.
    assert.equal(end.usage.input_tokens, 4812);
    assert.equal(end.usage.output_tokens, 6);
    assert.ok(infoCalls.some(a => String(a[0]).includes("[anthropic] cache: read=4000 created=800")));
  });

  test("reports zeroed cache fields and an unchanged input_tokens when nothing was cached", async () => {
    const ctx = baseCtx({ provider: testProvider(textStream) });
    const emitter = { send: mock.fn() };

    await runAnthropicLoop([{ role: "user", content: "Hello" }], emitter, {}, undefined, undefined, ctx);

    const end = emitter.send.mock.calls.map(c => c.arguments[0]).find(e => e.type === "stream_end");
    assert.equal(end.usage.input_tokens, 10);
    assert.equal(end.usage.cache_read_input_tokens, 0);
    assert.equal(end.usage.cache_creation_input_tokens, 0);
    assert.equal(infoCalls.some(a => String(a[0]).includes("[anthropic] cache:")), false);
  });
});

// =============================================================================
// Per-turn tool-step cap (APERIO_TURN_MAX_TOOL_STEPS)
//
// The repeated-call guards only see a call issued IDENTICALLY over and over. A
// model that walks a different tool each pass resets every one of those
// counters, and this loop is `while (true)`, so before the step cap the only
// bound was the turn's wall clock. The cap withdraws the tools for one pass;
// with no `tools` in the request the API cannot answer with tool_use, so the
// turn is guaranteed to end on that pass.
// =============================================================================
describe("runAnthropicLoop — per-turn tool-step cap", () => {
  afterEach(() => { reset(); delete process.env.APERIO_TURN_MAX_TOOL_STEPS; });

  // A different tool name and argument every pass — real progress as far as
  // every repeat detector is concerned, forever.
  const walkingToolStream = n => (async function*() {
    yield { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 0 } } };
    yield { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `tu-${n}`, name: `probe_${n}`, input: {} } };
    yield { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: `{"n":${n}}` } };
    yield { type: "content_block_stop", index: 0 };
    yield { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 15 } };
  })();

  const answerStream = (async function*() {
    yield { type: "message_start", message: { usage: { input_tokens: 12, output_tokens: 0 } } };
    yield { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } };
    yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Done." } };
    yield { type: "content_block_stop", index: 0 };
    yield { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } };
  });

  const assertForcedAnswer = params => {
    const forced = params.at(-1);
    assert.deepEqual(forced.tool_choice, { type: "none" });
    assert.deepEqual(forced.tools, params[0].tools);
    assert.deepEqual(forced.system, params[0].system);
    assert.match(forced.messages.at(-1).content.at(-1).content, /No tools are available for this reply/);
  };

  test("alternating tool calls hit the cap, lose the tools and must answer", async () => {
    process.env.APERIO_TURN_MAX_TOOL_STEPS = "3";
    const params = [];
    let calls = 0;
    const ctx = baseCtx({
      getAnthropicTools: () => [{ name: "probe_1", description: "", inputSchema: { type: "object", properties: {} } }],
      provider: testProvider((p) => {
        params.push(p);
        calls++;
        // Guard rail on the test itself: without the cap this model never stops.
        assert.ok(calls <= 6, "the loop did not break — the model was still offered tools");
        return p.tool_choice?.type === "none" ? answerStream() : walkingToolStream(calls);
      }),
    });
    const emitter = { send: mock.fn() };

    const result = await runAnthropicLoop([{ role: "user", content: "Look into it." }], emitter, {}, undefined, undefined, ctx);

    assert.equal(result, "Done.", "the turn ends with a real answer, not a timeout");
    assert.equal(calls, 4, "three tool passes, then exactly one tool-free pass");
    assert.ok(params.slice(0, 3).every(p => p.tool_choice === undefined), "tools stay available up to the cap");
    assertForcedAnswer(params);
    assert.equal(ctx.callTool.mock.calls.length, 3, "every distinct call really ran");
    const capped = emitter.send.mock.calls.map(c => c.arguments[0]).find(e => e.type === "tool_step_limit");
    assert.ok(capped, "the cap is observable to the UI");
    assert.equal(capped.steps, 3);
    assert.equal(capped.limit, 3);
  });

  test("a tool call that comes back after the cap does not run, and the turn ends (F-R4-A19-3)", async () => {
    process.env.APERIO_TURN_MAX_TOOL_STEPS = "3";
    let calls = 0;
    const ctx = baseCtx({
      getAnthropicTools: () => [{ name: "probe_1", description: "", inputSchema: { type: "object", properties: {} } }],
      provider: testProvider(() => { calls++; assert.ok(calls <= 6, "the loop did not end"); return walkingToolStream(calls); }),
    });
    const messages = [{ role: "user", content: "Look into it." }];

    await runAnthropicLoop(messages, { send: mock.fn() }, {}, undefined, undefined, ctx);

    assert.equal(calls, 4);
    assert.equal(ctx.callTool.mock.calls.length, 3);
    assert.deepEqual(messages.at(-1).content.map(block => block.type), ["text"]);
  });

  test("the same tool call 3 times in a row turns the tools off and must answer", async () => {
    const params = [];
    const ctx = baseCtx({
      getAnthropicTools: () => [{ name: "probe_1", description: "", inputSchema: { type: "object", properties: {} } }],
      provider: testProvider((p) => {
        params.push(p);
        assert.ok(params.length <= 6, "the loop did not break");
        return p.tool_choice?.type === "none" ? answerStream() : walkingToolStream(1);
      }),
    });
    const emitter = { send: mock.fn() };
    const messages = [{ role: "user", content: "Look into it." }];

    const result = await runAnthropicLoop(messages, emitter, {}, undefined, undefined, ctx);

    assert.equal(result, "Done.");
    assert.equal(params.length, 4);
    assertForcedAnswer(params);
    assert.match(messages.at(-2).content.at(-1).content, /No tools are available for this reply/);
    const events = emitter.send.mock.calls.map(c => c.arguments[0]);
    assert.equal(events.filter(e => e.type === "tool_repeat_break").length, 1);
    assert.equal(events.find(e => e.type === "tool_repeat_break").repeats, 3);
  });

  test("a turn that finishes under the cap keeps its tools and emits nothing", async () => {
    process.env.APERIO_TURN_MAX_TOOL_STEPS = "3";
    const params = [];
    let calls = 0;
    const ctx = baseCtx({
      getAnthropicTools: () => [{ name: "probe_1", description: "", inputSchema: { type: "object", properties: {} } }],
      provider: testProvider((p) => { params.push(p); calls++; return calls <= 2 ? walkingToolStream(calls) : answerStream(); }),
    });
    const emitter = { send: mock.fn() };

    const result = await runAnthropicLoop([{ role: "user", content: "Look into it." }], emitter, {}, undefined, undefined, ctx);

    assert.equal(result, "Done.");
    assert.ok(params.every(p => Array.isArray(p.tools)), "the cap must not fire on legitimate work");
    assert.equal(emitter.send.mock.calls.map(c => c.arguments[0]).filter(e => e.type === "tool_step_limit").length, 0);
  });

  test("APERIO_TURN_MAX_TOOL_STEPS=0 disables the cap entirely", async () => {
    process.env.APERIO_TURN_MAX_TOOL_STEPS = "0";
    let calls = 0;
    const ctx = baseCtx({
      getAnthropicTools: () => [{ name: "probe_1", description: "", inputSchema: { type: "object", properties: {} } }],
      // Would be cut off at 3 with the cap on; runs all 5 tool passes with it off.
      provider: testProvider((p) => { calls++; return calls <= 5 ? walkingToolStream(calls) : answerStream(); }),
    });
    const emitter = { send: mock.fn() };

    const result = await runAnthropicLoop([{ role: "user", content: "Look into it." }], emitter, {}, undefined, undefined, ctx);

    assert.equal(result, "Done.");
    assert.equal(ctx.callTool.mock.calls.length, 5);
    assert.equal(emitter.send.mock.calls.map(c => c.arguments[0]).filter(e => e.type === "tool_step_limit").length, 0);
  });
});

describe("runAnthropicLoop — reports the real input count", () => {
  afterEach(() => { reset(); });

  test("calls observeInputTokens once with the total input tokens", async () => {
    const observeInputTokens = mock.fn();
    const ctx = baseCtx({ provider: testProvider(textStream), observeInputTokens });
    await runAnthropicLoop([{ role: "user", content: "Hello" }], { send: mock.fn() }, {}, undefined, undefined, ctx);
    assert.deepEqual(observeInputTokens.mock.calls.map(c => c.arguments[0]), [10]);
  });
});

describe("runAnthropicLoop — internal calls with noTools (F-R4-A18-1)", () => {
  const TOOLS = [{ name: "get_time", description: "t", input_schema: { type: "object" } }];

  test("tools are turned off, and a tool call from the model does not run", async () => {
    const requests = [];
    const ctx = baseCtx({
      provider: testProvider((request) => { requests.push(request); return toolStream(); }),
      getAnthropicTools: () => TOOLS,
    });
    const messages = [{ role: "user", content: "Summarize this" }];
    const reply = await runAnthropicLoop(messages, { send: mock.fn() }, { noTools: true }, undefined, undefined, ctx);

    assert.equal(ctx.callTool.mock.callCount(), 0);
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].tool_choice, { type: "none" });
    assert.deepEqual(requests[0].tools.map((t) => t.name), ["get_time"]);
    assert.equal(reply, "Let me check");
    assert.deepEqual(messages.at(-1), { role: "assistant", content: [{ type: "text", text: "Let me check" }] });
  });
});

describe("runAnthropicLoop — refusal after a tool call (F-R4-A06-8)", () => {
  async function* refusedStream(withText) {
    yield { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 0 } } };
    if (withText) {
      yield { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } };
      yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Let me check" } };
      yield { type: "content_block_stop", index: 0 };
    }
    yield { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu-1", name: "get_time", input: {} } };
    yield { type: "content_block_stop", index: 1 };
    yield { type: "message_delta", delta: { stop_reason: "refusal" }, usage: { output_tokens: 5 } };
  }

  for (const [withText, saved] of [[true, "Let me check"], [false, EMPTY_RESPONSE_FALLBACK]]) {
    test(`the open tool call is not saved and does not run (${withText ? "with" : "without"} text)`, async () => {
      const ctx = baseCtx({ provider: testProvider(() => refusedStream(withText)) });
      const messages = [{ role: "user", content: "Hello" }];
      await runAnthropicLoop(messages, { send: mock.fn() }, {}, undefined, undefined, ctx);

      assert.equal(ctx.callTool.mock.callCount(), 0);
      assert.deepEqual(messages.at(-1), { role: "assistant", content: [{ type: "text", text: saved }] });
    });
  }
});
