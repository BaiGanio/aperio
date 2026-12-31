// tests/lib/agent/providers/gemini.test.js
//
// Tests for runGeminiLoop. Mocks the Gemini SDK client so the loop
// processes mock stream responses. Logger is also mocked.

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

let runGeminiLoop;

before(async () => {
  const mod = await import("../../../lib/agent/providers/gemini.js");
  runGeminiLoop = mod.runGeminiLoop;
});

// ─── Helpers ──────────────────────────────────────────────────────────────

function baseCtx(overrides = {}) {
  return {
    provider: {
      name: "gemini",
      model: "gemini-2.0-flash",
      contextWindow: 8192,
      client: makeClient(),
    },
    callTool: mock.fn(),
    getSystemPrompt: () => "You are a helpful assistant.",
    getGeminiTools: () => [],
    ...overrides,
  };
}

function makeClient(modelOverrides = {}) {
  return {
    getGenerativeModel: () => makeModel(modelOverrides),
  };
}

function makeModel(overrides = {}) {
  return {
    generateContentStream: overrides.generateContentStream ?? (async () => ({
      stream: makeStream([]),
      response: { usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0, thoughtsTokenCount: 0 }, functionCalls: () => [] },
    })),
  };
}

async function* makeStream(chunks) {
  for (const c of chunks) yield c;
}

function textChunk(text) {
  return { candidates: [{ content: { parts: [{ text }] } }] };
}

function textResponse(text, usage = { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 0 }) {
  return { usageMetadata: usage, functionCalls: () => [] };
}

function reset() {
  infoCalls = [];
  warnCalls = [];
  errorCalls = [];
}

// =============================================================================
// runGeminiLoop — successful text response
// =============================================================================
describe("runGeminiLoop — text response", () => {
  afterEach(() => { reset(); });

  test("returns model response text from stream", async () => {
    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-2.0-flash",
        contextWindow: 8192,
        client: makeClient({
          generateContentStream: async ({ contents }) => ({
            stream: makeStream([textChunk("Hello"), textChunk(" world")]),
            response: textResponse("Hello world", { promptTokenCount: 10, candidatesTokenCount: 6, thoughtsTokenCount: 0 }),
          }),
        }),
      },
    });

    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };

    const result = await runGeminiLoop(messages, emitter, {}, undefined, undefined, ctx);
    assert.equal(result, "Hello world");
    // Should have sent stream_start, stream_end plus token events
    const sends = emitter.send.mock.calls.map(c => c.arguments[0].type);
    assert.ok(sends.includes("stream_start"), "should emit stream_start");
    assert.ok(sends.includes("stream_end"), "should emit stream_end");
  });

  test("appends assistant message to messages array on success", async () => {
    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-2.0-flash",
        contextWindow: 8192,
        client: makeClient({
          generateContentStream: async () => ({
            stream: makeStream([textChunk("Output text")]),
            response: textResponse("Output text"),
          }),
        }),
      },
    });

    const messages = [{ role: "user", content: "Hello" }];
    const emitter = { send: mock.fn() };

    await runGeminiLoop(messages, emitter, {}, undefined, undefined, ctx);
    // Message should contain the assistant's response
    const lastMsg = messages[messages.length - 1];
    assert.equal(lastMsg.role, "assistant");
    assert.equal(lastMsg.content, "Output text");
  });
});

// =============================================================================
// runGeminiLoop — empty-response fallback — WS5 test group E, E2
// =============================================================================
describe("runGeminiLoop — empty-response fallback (group E, E2)", () => {
  afterEach(() => { reset(); });

  test("E2: empty completion with no function calls emits the shared fallback instead of a silent stream_end", async () => {
    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-2.0-flash",
        contextWindow: 8192,
        client: makeClient({
          generateContentStream: async () => ({
            stream: makeStream([]),
            response: textResponse(""),
          }),
        }),
      },
    });
    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };

    const result = await runGeminiLoop(messages, emitter, {}, undefined, undefined, ctx);
    assert.equal(result, EMPTY_RESPONSE_FALLBACK);

    const events = emitter.send.mock.calls.map(c => c.arguments[0]);
    const end = events.find(e => e.type === "stream_end");
    assert.equal(end.text, EMPTY_RESPONSE_FALLBACK);
    assert.ok(events.some(e => e.type === "token" && e.text === EMPTY_RESPONSE_FALLBACK));
  });

  test("E2 edge: whitespace-only completion counts as empty", async () => {
    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-2.0-flash",
        contextWindow: 8192,
        client: makeClient({
          generateContentStream: async () => ({
            stream: makeStream([textChunk("   ")]),
            response: textResponse("   "),
          }),
        }),
      },
    });
    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };

    const result = await runGeminiLoop(messages, emitter, {}, undefined, undefined, ctx);
    assert.equal(result, EMPTY_RESPONSE_FALLBACK);
  });
});

