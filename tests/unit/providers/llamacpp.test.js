// tests/lib/agent/providers/llamacpp.test.js
//
// Tests for runLlamaCppLoop. Mocks fetch (global) and logger so the loop
// can process mock SSE responses without a real llama-server.
// LlamaCppStreamHandler and ToolExecutor are NOT mocked — they process
// the mock HTTP responses normally.

import "#require-box";
import { assertStopDuringAnswerEndsTurn, assertStopDuringToolEndsTurn } from "../../helpers/stopMidTurn.js";
import { describe, test, mock, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
  compactSystemPromptToContext,
  estimateThinkingTokens,
  getToolLoopGuidance,
} from "../../../lib/agent/providers/llamacpp.js";

test("request preflight compacts an oversized system prompt below a small local budget", () => {
  const messages = [
    { role: "system", content: `identity-start\n${"detail ".repeat(5000)}\nprovider-tail` },
    { role: "user", content: "hey dude" },
  ];
  const result = compactSystemPromptToContext(messages, [], 4096);

  assert.ok(result.removedTokens > 0);
  assert.ok(result.estimatedTokens <= Math.floor(4096 * 0.9));
  assert.match(result.messages[0].content, /identity-start/);
  assert.match(result.messages[0].content, /provider-tail/);
  assert.match(result.messages[0].content, /compacted to fit/);
});

test("post-recall guidance completes an explicit wiki write directly and concisely", () => {
  const messages = [
    { role: "user", content: "Write a wiki article summarizing everything we know about Nimbus" },
    { role: "assistant", content: [{ type: "tool_use", id: "r1", name: "recall", input: { query: "Nimbus" } }] },
    { role: "tool", content: [{ type: "tool_result", tool_use_id: "r1", content: "grounded memories" }] },
  ];

  const guidance = getToolLoopGuidance(messages);
  assert.match(guidance, /wiki_write/);
  assert.match(guidance, /strictly valid JSON/i);
  assert.match(guidance, /concise/i);
});

test("post-write guidance prevents a successful wiki mutation from repeating", () => {
  const messages = [
    { role: "user", content: "Write a wiki article about Nimbus" },
    { role: "assistant", content: [{ type: "tool_use", id: "w1", name: "wiki_write", input: { slug: "nimbus" } }] },
    { role: "tool", content: [{ type: "tool_result", tool_use_id: "w1", content: "✅ Wiki article created." }] },
  ];

  const guidance = getToolLoopGuidance(messages);
  assert.match(guidance, /completed successfully/i);
  assert.match(guidance, /do not call `wiki_write` again/i);
  assert.match(guidance, /user-visible/i);
});

test("post-write guidance trusts a successful result whose article title mentions errors", () => {
  const messages = [
    { role: "user", content: "Write a wiki article about Nimbus" },
    { role: "assistant", content: [{ type: "tool_use", id: "w1", name: "wiki_write", input: { slug: "nimbus-error-recovery" } }] },
    { role: "tool", content: [{ type: "tool_result", tool_use_id: "w1", content: "✅ Created wiki article: Nimbus Error Recovery" }] },
  ];

  const guidance = getToolLoopGuidance(messages);
  assert.match(guidance, /completed successfully/i);
  assert.match(guidance, /do not call `wiki_write` again/i);
  assert.doesNotMatch(guidance, /retry/i);
});

test("post-write guidance allows a failed wiki mutation to retry", () => {
  const messages = [
    { role: "user", content: "Write a wiki article about Nimbus" },
    { role: "assistant", content: [{ type: "tool_use", id: "w1", name: "wiki_write", input: { __parse_error__: "bad JSON" } }] },
    { role: "tool", content: [{ type: "tool_result", tool_use_id: "w1", content: "❌ Tool requires strictly valid JSON arguments." }] },
  ];

  const guidance = getToolLoopGuidance(messages);
  assert.match(guidance, /failed/i);
  assert.match(guidance, /retry/i);
  assert.doesNotMatch(guidance, /completed successfully/i);
});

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

let runLlamaCppLoop, warmLlamaCppCache;

// Vision/tool-calling capability is now measured from the GGUF cache
// (modelCapabilitiesSync — never touches the network, cache-only), not a
// model-name list. Isolate this file's cache lookups from the real
// ~/.cache/huggingface/hub (a dev machine may have real models cached under
// these exact names) and provide one real fixture — a cached mmproj for
// "unsloth/Qwen3.5-9B-GGUF" — for the one test that needs a genuinely
// native-vision main model. Every other model string used in this file is a
// bare alias (no "/", e.g. "gemma4:e4b") or an uncached repo, both of which
// resolve to the same safe blind default with no fixture needed.
const FIXTURE_CACHE = mkdtempSync(join(tmpdir(), "aperio-llamacpp-provider-test-"));
function fixtureVisionRepo(repo) {
  const dir = join(FIXTURE_CACHE, "models--" + repo.replaceAll("/", "--"));
  const snap = join(dir, "snapshots", "abc");
  mkdirSync(join(dir, "refs"), { recursive: true });
  mkdirSync(snap, { recursive: true });
  writeFileSync(join(dir, "refs", "main"), "abc");
  // A weights file must exist too — findCachedGguf (the "is this cached at
  // all" check computeCapabilities gates on) filters for weight files and
  // explicitly excludes mmproj*.gguf, so an mmproj file alone never counts
  // as "cached".
  writeFileSync(join(snap, "model-Q4_K_M.gguf"), Buffer.alloc(16));
  writeFileSync(join(snap, "mmproj-BF16.gguf"), Buffer.alloc(16));
}

before(async () => {
  process.env.LLAMA_CACHE = FIXTURE_CACHE;
  fixtureVisionRepo("unsloth/Qwen3.5-9B-GGUF");
  const mod = await import("../../../lib/agent/providers/llamacpp.js");
  runLlamaCppLoop = mod.runLlamaCppLoop;
  warmLlamaCppCache = mod.warmLlamaCppCache;
});

after(() => { rmSync(FIXTURE_CACHE, { recursive: true, force: true }); });

function reset() {
  infoCalls = [];
  warnCalls = [];
  errorCalls = [];
}

// ─── Common helpers ────────────────────────────────────────────────────────

function makeEmittersend() {
  return mock.fn();
}