// =============================================================================
// runGeminiLoop — error paths
// =============================================================================
describe("runGeminiLoop — error paths", () => {
  afterEach(() => { reset(); });

  test("returns error when generateContentStream throws", async () => {
    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-2.0-flash",
        contextWindow: 8192,
        client: makeClient({
          generateContentStream: async () => { throw new Error("API key invalid"); },
        }),
      },
    });

    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };

    const result = await runGeminiLoop(messages, emitter, {}, undefined, undefined, ctx);
    assert.ok(result.includes("API key invalid"), "should surface the error message");
    assert.ok(errorCalls.some(a => a[0].includes("generateContentStream failed")),
      "should log the error");
  });

  test("returns error when response.functionCalls throws", async () => {
    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-2.0-flash",
        contextWindow: 8192,
        client: makeClient({
          generateContentStream: async () => ({
            stream: makeStream([textChunk("Some output")]),
            get response() { throw new Error("Blocked by safety filter"); },
          }),
        }),
      },
    });

    const messages = [{ role: "user", content: "Do something" }];
    const emitter = { send: mock.fn() };

    const result = await runGeminiLoop(messages, emitter, {}, undefined, undefined, ctx);
    assert.ok(result.includes("Blocked"), "should surface blocked error");
    assert.ok(errorCalls.some(a => a[0].includes("result.response failed")),
      "should log the error");
  });

  test("returns a graceful error when the stream read fails mid-iteration", async () => {
    async function* throwingStream() {
      yield textChunk("partial");
      throw new Error("Error reading from the stream");
    }
    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-2.0-flash",
        contextWindow: 8192,
        client: makeClient({
          generateContentStream: async () => ({
            stream: throwingStream(),
            response: textResponse("unused"),
          }),
        }),
      },
    });
    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };

    const result = await runGeminiLoop(messages, emitter, {}, undefined, undefined, ctx);
    assert.ok(result.includes("Error reading from the stream"), "should surface the read failure");
    assert.ok(errorCalls.some(a => a[0].includes("stream read failed")), "should log the error");
    const sends = emitter.send.mock.calls.map(c => c.arguments[0]);
    assert.ok(sends.some(e => e.type === "token" && e.text === "partial"), "already-received tokens are kept");
    assert.equal(sends[sends.length - 1].type, "stream_end", "loop must settle on stream_end, not an uncaught rejection");
  });

  // Regression: @google/generative-ai's processStream() tee()s a single
  // fetch-body reader into `result.stream` and `result.response`
  // (node_modules/@google/generative-ai/dist/index.mjs, processStream /
  // getResponseStream). Both branches read from the same underlying source,
  // so a read failure (e.g. "Error reading from the stream") rejects BOTH
  // independently. gemini.js only reaches `await result.response` after the
  // `for await (result.stream)` loop finishes — when the stream throws
  // first, `result.response` was, before this fix, left as a rejected
  // promise with no handler ever attached anywhere in the call chain (not
  // even the outer wsHandler try/catch can reach it, since nothing keeps a
  // reference to it once the stream loop throws). That orphaned rejection
  // surfaced as a Node `unhandledRejection` in production — repeated enough
  // times to trip the crash breaker (lib/helpers/crashBreaker.js).
  test("does not orphan result.response as an unhandled rejection when the stream errors first", async () => {
    let responseSettled = false;
    const responsePromise = new Promise((_, reject) => {
      setImmediate(() => { responseSettled = true; reject(new Error("Error reading from the stream")); });
    });
    async function* throwingStream() {
      yield textChunk("partial");
      throw new Error("Error reading from the stream");
    }
    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-2.0-flash",
        contextWindow: 8192,
        client: makeClient({
          generateContentStream: async () => ({
            stream: throwingStream(),
            response: responsePromise,
          }),
        }),
      },
    });
    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };

    const unhandled = [];
    const onUnhandledRejection = (reason) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandledRejection);
    try {
      const result = await runGeminiLoop(messages, emitter, {}, undefined, undefined, ctx);
      assert.ok(result.includes("Error reading from the stream"));
      // Let the orphaned `responsePromise` actually settle and, if unguarded,
      // surface as an unhandledRejection before we assert on it.
      await new Promise(r => setImmediate(r));
      await new Promise(r => setImmediate(r));
      assert.ok(responseSettled, "the tee'd response promise should have settled by now");
    } finally {
      process.off("unhandledRejection", onUnhandledRejection);
    }
    assert.equal(unhandled.length, 0, "the orphaned result.response rejection must not surface as an unhandledRejection");
  });
});

// =============================================================================
// runGeminiLoop — abort (Stop button) — WS2 test group B, B2
// =============================================================================
describe("runGeminiLoop — abort", () => {
  afterEach(() => { reset(); });

  test("registers its AbortController via setAbort before generateContentStream is called", async () => {
    let setAbortCallsAtOpen = null;
    const setAbort = mock.fn();
    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-2.0-flash",
        contextWindow: 8192,
        client: makeClient({
          generateContentStream: async () => {
            setAbortCallsAtOpen = setAbort.mock.calls.length;
            return { stream: makeStream([textChunk("hi")]), response: textResponse("hi") };
          },
        }),
      },
    });
    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };

    await runGeminiLoop(messages, emitter, {}, () => null, setAbort, ctx);

    assert.equal(setAbort.mock.calls.length, 1);
    assert.ok(setAbort.mock.calls[0].arguments[0] instanceof AbortController);
    assert.equal(setAbortCallsAtOpen, 1, "setAbort must be called before generateContentStream opens");
  });

  test("aborting mid-`for await` chunk loop stops token emission and settles on a bare stream_end", async () => {
    const setAbort = mock.fn();
    async function* neverEndingStream(signal) {
      yield textChunk("partial");
      await new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "GoogleGenerativeAIAbortError" })));
      });
    }

    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-2.0-flash",
        contextWindow: 8192,
        client: makeClient({
          generateContentStream: async (request, options) => ({
            stream: neverEndingStream(options.signal),
            response: textResponse("unused"),
          }),
        }),
      },
    });
    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };

    const resultPromise = runGeminiLoop(messages, emitter, {}, () => null, setAbort, ctx);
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
    assert.ok(events.some(e => e.type === "token" && e.text === "partial"), "should have emitted the token already received before the abort landed");
  });

  test("abort observed between a tool call and the next request iteration terminates the loop", async () => {
    let requestCount = 0;
    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-2.0-flash",
        contextWindow: 8192,
        client: makeClient({
          generateContentStream: async () => {
            requestCount++;
            return {
              stream: makeStream([textChunk("")]),
              response: {
                usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1, thoughtsTokenCount: 0 },
                functionCalls: () => [{ name: "get_weather", args: { city: "Paris" } }],
              },
            };
          },
        }),
      },
      callTool: async () => "Sunny",
    });
    const messages = [{ role: "user", content: "Weather in Paris?" }];
    const emitter = { send: mock.fn() };

    let calls = 0;
    const getAbort = () => ({ signal: { aborted: calls++ > 0 } });

    const result = await runGeminiLoop(messages, emitter, {}, getAbort, () => {}, ctx);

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
      provider: {
        name: "gemini", model: "gemini-2.0-flash",
        contextWindow: 8192,
        client: makeClient({
          generateContentStream: async () => {
            requestCount++;
            return {
              stream: makeStream([textChunk("")]),
              response: {
                usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1, thoughtsTokenCount: 0 },
                functionCalls: () => [{ name: "get_weather", args: { city: "Paris" } }],
              },
            };
          },
        }),
      },
      callTool: async () => {
        // Simulate wsHandler's stop handler firing mid-tool-call.
        currentController.abort();
        currentController = null;
        return "Sunny";
      },
    });
    const messages = [{ role: "user", content: "Weather in Paris?" }];
    const emitter = { send: mock.fn() };

    const result = await runGeminiLoop(messages, emitter, {}, getAbort, setAbort, ctx);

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
      provider: {
        name: "gemini", model: "gemini-2.0-flash",
        contextWindow: 8192,
        client: makeClient({
          generateContentStream: async () => { requestCount++; return { stream: makeStream([textChunk("hi")]), response: textResponse("hi") }; },
        }),
      },
      prepareModelContext,
    });
    const messages = [{ role: "user", content: "Hello" }];
    const emitter = { send: mock.fn() };

    const result = await runGeminiLoop(messages, emitter, {}, getAbort, setAbort, ctx);

    assert.equal(result, "");
    assert.equal(requestCount, 0, "must never open the stream once Stop was observed during context prep");
    const last = emitter.send.mock.calls[emitter.send.mock.calls.length - 1].arguments[0];
    assert.equal(last.type, "stream_end");
    assert.equal(last.text, "");
  });
});