function baseCtx(model = "ggml-org/Qwen2.5-VL-7B-Instruct-GGUF", overrides = {}) {
  return {
    provider: {
      name: "llamacpp",
      model,
      llamacppBaseURL: "http://127.0.0.1:8080",
      baseURL: "http://127.0.0.1:8080/v1",
      contextWindow: 8192,
      vision: true,
    },
    callTool: mock.fn(),
    getSystemPrompt: () => "You are a helpful assistant.",
    getOpenAiTools: () => [],
    reasoningAdapter: {
      createState: () => ({}),
      processDelta: (delta, _state, emit) => {
        const text = delta?.content ?? "";
        return { contentToken: text };
      },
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

// =============================================================================
// test: health check failure
// =============================================================================
describe("runLlamaCppLoop — health check failure", () => {
  afterEach(() => {
    reset();
    mock.restoreAll();
    // Re-apply logger mocks after restoreAll
    mock.method(logger, "info",  (...args) => { infoCalls.push(args); });
    mock.method(logger, "warn",  (...args) => { warnCalls.push(args); });
    mock.method(logger, "error", (...args) => { errorCalls.push(args); });
  });

  test("returns health error when llama-server not available", async () => {
    // Override fetch to make the health check fail
    mock.method(globalThis, "fetch", async (url) => {
      if (String(url).includes("/health")) {
        throw new Error("Connection refused");
      }
      return { ok: true, status: 200, body: null, text: async () => "" };
    });

    const messages = [{ role: "user", content: "Hello" }];
    const emitter = { send: makeEmittersend() };
    const ctx = baseCtx("Qwen/Qwen2.5-3B-Instruct-GGUF:Q4_K_M");

    const result = await runLlamaCppLoop(messages, emitter, {}, undefined, () => {}, ctx);
    assert.ok(result.includes("llama.cpp engine is not running"));
  });

  test("Stop during the health probe ends the turn without an engine warning (F-R4-A17-1)", async () => {
    let controller = null;
    mock.method(globalThis, "fetch", async () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    });
    const emitter = { send: makeEmittersend() };
    const result = await runLlamaCppLoop([{ role: "user", content: "Hello" }], emitter, {}, () => controller, (c) => { controller = c; }, baseCtx("gemma4:e4b"));
    assert.equal(result, "");
    assert.equal(emitter.send.mock.calls.some(call => call.arguments[0].type === "token"), false);
    assert.equal(globalThis.fetch.mock.callCount(), 1);
  });

  test("a timed-out probe is reported as slow, not 'not running'", async () => {
    let probes = 0;
    mock.method(globalThis, "fetch", async (url) => {
      if (String(url).includes("/health")) {
        probes++;
        throw Object.assign(new Error("The operation timed out"), { name: "TimeoutError" });
      }
      return { ok: true, status: 200, body: null, text: async () => "" };
    });

    const result = await runLlamaCppLoop(
      [{ role: "user", content: "Hello" }], { send: makeEmittersend() }, {}, undefined, () => {}, baseCtx("gemma4:e4b"));

    assert.ok(!result.includes("not running"), "should not blame a missing server on a timeout");
    assert.match(result, /slow to respond/);
    assert.equal(probes, 2, "should retry once with a longer timeout before giving up");
  });

  const withEnv = async (vars, fn) => {
    const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    Object.assign(process.env, vars);
    try { return await fn(); }
    finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
  };

  test("a health timeout set after import is the one probed and reported", { timeout: 5000 }, () => withEnv({ LLAMACPP_HEALTH_TIMEOUT_MS: "1234" }, async () => {
    mock.method(globalThis, "fetch", async (url) => {
      if (String(url).includes("/health")) throw Object.assign(new Error("The operation timed out"), { name: "TimeoutError" });
      return { ok: true, status: 200, body: null, text: async () => "" };
    });
    const result = await runLlamaCppLoop(
      [{ role: "user", content: "Hello" }], { send: makeEmittersend() }, {}, undefined, () => {}, baseCtx("gemma4:e4b"));
    assert.match(result, /currently 1234ms/);
  }));

  test("a request timeout set after import ends a hung request at the new value", { timeout: 5000 }, () => withEnv({ LLAMACPP_FETCH_TIMEOUT_MS: "50" }, async () => {
    warnCalls = [];
    mock.method(globalThis, "fetch", async (url, init) => {
      if (String(url).includes("/health")) return { ok: true, status: 200 };
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "TimeoutError" }))));
    });
    await runLlamaCppLoop(
      [{ role: "user", content: "Hello" }], { send: makeEmittersend() }, {}, undefined, () => {}, baseCtx("gemma4:e4b"));
    assert.ok(warnCalls.some(([m]) => /timed out after 0\.05s/.test(String(m))), "should time out after the 50ms set after import");
  }));

  // Regression: the health probe is a one-time preflight, not a per-turn gate.
  // After a successful tool turn, a transient /health failure (e.g. server busy
  // serving a large model) must NOT abort the conversation with a bogus
  // "not running" message — we already know it's running.
  test("does not re-probe health after first contact; survives a transient /health blip", async () => {
    let healthProbes = 0;
    let chatCalls = 0;
    const TOOLS = [{ type: "function", function: { name: "db_schema" } }];
    const TOOL_SSE = [
      'data: {"choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"t1","function":{"name":"db_schema","arguments":"{}"}}]},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"input_tokens":10,"output_tokens":8}}\n\n',
      'data: [DONE]\n\n',
    ];
    mock.method(globalThis, "fetch", async (url) => {
      const tag = String(url);
      if (tag.includes("/health")) {
        healthProbes++;
        if (healthProbes > 1) throw new Error("Connection refused"); // transient blip on later turns
        return { ok: true, status: 200, text: async () => "" };
      }
      if (tag.includes("/chat/completions")) {
        chatCalls++;
        const chunks = chatCalls === 1 ? TOOL_SSE : [
          'data: {"choices":[{"index":0,"delta":{"content":"Final answer."},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":10,"output_tokens":3}}\n\n',
          'data: [DONE]\n\n',
        ];
        return { ok: true, status: 200, text: async () => "", body: sseStream(chunks) };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    });

    const ctx = baseCtx("gemma4:12b", {
      getOpenAiTools: () => TOOLS,
      callTool: mock.fn(async () => "ok"),
    });
    const result = await runLlamaCppLoop(
      [{ role: "user", content: "list tables" }], { send: makeEmittersend() }, {}, undefined, () => {}, ctx);

    assert.equal(healthProbes, 1, "health probe should run once as a preflight, not per turn");
    assert.equal(chatCalls, 2, "tool turn + final answer turn");
    assert.equal(result, "Final answer.");
  });

  test("projects a recall result into context pressure before the next model request", async () => {
    let chatCalls = 0;
    const observed = [];
    mock.method(globalThis, "fetch", async (url) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/chat/completions")) {
        chatCalls++;
        const chunks = chatCalls === 1 ? [
          'data: {"choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"r1","function":{"name":"recall","arguments":"{\\"query\\":\\"Nimbus\\"}"}}]},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"input_tokens":100,"output_tokens":8}}\n\n',
          'data: [DONE]\n\n',
        ] : [
          'data: {"choices":[{"index":0,"delta":{"content":"Grounded answer."},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":700,"output_tokens":3}}\n\n',
          'data: [DONE]\n\n',
        ];
        return { ok: true, status: 200, text: async () => "", body: sseStream(chunks) };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    });

    const ctx = baseCtx("gemma4:e4b", {
      callTool: mock.fn(async () => "Nimbus ".repeat(300)),
      prepareModelContext: mock.fn(async request => {
        observed.push(request.observedInputTokens);
        return {
          messages: request.messages,
          systemPrompt: "System prompt",
          tools: [{ name: "recall", description: "Recall", inputSchema: { type: "object" } }],
        };
      }),
    });

    const result = await runLlamaCppLoop(
      [{ role: "user", content: "Summarize Nimbus" }],
      { send: makeEmittersend() }, {}, undefined, () => {}, ctx,
    );

    assert.equal(result, "Grounded answer.");
    assert.equal(observed[0] > 0, true, "first request estimates its current messages");
    assert.ok(observed[1] > 100, "second request includes growth from the appended recall result");
  });

  test("does not re-probe on a subsequent user turn sharing one session state", async () => {
    let healthProbes = 0;
    mock.method(globalThis, "fetch", async (url) => {
      const tag = String(url);
      if (tag.includes("/health")) {
        healthProbes++;
        if (healthProbes > 1) throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
        return { ok: true, status: 200, text: async () => "" };
      }
      if (tag.includes("/chat/completions")) {
        return { ok: true, status: 200, text: async () => "", body: sseStream([
          'data: {"choices":[{"index":0,"delta":{"content":"Answer."},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":10,"output_tokens":2}}\n\n',
          'data: [DONE]\n\n',
        ]) };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    });

    // One ctx/state object reused across two turns, mirroring a live session.
    const ctx = baseCtx("phi4-mini:3.8b");
    const r1 = await runLlamaCppLoop(
      [{ role: "user", content: "good at tool calling?" }], { send: makeEmittersend() }, {}, undefined, () => {}, ctx);
    const r2 = await runLlamaCppLoop(
      [{ role: "user", content: "what happened?" }], { send: makeEmittersend() }, {}, undefined, () => {}, ctx);

    assert.equal(healthProbes, 1, "second turn must reuse the connected state, not re-probe");
    assert.equal(r1, "Answer.");
    assert.equal(r2, "Answer.", "turn 2 should answer, not report 'still loading'");
  });
});

// =============================================================================
// test: Stop/abort latch (F-R2-04)
// =============================================================================
describe("runLlamaCppLoop — Stop/abort latch (F-R2-04)", () => {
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

    const ctx = baseCtx("ggml-org/Qwen2.5-VL-7B-Instruct-GGUF", { prepareModelContext });
    const messages = [{ role: "user", content: "Hello" }];
    const emitter = { send: makeEmittersend() };

    const result = await runLlamaCppLoop(messages, emitter, {}, getAbort, setAbort, ctx);

    assert.equal(result, "");
    assert.equal(requestCount, 0, "must never open a fetch request (health probe or completion) once Stop was observed during context prep");
    const last = emitter.send.mock.calls[emitter.send.mock.calls.length - 1].arguments[0];
    assert.equal(last.type, "stream_end");
    assert.equal(last.text, "");
  });

  test("Stop during a tool ends the turn: no next tool, no next request (F-R4-A17-1)", () =>
    assertStopDuringToolEndsTurn(runLlamaCppLoop, (extra) => baseCtx(undefined, extra)));

  test("Stop during an answer ends the turn without an error (F-R4-A17-1)", () =>
    assertStopDuringAnswerEndsTurn(runLlamaCppLoop, (extra) => baseCtx(undefined, extra)));
});