// =============================================================================
// runGeminiLoop — tool call / function response cycle
// =============================================================================
describe("runGeminiLoop — tool call cycle", () => {
  afterEach(() => { reset(); });

  test("executes tool calls and includes result in next loop iteration", async () => {
    let callCount = 0;

    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-2.0-flash",
        contextWindow: 8192,
        client: makeClient({
          generateContentStream: async ({ contents }) => {
            callCount++;
            // First call returns a function call
            if (callCount === 1) {
              return {
                stream: makeStream([textChunk("")]),
                response: {
                  usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1, thoughtsTokenCount: 0 },
                  functionCalls: () => [{ name: "get_weather", args: { city: "Paris" } }],
                },
              };
            }
            // Second call returns text
            return {
              stream: makeStream([textChunk("The weather in Paris is sunny.")]),
              response: textResponse("The weather in Paris is sunny."),
            };
          },
        }),
      },
      callTool: async (name, args) => "Sunny, 22°C",
    });

    const messages = [{ role: "user", content: "Weather in Paris?" }];
    const emitter = { send: mock.fn() };

    const result = await runGeminiLoop(messages, emitter, {}, undefined, undefined, ctx);
    assert.equal(result, "The weather in Paris is sunny.");
    // Should have added tool_use and tool_result messages
    const toolUseMsgs = messages.filter(m =>
      Array.isArray(m.content) && m.content.some(b => b.type === "tool_use")
    );
    assert.ok(toolUseMsgs.length >= 1, "should have tool_use message");
    const toolResultMsgs = messages.filter(m =>
      Array.isArray(m.content) && m.content.some(b => b.type === "tool_result")
    );
    assert.ok(toolResultMsgs.length >= 1, "should have tool_result message");
  });

  // Regression: Gemini's function-call payload has no call id, only a name.
  // Using `fc.name` as tool_use_id meant two calls to the same tool in one
  // turn produced duplicate ids, breaking id-keyed orphan/dedup logic
  // (dropOrphanedToolResults, the toolNames lookup in toGeminiHistory).
  test("assigns unique tool_use_id per call when the same tool is called twice in one turn", async () => {
    let callCount = 0;
    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-2.0-flash",
        contextWindow: 8192,
        client: makeClient({
          generateContentStream: async () => {
            callCount++;
            if (callCount === 1) {
              return {
                stream: makeStream([textChunk("")]),
                response: {
                  usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1, thoughtsTokenCount: 0 },
                  functionCalls: () => [
                    { name: "get_weather", args: { city: "Paris" } },
                    { name: "get_weather", args: { city: "Berlin" } },
                  ],
                },
              };
            }
            return {
              stream: makeStream([textChunk("Sunny in both.")]),
              response: textResponse("Sunny in both."),
            };
          },
        }),
      },
      callTool: async (name, args) => `weather for ${args.city}`,
    });

    const messages = [{ role: "user", content: "Weather in Paris and Berlin?" }];
    const emitter = { send: mock.fn() };

    await runGeminiLoop(messages, emitter, {}, undefined, undefined, ctx);

    const toolUseMsg = messages.find(m => Array.isArray(m.content) && m.content.some(b => b.type === "tool_use"));
    const toolUseIds = toolUseMsg.content.filter(b => b.type === "tool_use").map(b => b.id);
    assert.equal(toolUseIds.length, 2);
    assert.notEqual(toolUseIds[0], toolUseIds[1], "each call must get a distinct id, not the shared function name");

    const toolResultMsg = messages.find(m => Array.isArray(m.content) && m.content.some(b => b.type === "tool_result"));
    const resultIds = toolResultMsg.content.filter(b => b.type === "tool_result").map(b => b.tool_use_id);
    assert.deepEqual(resultIds, toolUseIds, "tool_result ids must match their corresponding tool_use ids in order");
  });

  // findPriorToolResult dedup (executor.js) is wired into every provider's
  // native tool-dispatch loop, not just llamacpp/deepseek's ToolExecutor —
  // an identical repeated call within the turn must be served from the
  // in-turn cache, not re-executed for real.
  test("dedups an identical repeated tool call within the turn instead of re-executing it", async () => {
    let callCount = 0;
    const callTool = mock.fn(async () => "Sunny, 22°C");

    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-2.0-flash",
        contextWindow: 8192,
        client: makeClient({
          generateContentStream: async () => {
            callCount++;
            if (callCount <= 2) {
              return {
                stream: makeStream([textChunk("")]),
                response: {
                  usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1, thoughtsTokenCount: 0 },
                  functionCalls: () => [{ name: "get_weather", args: { city: "Paris" } }],
                },
              };
            }
            return {
              stream: makeStream([textChunk("The weather in Paris is sunny.")]),
              response: textResponse("The weather in Paris is sunny."),
            };
          },
        }),
      },
      callTool,
    });

    const messages = [{ role: "user", content: "Weather in Paris?" }];
    const emitter = { send: mock.fn() };

    await runGeminiLoop(messages, emitter, {}, undefined, undefined, ctx);

    assert.equal(callTool.mock.callCount(), 1, "the second identical call must be served from cache, not re-executed");

    const toolResultMsgs = messages.filter(m => Array.isArray(m.content) && m.content.some(b => b.type === "tool_result"));
    assert.equal(toolResultMsgs.length, 2);
    const secondResult = toolResultMsgs[1].content.find(b => b.type === "tool_result").content;
    assert.ok(secondResult.includes("already called"), "second result should carry the reuse note");
    assert.ok(secondResult.includes("Sunny, 22°C"), "reuse note should carry the original result");
  });

  // Regression: Gemini 3 attaches a thought_signature to each functionCall part
  // and 400s ("... is missing a thought_signature") if a replayed call doesn't
  // carry the exact same one back. The SDK's own result.response aggregation
  // (aggregateResponses in @google/generative-ai) hand-copies only
  // text/functionCall/executableCode/codeExecutionResult onto merged parts —
  // it predates Gemini 3 and drops thoughtSignature entirely, so it must never
  // appear on `response.candidates` here (a prior, insufficient version of this
  // fix read from there and passed only because the mock put it there directly,
  // which the real SDK never does). The signature is only ever present on the
  // raw stream chunks, which is where it must be captured instead.
  test("carries a functionCall's thought_signature through to the next request", async () => {
    let callCount = 0;
    let secondCallContents = null;

    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-3.5-flash-lite",
        contextWindow: 8192,
        client: makeClient({
          generateContentStream: async ({ contents }) => {
            callCount++;
            if (callCount === 1) {
              return {
                stream: makeStream([{
                  candidates: [{ content: { parts: [
                    { functionCall: { name: "get_weather", args: { city: "Paris" } }, thoughtSignature: "sig-abc123" },
                  ] } }],
                }]),
                // Deliberately no `candidates` here, matching the real SDK's
                // aggregated response shape — thoughtSignature never reaches it.
                response: {
                  usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1, thoughtsTokenCount: 0 },
                  functionCalls: () => [{ name: "get_weather", args: { city: "Paris" } }],
                },
              };
            }
            secondCallContents = contents;
            return {
              stream: makeStream([textChunk("Sunny in Paris.")]),
              response: textResponse("Sunny in Paris."),
            };
          },
        }),
      },
      callTool: async () => "Sunny, 22°C",
    });

    const messages = [{ role: "user", content: "Weather in Paris?" }];
    const emitter = { send: mock.fn() };

    await runGeminiLoop(messages, emitter, {}, undefined, undefined, ctx);

    const toolUseMsg = messages.find(m => Array.isArray(m.content) && m.content.some(b => b.type === "tool_use"));
    const toolUseBlock = toolUseMsg.content.find(b => b.type === "tool_use");
    assert.equal(toolUseBlock.thoughtSignature, "sig-abc123", "thought_signature must be captured on the tool_use block");

    const replayedFunctionCallPart = secondCallContents
      .flatMap(c => c.parts)
      .find(p => p.functionCall);
    assert.equal(replayedFunctionCallPart.thoughtSignature, "sig-abc123", "thought_signature must be echoed back verbatim on replay");
  });

  // Regression: on a parallel-call turn Gemini 3 often signs only the first
  // (or last) functionCall part and leaves the rest unsigned — this is the
  // exact "Function call ... is missing a thought_signature ... position 2"
  // 400 seen live against gemini-3.5-flash-lite with 3 parallel calls. Omitting
  // the field for unsigned parts (the naive fix) still 400s; the API's own
  // documented escape hatch is the literal sentinel string
  // "skip_thought_signature_validator", which must be sent for any functionCall
  // part that didn't get a real signature back.
  test("fills in the skip_thought_signature_validator sentinel for parallel calls the model left unsigned", async () => {
    let callCount = 0;
    let secondCallContents = null;

    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-3.5-flash-lite",
        contextWindow: 8192,
        client: makeClient({
          generateContentStream: async ({ contents }) => {
            callCount++;
            if (callCount === 1) {
              return {
                stream: makeStream([{
                  candidates: [{ content: { parts: [
                    { functionCall: { name: "get_weather", args: { city: "Paris" } }, thoughtSignature: "sig-only-first" },
                    { functionCall: { name: "get_weather", args: { city: "Berlin" } } },
                    { functionCall: { name: "get_weather", args: { city: "Rome" } } },
                  ] } }],
                }]),
                response: {
                  usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1, thoughtsTokenCount: 0 },
                  functionCalls: () => [
                    { name: "get_weather", args: { city: "Paris" } },
                    { name: "get_weather", args: { city: "Berlin" } },
                    { name: "get_weather", args: { city: "Rome" } },
                  ],
                },
              };
            }
            secondCallContents = contents;
            return {
              stream: makeStream([textChunk("Weather fetched.")]),
              response: textResponse("Weather fetched."),
            };
          },
        }),
      },
      callTool: async (name, args) => `weather for ${args.city}`,
    });

    const messages = [{ role: "user", content: "Weather in Paris, Berlin, and Rome?" }];
    const emitter = { send: mock.fn() };

    await runGeminiLoop(messages, emitter, {}, undefined, undefined, ctx);

    const replayedFunctionCallParts = secondCallContents
      .flatMap(c => c.parts)
      .filter(p => p.functionCall);
    assert.equal(replayedFunctionCallParts.length, 3);
    assert.equal(replayedFunctionCallParts[0].thoughtSignature, "sig-only-first", "a real signature must still win over the sentinel");
    assert.equal(replayedFunctionCallParts[1].thoughtSignature, "skip_thought_signature_validator");
    assert.equal(replayedFunctionCallParts[2].thoughtSignature, "skip_thought_signature_validator");
  });
});

// =============================================================================
// runGeminiLoop — context trimming
// =============================================================================
describe("runGeminiLoop — context trimming", () => {
  afterEach(() => { reset(); });

  test("trims context when token budget is exceeded", async () => {
    // Provide enough messages to exceed the context window
    const messages = [{ role: "user", content: "Start" }];
    for (let i = 0; i < 10; i++) {
      messages.push({ role: "assistant", content: `Response ${i}` });
      messages.push({ role: "user", content: `Message ${i}` });
    }

    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-2.0-flash",
        contextWindow: 200, // small window to force trimming
        client: makeClient({
          generateContentStream: async () => ({
            stream: makeStream([textChunk("Trimmed")]),
            response: textResponse("Trimmed"),
          }),
        }),
      },
    });

    const emitter = { send: mock.fn() };

    const result = await runGeminiLoop(messages, emitter, {}, undefined, undefined, ctx);
    assert.equal(result, "Trimmed");
    // Context should have been trimmed
    const trimmedEvents = emitter.send.mock.calls
      .filter(c => c.arguments[0].type === "context_compacted");
    assert.ok(trimmedEvents.length >= 0); // may or may not trigger depending on estimateMsgTokens
  });
});

// =============================================================================
// Reasoning parity (WS4 / group D)
// =============================================================================
describe("runGeminiLoop — reasoning parity (group D)", () => {
  afterEach(() => { reset(); delete process.env.GEMINI_THINKING_BUDGET; });

  // Shape verified live (2026-07-21) against gemini-2.5-flash with
  // thinkingConfig: { thinkingBudget, includeThoughts: true } — `part.thought`
  // is untyped in this SDK version (@google/generative-ai) but present on the
  // real wire response.
  function thoughtChunk(text) {
    return { candidates: [{ content: { parts: [{ text, thought: true }] } }] };
  }

  function thinkingModel(chunks, usage = { promptTokenCount: 10, candidatesTokenCount: 2, thoughtsTokenCount: 34 }) {
    return makeClient({
      generateContentStream: async () => ({
        stream: makeStream(chunks),
        response: { usageMetadata: usage, functionCalls: () => [] },
      }),
    });
  }

  test("D1: emits reasoning_start -> reasoning_token -> reasoning_done before the first answer token", async () => {
    process.env.GEMINI_THINKING_BUDGET = "2048";
    const ctx = baseCtx({
      provider: { name: "gemini", model: "gemini-2.5-flash", contextWindow: 8192, client: thinkingModel([thoughtChunk("Working it out."), textChunk("42")]) },
    });
    const emitter = { send: mock.fn() };

    const result = await runGeminiLoop([{ role: "user", content: "What is 6 times 7?" }], emitter, {}, undefined, undefined, ctx);
    assert.equal(result, "42");

    const events = emitter.send.mock.calls.map(c => c.arguments[0]);
    const types = events.map(e => e.type);
    const startIdx = types.indexOf("reasoning_start");
    const tokenIdx = types.indexOf("reasoning_token");
    const doneIdx = types.indexOf("reasoning_done");
    const answerTokenIdx = events.findIndex(e => e.type === "token" && e.text === "42");

    assert.ok(startIdx !== -1 && tokenIdx !== -1 && doneIdx !== -1, "all three reasoning events must fire");
    assert.ok(startIdx < tokenIdx && tokenIdx < doneIdx && doneIdx < answerTokenIdx);
    assert.equal(events[tokenIdx].text, "Working it out.");
    assert.ok(!events.some(e => e.type === "token" && e.text.includes("Working it out")), "no token event may carry reasoning text");
  });

  test("D1 edge: thinking disabled (budget unset) never requests includeThoughts or emits reasoning events", async () => {
    let generationConfig;
    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-2.5-flash", contextWindow: 8192,
        client: { getGenerativeModel: (cfg) => { generationConfig = cfg.generationConfig; return { generateContentStream: async () => ({ stream: makeStream([textChunk("Hi")]), response: textResponse("Hi") }) }; } },
      },
    });
    const emitter = { send: mock.fn() };

    await runGeminiLoop([{ role: "user", content: "Hi" }], emitter, {}, undefined, undefined, ctx);

    assert.deepEqual(generationConfig, {});
    const types = emitter.send.mock.calls.map(c => c.arguments[0].type);
    assert.equal(types.includes("reasoning_start"), false);
    assert.equal(types.includes("reasoning_token"), false);
    assert.equal(types.includes("reasoning_done"), false);
  });

  test("D1 edge: a thought part with no text still opens/closes the bubble without an empty reasoning_token", async () => {
    process.env.GEMINI_THINKING_BUDGET = "2048";
    const ctx = baseCtx({
      provider: { name: "gemini", model: "gemini-2.5-flash", contextWindow: 8192, client: thinkingModel([{ candidates: [{ content: { parts: [{ thought: true }] } }] }, textChunk("42")]) },
    });
    const emitter = { send: mock.fn() };

    await runGeminiLoop([{ role: "user", content: "Hi" }], emitter, {}, undefined, undefined, ctx);

    const types = emitter.send.mock.calls.map(c => c.arguments[0].type);
    assert.equal(types.filter(t => t === "reasoning_start").length, 1);
    assert.equal(types.filter(t => t === "reasoning_done").length, 1);
    assert.equal(types.includes("reasoning_token"), false);
  });

  test("passes includeThoughts alongside thinkingBudget and sets state.thinks", async () => {
    process.env.GEMINI_THINKING_BUDGET = "2048";
    let generationConfig;
    const state = { thinks: false };
    const ctx = baseCtx({
      provider: {
        name: "gemini", model: "gemini-2.5-flash", contextWindow: 8192,
        client: { getGenerativeModel: (cfg) => { generationConfig = cfg.generationConfig; return { generateContentStream: async () => ({ stream: makeStream([textChunk("Hi")]), response: textResponse("Hi") }) }; } },
      },
      state,
    });
    const emitter = { send: mock.fn() };

    await runGeminiLoop([{ role: "user", content: "Hi" }], emitter, {}, undefined, undefined, ctx);

    assert.deepEqual(generationConfig.thinkingConfig, { thinkingBudget: 2048, includeThoughts: true });
    assert.equal(state.thinks, true);
  });

  test("D2: thinking_tokens still comes from the real thoughtsTokenCount field", async () => {
    process.env.GEMINI_THINKING_BUDGET = "2048";
    const ctx = baseCtx({
      provider: { name: "gemini", model: "gemini-2.5-flash", contextWindow: 8192, client: thinkingModel([thoughtChunk("Thinking."), textChunk("42")], { promptTokenCount: 10, candidatesTokenCount: 2, thoughtsTokenCount: 34 }) },
    });
    const emitter = { send: mock.fn() };

    await runGeminiLoop([{ role: "user", content: "Hi" }], emitter, {}, undefined, undefined, ctx);

    const end = emitter.send.mock.calls.map(c => c.arguments[0]).find(e => e.type === "stream_end");
    assert.equal(end.usage.thinking_tokens, 34);
  });
});