// =============================================================================
// test: successful response
// =============================================================================
describe("runLlamaCppLoop — successful response", () => {
  afterEach(() => {
    reset();
  });

  test("returns model response text from SSE stream", async () => {
    let requestedModel;
    // Set up fetch mock
    mock.method(globalThis, "fetch", async (url, opts) => {
      const tag = String(url);
      if (tag.includes("/health")) {
        return { ok: true, status: 200, text: async () => "" };
      }
      if (tag.includes("/chat/completions")) {
        requestedModel = JSON.parse(opts.body).model;
        return {
          ok: true, status: 200,
          body: sseStream([
            'data: {"id":"c1","object":"chat.completion.chunk",'
            + '"choices":[{"index":0,"delta":{"role":"assistant","content":""}}],"usage":null}\n\n',
            'data: {"id":"c1","object":"chat.completion.chunk",'
            + '"choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}],"usage":null}\n\n',
            'data: {"id":"c1","object":"chat.completion.chunk",'
            + '"choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}],"usage":null}\n\n',
            'data: {"id":"c1","object":"chat.completion.chunk",'
            + '"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],'
            + '"usage":{"input_tokens":15,"output_tokens":6},"timings":{"predicted_per_second":22}}\n\n',
            'data: [DONE]\n\n',
          ]),
          text: async () => "",
        };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    });

    const messages = [{ role: "user", content: "Hello" }];
    const emitter = { send: makeEmittersend() };
    const ctx = baseCtx("ggml-org/Qwen2.5-VL-7B-Instruct-GGUF");
    ctx.provider.requestModel = "aperio-main";

    const result = await runLlamaCppLoop(messages, emitter, {}, undefined, () => {}, ctx);
    assert.equal(result, "Hello world");
    assert.equal(requestedModel, "aperio-main");

    // Phase 5: llama-server's real timings ride along on the usage object
    // (not just a debug log line) and survive on ctx.state past this turn.
    const streamEnd = emitter.send.mock.calls.map(c => c.arguments[0]).find(m => m.type === "stream_end" && m.usage?.timings);
    assert.ok(streamEnd, "expected a stream_end carrying usage.timings");
    assert.equal(streamEnd.usage.timings.predicted_per_second, 22);
    assert.equal(ctx.state.lastTimings?.predicted_per_second, 22);
  });

  test("carries one successful wiki_write into a guided final-response request", async () => {
    const bodies = [];
    let chatCalls = 0;
    mock.method(globalThis, "fetch", async (url, opts) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/chat/completions")) {
        bodies.push(JSON.parse(opts.body));
        chatCalls++;
        const chunks = chatCalls === 1 ? [
          'data: {"choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"w1","function":{"name":"wiki_write","arguments":"{\\"slug\\":\\"nimbus\\",\\"title\\":\\"Nimbus\\",\\"body_md\\":\\"Grounded.\\"}"}}]},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"input_tokens":100,"output_tokens":20}}\n\n',
          "data: [DONE]\n\n",
        ] : [
          'data: {"choices":[{"index":0,"delta":{"content":"Created the Nimbus article."},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":150,"output_tokens":6}}\n\n',
          "data: [DONE]\n\n",
        ];
        return { ok: true, status: 200, text: async () => "", body: sseStream(chunks) };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    });
    const callTool = mock.fn(async () => "✅ Wiki article created.");
    const tools = [{ type: "function", function: { name: "wiki_write", parameters: {} } }];

    const result = await runLlamaCppLoop(
      [{ role: "user", content: "Write a wiki article about Nimbus" }],
      { send: makeEmittersend() }, {}, undefined, () => {},
      baseCtx("gemma4:e4b", { callTool, getOpenAiTools: () => tools }),
    );

    assert.equal(result, "Created the Nimbus article.");
    assert.equal(callTool.mock.callCount(), 1, "the successful mutation executes once");
    assert.equal(chatCalls, 2, "one mutation request and one final-response request");
    assert.equal(bodies[1].messages.at(-1).role, "user", "the hint is a trailing user message");
    assert.match(bodies[1].messages.at(-1).content, /do not call `wiki_write` again/i);
    assert.equal(bodies[1].messages[0].content, bodies[0].messages[0].content, "the system prompt keeps its bytes");
  });

  // Regression for the 24 GB tier-exam failure (#282): matched skills inflate
  // the prompt past the served window; schema capping alone could not close
  // the gap and the request was sent anyway, so llama.cpp answered 400
  // exceed_context_size_error. The preflight must fall back to the skill-free
  // variant instead of sending a request it knows is doomed. Since the
  // round-6 KV-reuse fix skills live in the system prompt, so the fallback
  // swaps the system prompt rather than re-splicing the message array.
  test("preflight falls back to the skill-free system prompt when over budget", async () => {
    const bodies = [];
    mock.method(globalThis, "fetch", async (url, opts) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/chat/completions")) {
        bodies.push(JSON.parse(opts.body));
        return {
          ok: true, status: 200, text: async () => "",
          body: sseStream([
            'data: {"choices":[{"index":0,"delta":{"content":"Done."},"finish_reason":null}]}\n\n',
            'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":100,"output_tokens":2}}\n\n',
            "data: [DONE]\n\n",
          ]),
        };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    });

    // Bloated system prompt: far past 90% of the 8192-token window. The
    // skill-free system prompt fits.
    const skillBloat = "skill guidance filler ".repeat(4000);
    const prepareModelContext = async () => ({
      messages: [{ role: "user", content: "Run the syntax check" }],
      systemPrompt: `You are a helpful assistant.\n\n${skillBloat}`,
      systemPromptNoSkills: "You are a helpful assistant.",
      tools: [],
    });

    const result = await runLlamaCppLoop(
      [{ role: "user", content: "Run the syntax check" }],
      { send: makeEmittersend() }, {}, undefined, () => {},
      baseCtx("gemma4:e4b", { prepareModelContext }),
    );

    assert.equal(result, "Done.");
    assert.equal(bodies.length, 1);
    assert.doesNotMatch(bodies[0].messages[0].content, /skill guidance filler/,
      "the request must carry the skill-free system prompt");
    assert.ok(infoCalls.some(c => /dropped skill prompts/.test(String(c[0]))),
      "the fallback is logged");
  });

  test("returns error when API returns non-200", async () => {
    mock.method(globalThis, "fetch", async (url) => {
      const tag = String(url);
      if (tag.includes("/health")) {
        return { ok: true, status: 200, text: async () => "" };
      }
      return {
        ok: false, status: 400,
        text: async () => JSON.stringify({ error: { message: "Invalid model" } }),
      };
    });

    const messages = [{ role: "user", content: "Hello" }];
    const emitter = { send: makeEmittersend() };
    const ctx = baseCtx("ggml-org/Qwen2.5-VL-7B-Instruct-GGUF");

    const result = await runLlamaCppLoop(messages, emitter, {}, undefined, () => {}, ctx);
    assert.ok(result.includes("Invalid model"));
  });

  test("retries the real model id when an older router does not know aperio-main", async () => {
    const requested = [];
    mock.method(globalThis, "fetch", async (url, opts) => {
      if (String(url).includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (String(url).endsWith("/models")) return { ok: true, json: async () => ({ data: [{ id: "unsloth/Qwen3.5-9B-GGUF:Q4_K_M", meta: { n_ctx: 16384 } }] }) };
      const model = JSON.parse(opts.body).model;
      requested.push(model);
      if (model === "aperio-main") return {
        ok: false, status: 400,
        text: async () => JSON.stringify({ error: { message: "model 'aperio-main' not found" } }),
      };
      return {
        ok: true, status: 200,
        body: sseStream([
          'data: {"choices":[{"delta":{"content":"fallback works"}}]}\n\n',
          'data: [DONE]\n\n',
        ]),
      };
    });
    const ctx = baseCtx("unsloth/Qwen3.5-9B-GGUF:Q4_K_M");
    ctx.provider.requestModel = "aperio-main";
    const result = await runLlamaCppLoop([{ role: "user", content: "Hello" }], { send: makeEmittersend() }, {}, undefined, () => {}, ctx);
    assert.equal(result, "fallback works");
    assert.deepEqual(requested, ["aperio-main", "unsloth/Qwen3.5-9B-GGUF:Q4_K_M"]);
    assert.equal(ctx.provider.contextWindow, 15073);
  });

  test("returns the VLM answer directly for a standalone image request", async () => {
    mock.method(globalThis, "fetch", async () => {
      assert.fail("the main model API must not be called for a standalone visual answer");
    });
    const messages = [{ role: "user", content: [
      { type: "text", text: "Describe this image" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "pixels" } },
    ]}];
    const emitter = { send: makeEmittersend() };
    const callTool = mock.fn(async (name, input) => {
      assert.equal(name, "describe_image");
      assert.match(input.prompt, /Describe this image/);
      return "A red bicycle beside a brick wall.";
    });

    const result = await runLlamaCppLoop(
      messages, emitter, {}, undefined, () => {},
      baseCtx("qwen2.5:3b", { callTool }),
    );

    assert.equal(result, "A red bicycle beside a brick wall.");
    assert.equal(messages.at(-1).role, "assistant");
    assert.equal(messages.at(-1).content[0].text, result);
    assert.ok(emitter.send.mock.calls.some(c => c.arguments[0]?.type === "stream_end"));
  });

  test("passes VLM evidence to the tool-capable main model for action requests", async () => {
    let requestBody;
    mock.method(globalThis, "fetch", async (url, opts) => {
      const tag = String(url);
      if (tag.includes("/health")) {
        return { ok: true, status: 200, text: async () => "" };
      }
      requestBody = JSON.parse(opts.body);
      return {
        ok: true, status: 200, text: async () => "",
        body: sseStream([
          'data: {"choices":[{"index":0,"delta":{"content":"I found two matching documents."},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":10,"output_tokens":4}}\n\n',
          "data: [DONE]\n\n",
        ]),
      };
    });
    const tools = [{ type: "function", function: { name: "doc_search", parameters: {} } }];
    const messages = [{ role: "user", content: [
      { type: "text", text: "Read this image and find similar documents in my indexed files" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "pixels" } },
    ]}];
    const callTool = mock.fn(async () => "Invoice field: Customer ID 42");

    const result = await runLlamaCppLoop(
      messages, { send: makeEmittersend() }, {}, undefined, () => {},
      baseCtx("qwen2.5:3b", {
        callTool,
        getOpenAiTools: () => tools,
      }),
    );

    assert.equal(result, "I found two matching documents.");
    assert.deepEqual(requestBody.tools, tools);
    const wireText = requestBody.messages.map(m =>
      typeof m.content === "string" ? m.content : JSON.stringify(m.content)
    ).join("\n");
    assert.match(wireText, /Customer ID 42/);
    assert.doesNotMatch(wireText, /data:image\/png;base64,pixels/);
  });

  test("sends images directly to a native-vision main model without using the omitted VLM bridge", async () => {
    let requestBody;
    mock.method(globalThis, "fetch", async (url, opts) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      requestBody = JSON.parse(opts.body);
      return {
        ok: true, status: 200, text: async () => "",
        body: sseStream([
          'data: {"choices":[{"index":0,"delta":{"content":"The main vision model saw it."},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":10,"output_tokens":7}}\n\n',
          "data: [DONE]\n\n",
        ]),
      };
    });
    const callTool = mock.fn(async () => assert.fail("native vision should not call the VLM bridge"));
    const result = await runLlamaCppLoop(
      [{ role: "user", content: [
        { type: "text", text: "Describe this image" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "pixels" } },
      ]}],
      { send: makeEmittersend() }, {}, undefined, () => {},
      baseCtx("unsloth/Qwen3.5-9B-GGUF:Q4_K_M", { callTool }),
    );

    assert.equal(result, "The main vision model saw it.");
    const wireContent = requestBody.messages.at(-1).content;
    assert.ok(wireContent.some(b => b.type === "image_url"), "the raw image should reach the native-vision model");
    assert.equal(wireContent.find(b => b.type === "image_url").image_url.url, "data:image/png;base64,pixels");
  });

  test("routes a raw image straight to aperio-main during a cold native-vision download (disk lags the boot-time Hub check)", async () => {
    // buildModelsPreset() resolves vision via the async, Hub-aware
    // modelCapabilities() and can already omit aperio-vlm for an uncached
    // native-vision model on Hub metadata alone — before the weights/
    // projector finish downloading and this turn's disk-only sync check
    // agrees. "unsloth/Cold-Vision-GGUF" has no cache fixture, so
    // modelCapabilitiesSync reports vision:false; the router is nonetheless
    // already committed to a main-only preset (aperio-main, no aperio-vlm).
    let requestBody;
    mock.method(globalThis, "fetch", async (url, opts) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/v1/models")) {
        return { ok: true, status: 200, text: async () => "", json: async () => ({ data: [{ id: "aperio-main" }] }) };
      }
      requestBody = JSON.parse(opts.body);
      return {
        ok: true, status: 200, text: async () => "",
        body: sseStream([
          'data: {"choices":[{"index":0,"delta":{"content":"Still downloading, but I can see it."},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":10,"output_tokens":7}}\n\n',
          "data: [DONE]\n\n",
        ]),
      };
    });
    const callTool = mock.fn(async () => assert.fail("a cold native-vision main model must not fall back to the VLM bridge"));
    const result = await runLlamaCppLoop(
      [{ role: "user", content: [
        { type: "text", text: "Describe this image" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "pixels" } },
      ]}],
      { send: makeEmittersend() }, {}, undefined, () => {},
      baseCtx("unsloth/Cold-Vision-GGUF:Q4_K_M", { callTool }),
    );

    assert.equal(result, "Still downloading, but I can see it.");
    const wireContent = requestBody.messages.at(-1).content;
    assert.ok(wireContent.some(b => b.type === "image_url"), "the raw image should still reach aperio-main");
  });

  test("bridges images for a tool-capable but non-vision model instead of sending raw pixels", async () => {
    // Every model gets tools now (no more capability allowlist), but a model
    // with no cached mmproj (e.g. Ornith, gpt-oss) must still go through the
    // VLM bridge: raw pixels on its main request make llama-server 500 with
    // "image input is not supported". A standalone "describe" request is
    // answered by the VLM directly, so no /chat/completions call happens at
    // all. "qwen3:32b" has no "/", so it resolves blind with no fixture.
    let chatCalls = 0;
    mock.method(globalThis, "fetch", async (url) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      // The main model is genuinely blind (no cached mmproj) — the live
      // router check that guards against a cold-download race must see the
      // bridge alias still present, so it defers to the disk-only verdict
      // and this turn still goes through describe_image below.
      if (tag.includes("/v1/models")) {
        return { ok: true, status: 200, text: async () => "", json: async () => ({ data: [{ id: "aperio-vlm" }] }) };
      }
      chatCalls++;
      assert.fail("a blind model must never receive the raw image request");
    });
    const callTool = mock.fn(async (name) => {
      assert.equal(name, "describe_image");
      return "A futuristic city with flying saucers.";
    });
    const result = await runLlamaCppLoop(
      [{ role: "user", content: [
        { type: "text", text: "Describe this image" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "pixels" } },
      ]}],
      { send: makeEmittersend() }, {}, undefined, () => {},
      baseCtx("qwen3:32b", { callTool }),
    );

    assert.equal(result, "A futuristic city with flying saucers.");
    assert.equal(callTool.mock.callCount(), 1);
    assert.equal(chatCalls, 0);
  });

  test("with VISION_PROVIDER=cloud a main-only server does not mean the main model can see", async () => {
    const before = process.env.VISION_PROVIDER;
    process.env.VISION_PROVIDER = "cloud";
    try {
      mock.method(globalThis, "fetch", async (url) => {
        const tag = String(url);
        if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
        if (tag.includes("/v1/models")) {
          return { ok: true, status: 200, text: async () => "", json: async () => ({ data: [{ id: "aperio-main" }] }) };
        }
        assert.fail("a blind model must never receive the raw image request");
      });
      const callTool = mock.fn(async () => "A red bicycle.");
      const result = await runLlamaCppLoop(
        [{ role: "user", content: [
          { type: "text", text: "Describe this image" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: "pixels" } },
        ]}],
        { send: makeEmittersend() }, {}, undefined, () => {},
        baseCtx("qwen3:32b", { callTool }),
      );
      assert.equal(result, "A red bicycle.");
      assert.equal(callTool.mock.callCount(), 1);
    } finally {
      if (before === undefined) delete process.env.VISION_PROVIDER;
      else process.env.VISION_PROVIDER = before;
    }
  });

});