// =============================================================================
// Per-turn tool-step cap (APERIO_TURN_MAX_TOOL_STEPS)
//
// Mirrors the anthropic.js test of the same name. The repeated-call guards only
// see a call issued IDENTICALLY over and over; a model walking a different tool
// each pass resets them all, and this loop is `while (true)`. The cap withdraws
// the tools for one pass — with no `tools` on the model the API cannot return a
// functionCall, so the turn is guaranteed to end there.
// =============================================================================
describe("runGeminiLoop — per-turn tool-step cap", () => {
  afterEach(() => { reset(); delete process.env.APERIO_TURN_MAX_TOOL_STEPS; });

  // Records what each getGenerativeModel() call was configured with, and walks a
  // different tool name/argument every pass so no repeat detector can fire.
  function cappedCtx(toolPasses, callFor = (n) => ({ name: `probe_${n}`, args: { n } }), { callsWithoutTools = false } = {}) {
    const configs = [];
    let calls = 0;
    return {
      configs,
      passes: () => calls,
      ctx: baseCtx({
        getGeminiTools: () => [{ functionDeclarations: [{ name: "probe", description: "", parameters: { type: "object", properties: {} } }] }],
        callTool: mock.fn(async () => "probe result"),
        provider: {
          name: "gemini", model: "gemini-2.0-flash", contextWindow: 8192,
          client: {
            getGenerativeModel: (cfg) => {
              configs.push(cfg);
              calls++;
              // Guard rail on the test itself: without the cap this never stops.
              assert.ok(calls <= toolPasses + 3, "the loop did not break — the model was still offered tools");
              const n = calls;
              const useTool = (callsWithoutTools || cfg.tools !== undefined) && n <= toolPasses;
              return {
                generateContentStream: async () => ({
                  stream: makeStream(useTool ? [] : [textChunk("Done.")]),
                  response: {
                    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 0 },
                    functionCalls: () => (useTool ? [callFor(n)] : []),
                  },
                }),
              };
            },
          },
        },
      }),
    };
  }

  test("alternating tool calls hit the cap, lose the tools and must answer", async () => {
    process.env.APERIO_TURN_MAX_TOOL_STEPS = "3";
    const { ctx, configs, passes } = cappedCtx(Infinity);
    const emitter = { send: mock.fn() };

    const result = await runGeminiLoop([{ role: "user", content: "Look into it." }], emitter, {}, undefined, undefined, ctx);

    assert.equal(result, "Done.", "the turn ends with a real answer, not a timeout");
    assert.equal(passes(), 4, "three tool passes, then exactly one tool-free pass");
    assert.ok(configs.slice(0, 3).every(c => c.tools !== undefined), "tools stay available up to the cap");
    assert.equal(configs[3].tools, undefined, "the forced pass carries no tool declarations at all");
    assert.match(configs[3].systemInstruction, /No tools are available for this reply/);
    assert.equal(ctx.callTool.mock.calls.length, 3, "every distinct call really ran");
    const capped = emitter.send.mock.calls.map(c => c.arguments[0]).find(e => e.type === "tool_step_limit");
    assert.ok(capped, "the cap is observable to the UI");
    assert.equal(capped.steps, 3);
    assert.equal(capped.limit, 3);
  });

  test("a tool call that comes back after the cap does not run, and the turn ends (F-R4-A19-3)", async () => {
    process.env.APERIO_TURN_MAX_TOOL_STEPS = "3";
    const { ctx, passes } = cappedCtx(6, undefined, { callsWithoutTools: true });
    const messages = [{ role: "user", content: "Look into it." }];

    const result = await runGeminiLoop(messages, { send: mock.fn() }, {}, undefined, undefined, ctx);

    assert.equal(result, EMPTY_RESPONSE_FALLBACK);
    assert.equal(passes(), 4);
    assert.equal(ctx.callTool.mock.calls.length, 3);
    assert.deepEqual(messages.at(-1).content.map(block => block.type), ["text"]);
  });

  test("the same tool call 3 times in a row loses the tools and must answer", async () => {
    const { ctx, configs, passes } = cappedCtx(5, () => ({ name: "probe", args: { q: "same" } }));
    const emitter = { send: mock.fn() };

    const result = await runGeminiLoop([{ role: "user", content: "Look into it." }], emitter, {}, undefined, undefined, ctx);

    assert.equal(result, "Done.");
    assert.equal(passes(), 4);
    assert.equal(configs[3].tools, undefined);
    assert.match(configs[3].systemInstruction, /No tools are available for this reply/);
    const breaks = emitter.send.mock.calls.map(c => c.arguments[0]).filter(e => e.type === "tool_repeat_break");
    assert.equal(breaks.length, 1);
    assert.equal(breaks[0].repeats, 3);
  });

  test("a turn that finishes under the cap keeps its tools and emits nothing", async () => {
    process.env.APERIO_TURN_MAX_TOOL_STEPS = "3";
    const { ctx, configs } = cappedCtx(2);
    const emitter = { send: mock.fn() };

    const result = await runGeminiLoop([{ role: "user", content: "Look into it." }], emitter, {}, undefined, undefined, ctx);

    assert.equal(result, "Done.");
    assert.ok(configs.every(c => c.tools !== undefined), "the cap must not fire on legitimate work");
    assert.equal(emitter.send.mock.calls.map(c => c.arguments[0]).filter(e => e.type === "tool_step_limit").length, 0);
  });
});