// =============================================================================
// test: empty-completion retry
// =============================================================================
describe("runLlamaCppLoop — empty-completion retry", () => {
  afterEach(() => { reset(); });

  const EMPTY_SSE = [
    'data: {"choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":"stop"}],'
    + '"usage":{"input_tokens":10,"output_tokens":5}}\n\n',
    'data: [DONE]\n\n',
  ];

  test("retries once with thinking suppressed when the model returns empty", async () => {
    let chatCalls = 0;
    const bodies = [];
    mock.method(globalThis, "fetch", async (url, opts) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/chat/completions")) {
        bodies.push(JSON.parse(opts.body));
        chatCalls++;
        const chunks = chatCalls === 1 ? EMPTY_SSE : [
          'data: {"choices":[{"index":0,"delta":{"content":"Recovered"},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":10,"output_tokens":2}}\n\n',
          'data: [DONE]\n\n',
        ];
        return { ok: true, status: 200, text: async () => "", body: sseStream(chunks) };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    });

    const result = await runLlamaCppLoop(
      [{ role: "user", content: "Make a doc" }], { send: makeEmittersend() }, {}, undefined, () => {}, baseCtx("gemma4:12b"));

    assert.equal(chatCalls, 2, "should have retried exactly once");
    assert.equal(result, "Recovered");
    assert.equal(bodies[0].chat_template_kwargs, undefined, "first attempt keeps thinking");
    assert.equal(bodies[0].thinking_budget_tokens, undefined);
    assert.equal(bodies[1].thinking_budget_tokens, 0, "retry suppresses thinking with a zero budget");
    assert.equal(bodies[1].chat_template_kwargs, undefined, "the retry keeps the template flags, so the prompt start does not change");
  });

  test("LLAMACPP_THINKING=off suppresses thinking on the first request too", async () => {
    const bodies = [];
    mock.method(globalThis, "fetch", async (url, opts) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/chat/completions")) {
        bodies.push(JSON.parse(opts.body));
        return { ok: true, status: 200, text: async () => "", body: sseStream([
          'data: {"choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":10,"output_tokens":1}}\n\n',
          'data: [DONE]\n\n',
        ]) };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    });
    const prev = process.env.LLAMACPP_THINKING;
    process.env.LLAMACPP_THINKING = "off";
    try {
      const result = await runLlamaCppLoop(
        [{ role: "user", content: "hello" }], { send: makeEmittersend() }, {}, undefined, () => {}, baseCtx("gemma4:12b"));
      assert.equal(result, "Hi");
    } finally {
      if (prev === undefined) delete process.env.LLAMACPP_THINKING; else process.env.LLAMACPP_THINKING = prev;
    }
    assert.equal(bodies.length, 1);
    assert.deepEqual(bodies[0].chat_template_kwargs, { enable_thinking: false });
  });

  test("gives up after one retry and returns the no-response fallback", async () => {
    let chatCalls = 0;
    mock.method(globalThis, "fetch", async (url) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/chat/completions")) { chatCalls++; return { ok: true, status: 200, text: async () => "", body: sseStream(EMPTY_SSE) }; }
      return { ok: false, status: 404, text: async () => "Not found" };
    });

    const result = await runLlamaCppLoop(
      [{ role: "user", content: "Make a doc" }], { send: makeEmittersend() }, {}, undefined, () => {}, baseCtx("gemma4:12b"));

    assert.equal(chatCalls, 2, "one original + one retry, then give up");
    assert.match(result, /no response/i);
  });
});

// =============================================================================
// test: tool-call leakage retry
// =============================================================================
describe("runLlamaCppLoop — tool-call leakage", () => {
  afterEach(() => { reset(); });

  // Model printed a tool call as plain text instead of issuing a real one.
  const LEAK_SSE = [
    'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":""}}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{"content":"<execute_tool>\\ncall(recall, query=\\"exam\\")\\n</execute_tool>"},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":10,"output_tokens":8}}\n\n',
    'data: [DONE]\n\n',
  ];

  test("retracts, retries once with a nudge, then renders the recovered answer", async () => {
    let chatCalls = 0;
    const bodies = [];
    mock.method(globalThis, "fetch", async (url, opts) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/chat/completions")) {
        bodies.push(JSON.parse(opts.body));
        chatCalls++;
        const chunks = chatCalls === 1 ? LEAK_SSE : [
          'data: {"choices":[{"index":0,"delta":{"content":"Here is what I found."},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":10,"output_tokens":4}}\n\n',
          'data: [DONE]\n\n',
        ];
        return { ok: true, status: 200, text: async () => "", body: sseStream(chunks) };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    });

    const emitter = { send: makeEmittersend() };
    const result = await runLlamaCppLoop(
      [{ role: "user", content: "check your memories for exam" }], emitter, {}, undefined, () => {}, baseCtx("gemma4:e4b"));

    assert.equal(chatCalls, 2, "should retry exactly once");
    assert.equal(result, "Here is what I found.");
    // The leaked text was wiped before the user saw it.
    assert.ok(emitter.send.mock.calls.some(c => c.arguments[0]?.type === "retract"), "should retract leaked text");
    assert.equal(bodies[1].messages.at(-1).role, "user", "the hint is a trailing user message");
    assert.match(bodies[1].messages.at(-1).content, /printed a tool call as plain text/i);
    assert.equal(bodies[1].messages[0].content, bodies[0].messages[0].content, "the system prompt keeps its bytes");
  });

  test("surfaces an honest error when leakage persists after the retry", async () => {
    let chatCalls = 0;
    mock.method(globalThis, "fetch", async (url) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/chat/completions")) { chatCalls++; return { ok: true, status: 200, text: async () => "", body: sseStream(LEAK_SSE) }; }
      return { ok: false, status: 404, text: async () => "Not found" };
    });

    const result = await runLlamaCppLoop(
      [{ role: "user", content: "check your memories for exam" }], { send: makeEmittersend() }, {}, undefined, () => {}, baseCtx("gemma4:e4b"));

    assert.equal(chatCalls, 2, "one original + one retry, then give up");
    assert.match(result, /couldn't issue the call correctly/i);
  });
});

// =============================================================================
// test: system-prompt echo retry
// =============================================================================
describe("runLlamaCppLoop — system-prompt echo", () => {
  afterEach(() => { reset(); });

  const SYSTEM_PROMPT = [
    "Aperio is a co-pilot: an accurate, honest, and direct thinking partner",
    "for the user it supports. Its job is to help them move faster, think",
    "sharper, and build better — by being genuinely useful, not by agreeing",
    "or filling silence. Think with the user, not for them.",
  ].join(" ");

  function echoSSE(text) {
    return [
      `data: {"choices":[{"index":0,"delta":{"role":"assistant","content":""}}]}\n\n`,
      `data: {"choices":[{"index":0,"delta":{"content":${JSON.stringify(text)}},"finish_reason":null}]}\n\n`,
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":10,"output_tokens":8}}\n\n',
      'data: [DONE]\n\n',
    ];
  }

  test("retracts a verbatim system-prompt recitation, retries once, then renders the real answer", async () => {
    let chatCalls = 0;
    const bodies = [];
    mock.method(globalThis, "fetch", async (url, opts) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/chat/completions")) {
        bodies.push(JSON.parse(opts.body));
        chatCalls++;
        const chunks = chatCalls === 1 ? echoSSE(SYSTEM_PROMPT.repeat(2)) : [
          'data: {"choices":[{"index":0,"delta":{"content":"Issue #229 asks each model to sign a comment."},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":10,"output_tokens":4}}\n\n',
          'data: [DONE]\n\n',
        ];
        return { ok: true, status: 200, text: async () => "", body: sseStream(chunks) };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    });

    const emitter = { send: makeEmittersend() };
    const result = await runLlamaCppLoop(
      [{ role: "user", content: "take a look of GitHub issue #229" }], emitter, {}, undefined, () => {},
      baseCtx("gemma4:e4b", { getSystemPrompt: () => SYSTEM_PROMPT }));

    assert.equal(chatCalls, 2, "should retry exactly once");
    assert.equal(result, "Issue #229 asks each model to sign a comment.");
    assert.ok(emitter.send.mock.calls.some(c => c.arguments[0]?.type === "retract"), "should retract the echoed prompt");
    assert.equal(bodies[1].messages.at(-1).role, "user", "the hint is a trailing user message");
    assert.match(bodies[1].messages.at(-1).content, /repeated your own system instructions/i);
    assert.equal(bodies[1].messages[0].content, bodies[0].messages[0].content, "the system prompt keeps its bytes");
  });

  test("surfaces an honest error when the echo persists after the retry", async () => {
    let chatCalls = 0;
    mock.method(globalThis, "fetch", async (url) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/chat/completions")) { chatCalls++; return { ok: true, status: 200, text: async () => "", body: sseStream(echoSSE(SYSTEM_PROMPT.repeat(2))) }; }
      return { ok: false, status: 404, text: async () => "Not found" };
    });

    const result = await runLlamaCppLoop(
      [{ role: "user", content: "take a look of GitHub issue #229" }], { send: makeEmittersend() }, {}, undefined, () => {},
      baseCtx("gemma4:e4b", { getSystemPrompt: () => SYSTEM_PROMPT }));

    assert.equal(chatCalls, 2, "one original + one retry, then give up");
    assert.match(result, /couldn't issue the call correctly/i);
  });
});