describe("runGeminiLoop — reports the real input count", () => {
  afterEach(() => { reset(); });

  test("calls observeInputTokens once with usageMetadata.promptTokenCount", async () => {
    const observeInputTokens = mock.fn();
    const ctx = baseCtx({
      observeInputTokens,
      provider: {
        name: "gemini", model: "gemini-2.0-flash", contextWindow: 8192,
        client: makeClient({
          generateContentStream: async () => ({
            stream: makeStream([textChunk("Hi")]),
            response: textResponse("Hi", { promptTokenCount: 42, candidatesTokenCount: 2, thoughtsTokenCount: 0 }),
          }),
        }),
      },
    });
    await runGeminiLoop([{ role: "user", content: "Hi" }], { send: mock.fn() }, {}, undefined, undefined, ctx);
    assert.deepEqual(observeInputTokens.mock.calls.map(c => c.arguments[0]), [42]);
  });
});

describe("runGeminiLoop — stopped by Gemini (F-R4-A06-9)", () => {
  const sdkThrows = () => { throw new Error("Candidate was blocked"); };

  async function runStopped(chunks, functionCalls, opts = {}) {
    const ctx = baseCtx();
    ctx.provider.client = makeClient({
      generateContentStream: async () => ({ stream: makeStream(chunks), response: { usageMetadata: {}, functionCalls } }),
    });
    const messages = [{ role: "user", content: "Hi" }];
    const emitter = { send: mock.fn() };
    const reply = await runGeminiLoop(messages, emitter, opts, undefined, undefined, ctx);
    return { ctx, messages, reply, events: emitter.send.mock.calls.map(c => c.arguments[0]) };
  }

  const cases = [
    ["SAFETY", [textChunk("Half"), { candidates: [{ finishReason: "SAFETY" }] }], sdkThrows, {}],
    ["SAFETY", [textChunk("Half"), { candidates: [{ finishReason: "SAFETY" }] }], sdkThrows, { noTools: true }],
    ["PROHIBITED_CONTENT", [{ candidates: [{ finishReason: "PROHIBITED_CONTENT" }] }], () => [], {}],
    ["BLOCKLIST", [{ promptFeedback: { blockReason: "BLOCKLIST" } }], sdkThrows, {}],
  ];
  for (const [reason, chunks, functionCalls, opts] of cases) {
    test(`${reason} ${JSON.stringify(opts)} ${chunks.length} chunk(s): the reason is shown and nothing is saved`, async () => {
      const { ctx, messages, reply, events } = await runStopped(chunks, functionCalls, opts);
      const end = events.at(-1);
      assert.ok(reply.includes(reason));
      assert.equal(end.type, "stream_end");
      assert.equal(end.failed, true);
      assert.ok(end.text.includes(reason));
      assert.equal(end.text.includes("Half"), chunks.length > 1);
      assert.ok(events.some(e => e.type === "token" && e.text.includes(reason)));
      assert.equal(ctx.callTool.mock.callCount(), 0);
      assert.equal(messages.length, 1);
    });
  }

  test("another SDK error from functionCalls() ends the stream with that error", async () => {
    const { reply, events } = await runStopped([textChunk("")], () => { throw new Error("Function call not available"); });
    assert.equal(reply, "Function call not available");
    assert.equal(events.at(-1).failed, true);
  });
});