// =============================================================================
// test: corrupted native tool-call name recovery
// =============================================================================
describe("runLlamaCppLoop — corrupted tool name", () => {
  afterEach(() => { reset(); });

  const TOOLS = [{ type: "function", function: { name: "db_schema" } }];

  // gemma wrapped its call in hallucinated channel markup; llama.cpp dumped the
  // raw text into function.name. The real tool ("db_schema") is still embedded.
  const CORRUPT_TC_SSE = [
    'data: {"choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"t1","function":{"name":"thought <|channel>thought <channel|><|tool_call>call:db_schema","arguments":"{\\"connection\\":\\"aperio\\"}"}}]},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"input_tokens":10,"output_tokens":8}}\n\n',
    'data: [DONE]\n\n',
  ];

  test("recovers the embedded tool name and dispatches the real tool", async () => {
    const calledNames = [];
    mock.method(globalThis, "fetch", async (url) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/chat/completions")) return { ok: true, status: 200, text: async () => "", body: sseStream(CORRUPT_TC_SSE) };
      return { ok: false, status: 404, text: async () => "Not found" };
    });

    const ctx = baseCtx("gemma4:12b", {
      getOpenAiTools: () => TOOLS,
      callTool: mock.fn(async (name) => { calledNames.push(name); return "ok"; }),
    });
    // One turn issues the (recovered) tool call; stop the loop after by aborting.
    let turns = 0;
    const getAbort = () => ({ signal: { aborted: turns++ > 0 } });

    await runLlamaCppLoop(
      [{ role: "user", content: "list tables" }], { send: makeEmittersend() }, {}, getAbort, () => {}, ctx);

    assert.deepEqual(calledNames, ["db_schema"], "should dispatch the recovered tool name");
    assert.ok(warnCalls.some(c => /recovered corrupted tool name/i.test(String(c[0]))), "should log the recovery");
  });

  test("treats an unrecoverable corrupted name as a leak (retract + honest error)", async () => {
    const BAD_SSE = [
      'data: {"choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"t1","function":{"name":"<|tool_call>call:totally_made_up","arguments":"{}"}}]},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"input_tokens":10,"output_tokens":8}}\n\n',
      'data: [DONE]\n\n',
    ];
    let chatCalls = 0;
    mock.method(globalThis, "fetch", async (url) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/chat/completions")) { chatCalls++; return { ok: true, status: 200, text: async () => "", body: sseStream(BAD_SSE) }; }
      return { ok: false, status: 404, text: async () => "Not found" };
    });

    const emitter = { send: makeEmittersend() };
    const result = await runLlamaCppLoop(
      [{ role: "user", content: "list tables" }], emitter, {}, undefined, () => {}, baseCtx("gemma4:12b", { getOpenAiTools: () => TOOLS }));

    assert.equal(chatCalls, 2, "one original + one retry, then give up");
    assert.ok(emitter.send.mock.calls.some(c => c.arguments[0]?.type === "retract"), "should retract the bad call");
    assert.match(result, /couldn't issue the call correctly/i);
  });
});

// =============================================================================
// test: warmLlamaCppCache (prompt-cache hygiene, WS2)
// =============================================================================
describe("warmLlamaCppCache", () => {
  afterEach(() => {
    reset();
    mock.restoreAll();
    mock.method(logger, "info",  (...args) => { infoCalls.push(args); });
    mock.method(logger, "warn",  (...args) => { warnCalls.push(args); });
    mock.method(logger, "error", (...args) => { errorCalls.push(args); });
  });

  const provider = () => baseCtx("qwen2.5-coder:7b").provider;

  test("without a tool layout: max_tokens 1, no tools, thinking as configured, carrying the given system prompt", async () => {
    let capturedBody = null;
    mock.method(globalThis, "fetch", async (url, opts) => {
      capturedBody = JSON.parse(opts.body);
      return { ok: true, status: 200, text: async () => "" };
    });

    await warmLlamaCppCache(provider(), "SYSTEM PROMPT TEXT", () => null, () => {});

    assert.equal(capturedBody.max_tokens, 1);
    assert.equal(capturedBody.chat_template_kwargs, undefined, "thinking is not forced off: the first real request keeps it on");
    assert.equal(capturedBody.tools, undefined);
    assert.equal(capturedBody.messages[0].role, "system");
    assert.equal(capturedBody.messages[0].content, "SYSTEM PROMPT TEXT");
  });

  test("with a tool layout: sends the base tools and the same aperio_tools a first real request sends", async () => {
    let capturedBody = null;
    mock.method(globalThis, "fetch", async (url, opts) => {
      capturedBody = JSON.parse(opts.body);
      return { ok: true, status: 200, text: async () => "" };
    });
    const base = [{ type: "function", function: { name: "recall", description: "Search memories.", parameters: { type: "object", properties: {} } } }];

    await warmLlamaCppCache(provider(), "sys", () => null, () => {}, { base, late: [] });

    assert.deepEqual(capturedBody.tools, base);
    assert.deepEqual(capturedBody.chat_template_kwargs, { aperio_tools: { base, late: [] } });
  });

  test("registers its controller via setAbort", async () => {
    let registered = null;
    mock.method(globalThis, "fetch", async () => ({ ok: true, status: 200, text: async () => "" }));

    await warmLlamaCppCache(provider(), "sys", () => null, (c) => { registered = c; });

    assert.ok(registered instanceof AbortController, "setAbort must receive the request's AbortController");
  });

  test("a network failure is swallowed — never throws, logs a warning", async () => {
    mock.method(globalThis, "fetch", async () => { throw new Error("Connection refused"); });

    await assert.doesNotReject(() => warmLlamaCppCache(provider(), "sys", () => null, () => {}));
    assert.equal(warnCalls.length, 1);
  });

  test("an aborted warm-up is swallowed silently — no warning logged", async () => {
    mock.method(globalThis, "fetch", async () => { throw Object.assign(new Error("aborted"), { name: "AbortError" }); });

    await assert.doesNotReject(() => warmLlamaCppCache(provider(), "sys", () => null, () => {}));
    assert.equal(warnCalls.length, 0, "an intentional abort is not a failure worth logging");
  });
});

// =============================================================================
// test: thinking-token attribution
// =============================================================================
describe("estimateThinkingTokens", () => {
  test("attributes all tokens to thinking when the answer is empty", () => {
    // The gemma failure case: model produced only reasoning, no answer text.
    assert.equal(estimateThinkingTokens(1522, 6000, 0), 1522);
  });

  test("splits the total by text length between thinking and answer", () => {
    // 75% reasoning chars → ~75% of the tokens counted as thinking.
    assert.equal(estimateThinkingTokens(1000, 750, 250), 750);
  });

  test("attributes nothing to thinking when there is no reasoning", () => {
    assert.equal(estimateThinkingTokens(500, 0, 500), 0);
  });

  test("falls back to a char-based estimate when the total is unknown", () => {
    assert.equal(estimateThinkingTokens(0, 40, 0), 14);
  });
});

// =============================================================================
// test: tool-repeat breaker
//
// The dedup cache (findPriorToolResult) stops an identical in-turn call from
// being RE-EXECUTED, but nothing stopped the model from re-ISSUING it, and this
// loop is `while (true)` with no step cap. Ornith-1.0-9B-MTP issued
// `doc_manifest` 188 times in one turn (2026-08-18) — every repeat correctly
// served from the cache — until the 600 s timeout killed the turn with no
// answer. The breaker takes the tools off the request for one pass and forces
// an answer.
// =============================================================================
describe("runLlamaCppLoop — tool-repeat breaker", () => {
  afterEach(() => {
    reset();
  });

  // Streams one and the same tool call every time, the way the recorded loop did.
  const repeatChunks = n => [
    `data: {"choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"m${n}","function":{"name":"doc_manifest","arguments":"{}"}}]},"finish_reason":null}]}\n\n`,
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"input_tokens":100,"output_tokens":20}}\n\n',
    "data: [DONE]\n\n",
  ];
  const answerChunks = [
    'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"There are 9 documents."},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":120,"output_tokens":8}}\n\n',
    "data: [DONE]\n\n",
  ];

  test("a model repeating one call is stripped of its tools and made to answer", async () => {
    const bodies = [];
    let chatCalls = 0;
    mock.method(globalThis, "fetch", async (url, opts) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/chat/completions")) {
        bodies.push(JSON.parse(opts.body));
        chatCalls++;
        // Without the breaker this scripted model never stops calling the tool.
        // The guard rail on the test itself: fail loudly instead of hanging.
        assert.ok(chatCalls <= 6, "the loop did not break — the model was still being asked for tool calls");
        const body = JSON.parse(opts.body);
        // Once the tools are gone the scripted model complies and answers.
        return { ok: true, status: 200, body: sseStream(body.tools ? repeatChunks(chatCalls) : answerChunks), text: async () => "" };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    });

    const messages = [{ role: "user", content: "How many documents are there?" }];
    const emitter = { send: makeEmittersend() };
    // Not baseCtx()'s default: that model is the VLM sidecar, which is served
    // without tool schemas, so the request bodies would carry no `tools` at all.
    const ctx = baseCtx("Qwen/Qwen2.5-3B-Instruct-GGUF:Q4_K_M");
    ctx.getOpenAiTools = () => [{ type: "function", function: { name: "doc_manifest", description: "", parameters: { type: "object", properties: {} } } }];
    ctx.callTool = mock.fn(async () => "9 documents");

    const result = await runLlamaCppLoop(messages, emitter, {}, undefined, () => {}, ctx);

    assert.equal(result, "There are 9 documents.", "the turn ends with a real answer, not a timeout");
    assert.equal(chatCalls, 4, "three repeats, then exactly one tool-free pass");
    assert.ok(bodies.slice(0, 3).every(b => Array.isArray(b.tools)), "tools are offered while the model is still making progress");
    assert.equal(bodies[3].tools, undefined, "the forced pass carries no tool schemas at all");
    assert.equal(bodies[3].messages.at(-1).role, "user", "the hint is a trailing user message");
    assert.match(bodies[3].messages.at(-1).content, /No tools are available for this reply/);
    assert.equal(bodies[3].messages[0].content, bodies[0].messages[0].content, "the system prompt keeps its bytes");
    // The tool itself runs once; repeats 2 and 3 come from the dedup cache.
    assert.equal(ctx.callTool.mock.calls.length, 1);
    const broke = emitter.send.mock.calls.map(c => c.arguments[0]).find(m => m.type === "tool_repeat_break");
    assert.ok(broke, "the break is observable to the UI");
    assert.equal(broke.repeats, 3);
  });

  test("a model making real progress keeps its tools", async () => {
    const bodies = [];
    let chatCalls = 0;
    mock.method(globalThis, "fetch", async (url, opts) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/chat/completions")) {
        bodies.push(JSON.parse(opts.body));
        chatCalls++;
        if (chatCalls > 3) return { ok: true, status: 200, body: sseStream(answerChunks), text: async () => "" };
        // Same tool, different arguments each time — progress, not a loop.
        return {
          ok: true, status: 200,
          body: sseStream([
            `data: {"choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"m${chatCalls}","function":{"name":"doc_manifest","arguments":"{\\"period\\":\\"2026-0${chatCalls}\\"}"}}]},"finish_reason":null}]}\n\n`,
            'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"input_tokens":100,"output_tokens":20}}\n\n',
            "data: [DONE]\n\n",
          ]),
          text: async () => "",
        };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    });

    const messages = [{ role: "user", content: "Summarize each month." }];
    const emitter = { send: makeEmittersend() };
    const ctx = baseCtx("Qwen/Qwen2.5-3B-Instruct-GGUF:Q4_K_M");
    ctx.getOpenAiTools = () => [{ type: "function", function: { name: "doc_manifest", description: "", parameters: { type: "object", properties: {} } } }];
    ctx.callTool = mock.fn(async () => "9 documents");

    const result = await runLlamaCppLoop(messages, emitter, {}, undefined, () => {}, ctx);

    assert.equal(result, "There are 9 documents.");
    assert.equal(ctx.callTool.mock.calls.length, 3, "every distinct call really runs");
    assert.ok(bodies.every(b => Array.isArray(b.tools)), "the breaker must not fire on legitimate work");
    assert.equal(emitter.send.mock.calls.map(c => c.arguments[0]).filter(m => m.type === "tool_repeat_break").length, 0);
  });
});

// =============================================================================
// test: per-turn tool-step cap (APERIO_TURN_MAX_TOOL_STEPS)
//
// The breaker above only fires on the SAME call repeated. A model that walks a
// different tool every pass resets it — and the middleware counter — forever,
// and this loop is `while (true)`. The cap is the unconditional bound: after N
// tool-calling passes the tools come off and the model must answer.
// =============================================================================
describe("runLlamaCppLoop — per-turn tool-step cap", () => {
  afterEach(() => {
    reset();
    delete process.env.APERIO_TURN_MAX_TOOL_STEPS;
  });

  // A different tool name and argument every pass: real progress to every
  // repeat detector there is.
  const walkingChunks = n => [
    `data: {"choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"m${n}","function":{"name":"probe_${n}","arguments":"{\\"n\\":${n}}"}}]},"finish_reason":null}]}\n\n`,
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"input_tokens":100,"output_tokens":20}}\n\n',
    "data: [DONE]\n\n",
  ];
  const answerChunks = [
    'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"Done."},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":120,"output_tokens":8}}\n\n',
    "data: [DONE]\n\n",
  ];
  // Every walked name must be a REAL registered tool, or the corrupted-name
  // guard would recover/reject the call before the loop ever gets that far.
  const walkedTools = Array.from({ length: 9 }, (_, i) => ({
    type: "function",
    function: { name: `probe_${i + 1}`, description: "", parameters: { type: "object", properties: {} } },
  }));

  function scriptFetch(bodies, guard) {
    let chatCalls = 0;
    mock.method(globalThis, "fetch", async (url, opts) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/chat/completions")) {
        const body = JSON.parse(opts.body);
        bodies.push(body);
        chatCalls++;
        // Guard rail on the test itself: fail loudly instead of hanging.
        assert.ok(chatCalls <= guard, "the loop did not break — the model was still offered tools");
        return { ok: true, status: 200, body: sseStream(body.tools ? walkingChunks(chatCalls) : answerChunks), text: async () => "" };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    });
    return () => chatCalls;
  }

  test("alternating tool calls hit the cap, lose the tools and must answer", async () => {
    process.env.APERIO_TURN_MAX_TOOL_STEPS = "3";
    const bodies = [];
    const chatCalls = scriptFetch(bodies, 6);

    const emitter = { send: makeEmittersend() };
    const ctx = baseCtx("Qwen/Qwen2.5-3B-Instruct-GGUF:Q4_K_M");
    ctx.getOpenAiTools = () => walkedTools;
    ctx.callTool = mock.fn(async () => "probe result");

    const result = await runLlamaCppLoop([{ role: "user", content: "Look into it." }], emitter, {}, undefined, () => {}, ctx);

    assert.equal(result, "Done.", "the turn ends with a real answer, not a timeout");
    assert.equal(chatCalls(), 4, "three tool passes, then exactly one tool-free pass");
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
    let chatCalls = 0;
    mock.method(globalThis, "fetch", async (url, opts) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/chat/completions")) {
        bodies.push(JSON.parse(opts.body));
        chatCalls++;
        // Two real tool passes, then the model answers of its own accord.
        return { ok: true, status: 200, body: sseStream(chatCalls <= 2 ? walkingChunks(chatCalls) : answerChunks), text: async () => "" };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    });

    const emitter = { send: makeEmittersend() };
    const ctx = baseCtx("Qwen/Qwen2.5-3B-Instruct-GGUF:Q4_K_M");
    ctx.getOpenAiTools = () => walkedTools;
    ctx.callTool = mock.fn(async () => "probe result");

    const result = await runLlamaCppLoop([{ role: "user", content: "Look into it." }], emitter, {}, undefined, () => {}, ctx);

    assert.equal(result, "Done.");
    assert.ok(bodies.every(b => Array.isArray(b.tools)), "the cap must not fire on legitimate work");
    assert.equal(emitter.send.mock.calls.map(c => c.arguments[0]).filter(m => m.type === "tool_step_limit").length, 0);
  });
});

describe("runLlamaCppLoop — reports the real input count", () => {
  afterEach(() => { reset(); });

  test("calls observeInputTokens once with usage.prompt_tokens", async () => {
    mock.method(globalThis, "fetch", async (url) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/chat/completions")) {
        return {
          ok: true, status: 200, text: async () => "",
          body: sseStream([
            'data: {"choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":null}],"usage":null}\n\n',
            'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":42,"completion_tokens":2}}\n\n',
            'data: [DONE]\n\n',
          ]),
        };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    });
    const observeInputTokens = mock.fn();
    const ctx = baseCtx("Qwen/Qwen2.5-3B-Instruct-GGUF:Q4_K_M", { observeInputTokens });
    await runLlamaCppLoop([{ role: "user", content: "Hello" }], { send: makeEmittersend() }, {}, undefined, () => {}, ctx);
    assert.deepEqual(observeInputTokens.mock.calls.map(c => c.arguments[0]), [42]);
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

function captureLlamaCppBody() {
  const bodies = [];
  mock.method(globalThis, "fetch", async (url, opts) => {
    const tag = String(url);
    if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
    if (tag.includes("/chat/completions")) {
      bodies.push(JSON.parse(opts.body));
      return {
        ok: true, status: 200,
        body: sseStream([
          'data: {"id":"c1","choices":[{"index":0,"delta":{"content":"done"},"finish_reason":null}],"usage":null}\n\n',
          'data: {"id":"c1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":15,"output_tokens":6}}\n\n',
          'data: [DONE]\n\n',
        ]),
        text: async () => "",
      };
    }
    return { ok: false, status: 404, text: async () => "Not found" };
  });
  return bodies;
}

describe("runLlamaCppLoop — pinned request body (#644)", () => {
  afterEach(() => { reset(); mock.restoreAll(); });

  for (const vision of [true, false]) {
    test(`messages sent to llama.cpp with vision=${vision}`, async (t) => {
      const bodies = captureLlamaCppBody();
      const ctx = baseCtx("unsloth/Qwen3.5-9B-GGUF");
      ctx.provider.vision = vision;
      await runLlamaCppLoop(richConversation(), { send: makeEmittersend() }, {}, undefined, () => {}, ctx);
      t.assert.snapshot(bodies[0].messages);
    });
  }
});

describe("runLlamaCppLoop — late tools layout", () => {
  afterEach(() => { reset(); mock.restoreAll(); });

  const decl = name => ({ type: "function", function: { name, description: `${name} tool.`, parameters: { type: "object", properties: {} } } });
  const hostTool = name => ({ name, description: `${name} tool.`, inputSchema: { type: "object", properties: {} } });

  test("base tools stay fixed and a keyword-loaded tool stays before its own user message across turns", async () => {
    const bodies = captureLlamaCppBody();
    let selected = ["recall", "read_file"];
    const prepareModelContext = async ({ messages }) => ({
      messages: [...messages],
      systemPrompt: "You are a helpful assistant.",
      tools: selected.map(hostTool),
      toolLayout: { baseNames: ["recall"], declOf: decl },
    });
    const messages = [{ role: "user", content: "read my notes" }];
    const ctx = baseCtx("gemma4:e4b", { prepareModelContext });

    await runLlamaCppLoop(messages, { send: makeEmittersend() }, {}, undefined, () => {}, ctx);
    messages.push({ role: "user", content: "now query the db" });
    selected = ["recall", "read_file", "db_query"];
    await runLlamaCppLoop(messages, { send: makeEmittersend() }, {}, undefined, () => {}, ctx);

    const [first, second] = bodies.map(body => body.chat_template_kwargs.aperio_tools);
    assert.deepEqual(first.base, [decl("recall")]);
    assert.deepEqual(second.base, first.base);
    assert.deepEqual(first.late, [{ at: 1, tool: decl("read_file") }]);
    assert.deepEqual(second.late, [{ at: 1, tool: decl("read_file") }, { at: 3, tool: decl("db_query") }]);
    assert.deepEqual(bodies[1].tools.map(t => t.function.name), ["recall", "read_file", "db_query"]);
  });

  test("background jobs wait while a chat turn runs, and go once it ends", async () => {
    const { whenChatIdle } = await import("../../../lib/helpers/llamacpp/chatActivity.js");
    let idleDuringTurn = null;
    mock.method(globalThis, "fetch", async (url) => {
      const tag = String(url);
      if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
      if (tag.includes("/chat/completions")) {
        let done = false;
        whenChatIdle({ maxWaitMs: 1000 }).then(() => { done = true; });
        await new Promise(resolve => setImmediate(resolve));
        idleDuringTurn = done;
        return { ok: true, status: 200, text: async () => "", body: sseStream([
          'data: {"choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"input_tokens":1,"output_tokens":1}}\n\n',
          'data: [DONE]\n\n',
        ]) };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    });
    await runLlamaCppLoop([{ role: "user", content: "hi" }], { send: makeEmittersend() }, {}, undefined, () => {}, baseCtx("gemma4:e4b"));
    assert.equal(idleDuringTurn, false, "a background job must not start while the turn runs");
    assert.equal(await whenChatIdle({ maxWaitMs: 50 }), true, "after the turn the gate is open");
  });

  test("chat requests always use the chat slot", async () => {
    const bodies = captureLlamaCppBody();
    await runLlamaCppLoop([{ role: "user", content: "hi" }], { send: makeEmittersend() }, {}, undefined, () => {}, baseCtx("gemma4:e4b"));
    assert.equal(bodies[0].id_slot, 0);
  });

  test("a toolless model sends no layout", async () => {
    const bodies = captureLlamaCppBody();
    const prepareModelContext = async ({ messages }) => ({
      messages: [...messages], systemPrompt: "sys", tools: [], toolLayout: { baseNames: ["recall"], declOf: decl },
    });
    await runLlamaCppLoop([{ role: "user", content: "hi" }], { send: makeEmittersend() }, {}, undefined, () => {},
      baseCtx("gemma4:e4b", { prepareModelContext, state: { noTools: true, thinks: false } }));
    assert.equal(bodies[0].chat_template_kwargs, undefined);
  });
});

describe("runLlamaCppLoop — failure events (#644)", () => {
  afterEach(() => { reset(); mock.restoreAll(); });

  test("a failed request emits start, a warning token and the end, and returns the message", async () => {
    mock.method(globalThis, "fetch", async (url) => {
      if (String(url).includes("/health")) return { ok: true, status: 200, text: async () => "" };
      throw new Error("boom");
    });
    const emitter = { send: makeEmittersend() };
    const result = await runLlamaCppLoop([{ role: "user", content: "Hi" }], emitter, {}, undefined, () => {}, baseCtx("unsloth/Qwen3.5-9B-GGUF"));
    assert.equal(result, "boom");
    const events = emitter.send.mock.calls.map((c) => c.arguments[0]).filter((e) => ["stream_start", "token", "stream_end"].includes(e.type));
    assert.deepEqual(events.map(({ type, text }) => ({ type, text })), [
      { type: "stream_start", text: undefined },
      { type: "token", text: "⚠️ boom" },
      { type: "stream_end", text: "boom" },
    ]);
  });
});
