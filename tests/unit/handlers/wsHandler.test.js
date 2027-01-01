import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import os from "os";
import { makeWsHandler } from "../../../lib/emitters/handlers/wsHandler.js";
import logger from "../../../lib/helpers/logger.js";
import { SYNTHETIC_USER } from "../../../lib/agent/tool-profiles.js";
import { makeMemoryInterruptStore } from "../../../lib/security/memoryInterruptStore.js";

// Suppress llama-server session log creation during tests. beginSessionLog()
// guards against this env var so tests never write {uuid}.log files to the
// real var/llamacpp/ directory regardless of module ordering or caching.
process.env.APERIO_NO_LLAMA_LOG = "1";
process.env.EMBEDDING_PROVIDER = "none";

const TEST_DIR = os.tmpdir();

// ─── Test helpers ──────────────────────────────────────────────────────────────

/**
 * Minimal mock WebSocket.
 * - sent[]  accumulates every parsed JSON payload ws.send() was called with.
 * - emit()  fires the registered "message" listener and awaits it.
 */
function makeWs(t) {
  const sent      = [];
  const listeners = {};
  return {
    sent,
    send: t.mock.fn((raw) => sent.push(JSON.parse(raw))),
    on:   (event, handler) => { listeners[event] = handler; },
    emit: async (data) => {
      const result = listeners["message"]?.(Buffer.from(JSON.stringify(data)));
      if (result instanceof Promise) await result;
    },
    /** Fires the registered "close" listener directly (mirrors ws's own close event). */
    triggerClose: () => listeners["close"]?.(),
  };
}

/** Collects every "message" payload whose type matches the given type. */
function sentOf(ws, type) {
  return ws.sent.filter(m => m.type === type);
}

function makeAgent(overrides = {}) {
  return {
    provider:             { name: "anthropic", model: "claude-haiku-4-5", contextWindow: 200000 },
    callTool:             async () => "OK",
    runAgentLoop:         async () => "",
    handleRememberIntent: async () => {},
    fetchMemories:        async () => ({ raw: "", parsed: [] }),
    buildGreeting:        async () => ({ memCtx: "", preloadedMemCount: 0, staticGreeting: "Hi! How can I help you today?" }),
    warmCache:            async () => false,
    NO_TOOLS:      false,
    THINKS:        false,
    mcpTools:             [],
    alwaysOnSkillNames:   [],
    ...overrides,
  };
}

function makeHandler(agentOverrides = {}, options = {}) {
  return makeWsHandler({
    agent:      makeAgent(agentOverrides),
    store:      { listAll: async () => [] },
    varRoot:  TEST_DIR,
    ...options,
  });
}

function makeInterruptStore(row) {
  const current = JSON.parse(JSON.stringify(row));
  const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
  return {
    listAll: async () => [],
    async getAgentInterrupt(id) {
      return id === current.id ? clone(current) : null;
    },
    async listAgentInterrupts({ status = "pending" } = {}) {
      return !status || current.status === status ? [clone(current)] : [];
    },
    async expireAgentInterrupts() {
      return 0;
    },
    async updateAgentInterruptStatus(_id, status) {
      current.status = status;
      return clone(current);
    },
    async decideAgentInterrupt(id, { decision, status, decisionPayload = null, now = new Date().toISOString() }) {
      if (id !== current.id || current.status !== "pending") return null;
      current.decision = decision;
      current.decision_payload = clone(decisionPayload);
      current.status = status;
      current.decided_at = now;
      current.updated_at = now;
      return clone(current);
    },
  };
}

// ─── On connection ─────────────────────────────────────────────────────────────

describe("onConnection — immediate sends", () => {
  test("sends { type: 'status', text: 'connected' } as the first message", (t) => {
    const ws = makeWs(t);
    makeHandler()(ws);

    assert.strictEqual(ws.sent[0].type, "status");
    assert.strictEqual(ws.sent[0].text, "connected");
  });

  test("sends provider info as the second message", (t) => {
    const ws = makeWs(t);
    makeHandler({ provider: { name: "ollama", model: "llama3.1" } })(ws);

    const p = ws.sent[1];
    assert.strictEqual(p.type,  "provider");
    assert.strictEqual(p.name,  "ollama");
    assert.strictEqual(p.model, "llama3.1");
    assert.equal(p.db, "sqlite");
  });

  test("provider message names the database that is open", (t) => {
    const dbFor = (store) => {
      const ws = makeWs(t);
      makeWsHandler({ agent: makeAgent(), store: { listAll: async () => [], ...store }, varRoot: TEST_DIR })(ws);
      return ws.sent[1].db;
    };
    assert.equal(dbFor({ pool: {} }), "postgres");
    assert.equal(dbFor({ db: {} }), "sqlite");
  });

  test("provider message includes the current THINKS flag", (t) => {
    const ws = makeWs(t);
    makeHandler({ THINKS: true })(ws);

    assert.strictEqual(ws.sent[1].thinks, true);
  });

  test("provider message exposes tool eligibility", (t) => {
    const ws = makeWs(t);
    makeHandler({ NO_TOOLS: false })(ws);

    assert.strictEqual(ws.sent[1].toolEligible, true);
  });

  test("registers a 'message' listener on the socket", (t) => {
    const listeners = {};
    const ws = { sent: [], send: () => {}, on: (e, h) => { listeners[e] = h; } };
    makeHandler()(ws);

    assert.ok(typeof listeners["message"] === "function");
  });
});

// ─── "init" message ────────────────────────────────────────────────────────────

describe("message type: init", () => {
  // Prompt-cache hygiene: the greeting is always a static, locale-aware line
  // now — never a model call, for any session (default identity or
  // persona/character alike). It is deliberately
  // NOT seeded into session history, so there is no seedGreeting distinction
  // left to test — every real turn starts from a clean array.
  test("sends memories, renders the static greeting via stream_end, sends memories again — never runs the inference loop", async (t) => {
    const ws      = makeWs(t);
    const greetSpy = [];
    const loopSpy  = [];

    const handler = makeWsHandler({
      agent: makeAgent({
        buildGreeting:  async () => { greetSpy.push(1); return { memCtx: "", preloadedMemCount: 0, staticGreeting: "Hello!" }; },
        runAgentLoop:   async () => { loopSpy.push(1); return ""; },
      }),
      store:     { listAll: async () => [{ id: "1", type: "fact", title: "t", content: "c", tags: [], importance: 3, created_at: null, pinned: false }] },
      varRoot: TEST_DIR,
    });

    handler(ws);
    await ws.emit({ type: "init" });

    assert.strictEqual(greetSpy.length, 1);
    // No inference: the greeting is never a model call.
    assert.strictEqual(loopSpy.length, 0);
    // The static line is rendered via a stream_end carrying the text.
    const ends = sentOf(ws, "stream_end");
    assert.strictEqual(ends.length, 1);
    assert.strictEqual(ends[0].text, "Hello!");
    // two memories events (before and after the greeting)
    assert.strictEqual(sentOf(ws, "memories").length, 2);
  });

  test("fires a background cache warm-up after the greeting", async (t) => {
    const ws = makeWs(t);
    const warmSpy = [];

    const handler = makeWsHandler({
      agent: makeAgent({
        warmCache: async (lang, getAbort, setAbort) => {
          warmSpy.push({ lang, getAbort, setAbort });
          return true;
        },
      }),
      store: { listAll: async () => [] },
      varRoot: TEST_DIR,
    });

    handler(ws);
    await ws.emit({ type: "init" });
    // warmCache is fire-and-forget (not awaited by init()); give its promise
    // chain a tick to run before asserting.
    await new Promise(resolve => setImmediate(resolve));

    assert.strictEqual(warmSpy.length, 1);
    assert.strictEqual(warmSpy[0].lang, "en");
    assert.strictEqual(typeof warmSpy[0].getAbort, "function");
    assert.strictEqual(typeof warmSpy[0].setAbort, "function");
  });

  test("a real chat message aborts an in-flight warm-up without marking the turn interrupted", async (t) => {
    const ws = makeWs(t);
    let warmupController = null;
    let warmupSettled = false;

    const handler = makeWsHandler({
      agent: makeAgent({
        warmCache: async (_lang, _getAbort, setAbort) => {
          warmupController = new AbortController();
          setAbort(warmupController);
          await new Promise(resolve => { warmupController.signal.addEventListener("abort", resolve); });
          warmupSettled = true;
          return false;
        },
        runAgentLoop: async (_messages, emitter) => {
          emitter.send({ type: "stream_end", text: "real answer" });
          return "real answer";
        },
      }),
      store: { listAll: async () => [] },
      varRoot: TEST_DIR,
    });

    handler(ws);
    await ws.emit({ type: "init" });
    await ws.emit({ type: "chat", text: "hello", turnId: "t1" });

    assert.ok(warmupController?.signal.aborted, "the warm-up's own controller must be aborted");
    assert.ok(warmupSettled, "the warm-up promise must settle (not hang) after abort");
    // The real turn must not be reported as interrupted — a background
    // warm-up is never a "previous response the user saw get cut off".
    const chatSent = sentOf(ws, "turn_complete");
    assert.strictEqual(chatSent[0]?.status, "completed");
  });

  for (const name of ["codex", "claude-code"]) test(`scopes ${name} turns to the connection's Aperio session`, async (t) => {
    const ws = makeWs(t);
    const loopArgs = [];
    const handler = makeWsHandler({
      agent: makeAgent({
        provider: { name, model: "some-model", contextWindow: 200000 },
        runAgentLoop: async (_msgs, _emitter, opts) => { loopArgs.push(opts); return ""; },
      }),
      store: { listAll: async () => [] },
      varRoot: TEST_DIR,
    });

    handler(ws);
    const announcedId = sentOf(ws, "session_created")[0].id;
    await ws.emit({ type: "init" });
    await ws.emit({ type: "chat", text: "hello" }); // real turns run the loop now, not init

    assert.equal(loopArgs[0].aperioSessionId, announcedId);
  });

  test("ignores subsequent init messages (runs only once)", async (t) => {
    const ws     = makeWs(t);
    const spy    = [];
    const handler = makeWsHandler({
      agent: makeAgent({ buildGreeting: async () => { spy.push(1); return { memCtx: "", preloadedMemCount: 0, staticGreeting: "Hi" }; } }),
      store:     {},
      varRoot: TEST_DIR,
    });

    handler(ws);
    await ws.emit({ type: "init" });
    await ws.emit({ type: "init" });
    await ws.emit({ type: "init" });

    assert.strictEqual(spy.length, 1);
  });

  test("does NOT re-announce provider when THINKS stays the same", async (t) => {
    const ws = makeWs(t);
    makeHandler()(ws);
    await ws.emit({ type: "init" });

    assert.strictEqual(sentOf(ws, "provider").length, 1);
  });
});

// ─── "chat" message ────────────────────────────────────────────────────────────

describe("message type: chat", () => {
  test("emits one correlated turn_complete after all intermediate stream events", async (t) => {
    const ws = makeWs(t);
    const handler = makeWsHandler({
      agent: makeAgent({
        runAgentLoop: async (_messages, emitter) => {
          emitter.send({ type: "stream_end", text: "" });
          emitter.send({ type: "tool_start", name: "recall", arg: {} });
          emitter.send({ type: "tool_result", name: "recall", ok: true });
          emitter.send({ type: "stream_end", text: "final answer" });
          return "final answer";
        },
      }),
      store: { listAll: async () => [] },
      varRoot: TEST_DIR,
    });

    handler(ws);
    await ws.emit({ type: "chat", text: "remembered fact?", turnId: "case-recall-1" });

    const completed = sentOf(ws, "turn_complete");
    assert.deepStrictEqual(completed, [{
      type: "turn_complete",
      turnId: "case-recall-1",
      status: "completed",
    }]);
    assert.strictEqual(ws.sent.at(-1).type, "turn_complete");
    assert.ok(ws.sent.findIndex(message => message.type === "tool_result") < ws.sent.length - 1);
  });

  test("emits an error turn_complete after the error event when a chat turn fails", async (t) => {
    const ws = makeWs(t);
    makeHandler({
      runAgentLoop: async () => { throw new Error("provider unavailable"); },
    })(ws);

    await ws.emit({ type: "chat", text: "hello", turnId: "case-error-1" });

    assert.strictEqual(sentOf(ws, "error").at(-1).text, "provider unavailable");
    assert.deepStrictEqual(ws.sent.at(-1), {
      type: "turn_complete",
      turnId: "case-error-1",
      status: "error",
    });
  });

  test("marks the interrupted turn as interrupted when a subsequent chat supersedes it", async (t) => {
    const ws = makeWs(t);
    let calls = 0;
    let releaseFirstStarted;
    const firstStarted = new Promise(resolve => { releaseFirstStarted = resolve; });
    const handler = makeWsHandler({
      agent: makeAgent({
        runAgentLoop: async (_messages, _emitter, _opts, _getAbort, setAbort) => {
          calls++;
          if (calls === 1) {
            const controller = new AbortController();
            setAbort(controller);
            releaseFirstStarted();
            await new Promise((_resolve, reject) => {
              controller.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
            });
          }
        },
      }),
      varRoot: TEST_DIR,
    });
    handler(ws);
    const first = ws.emit({ type: "chat", text: "first", turnId: "turn-a" });
    await firstStarted;
    const second = ws.emit({ type: "chat", text: "second", turnId: "turn-b" });
    await Promise.all([first, second]);
    assert.deepStrictEqual(sentOf(ws, "turn_complete"), [
      { type: "turn_complete", turnId: "turn-a", status: "interrupted" },
      { type: "turn_complete", turnId: "turn-b", status: "completed" },
    ]);
  });

  test("three rapid overlapping chats: the first two are interrupted, only the third completes", async (t) => {
    const ws = makeWs(t);
    let calls = 0;
    let releaseA, releaseB;
    const startedA = new Promise(resolve => { releaseA = resolve; });
    const startedB = new Promise(resolve => { releaseB = resolve; });
    const handler = makeWsHandler({
      agent: makeAgent({
        runAgentLoop: async (_messages, _emitter, _opts, _getAbort, setAbort) => {
          calls++;
          if (calls === 3) return; // third turn completes normally
          const controller = new AbortController();
          setAbort(controller);
          (calls === 1 ? releaseA : releaseB)();
          await new Promise((_resolve, reject) => {
            controller.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          });
        },
      }),
      varRoot: TEST_DIR,
    });
    handler(ws);
    const a = ws.emit({ type: "chat", text: "first", turnId: "turn-a" });
    await startedA;
    const b = ws.emit({ type: "chat", text: "second", turnId: "turn-b" });
    await startedB;
    const c = ws.emit({ type: "chat", text: "third", turnId: "turn-c" });
    await Promise.all([a, b, c]);
    assert.deepStrictEqual(sentOf(ws, "turn_complete"), [
      { type: "turn_complete", turnId: "turn-a", status: "interrupted" },
      { type: "turn_complete", turnId: "turn-b", status: "interrupted" },
      { type: "turn_complete", turnId: "turn-c", status: "completed" },
    ]);
  });

  test("the interrupted note reaches the transcript of a plain message, not just one with attachments", async (t) => {
    const ws = makeWs(t);
    let calls = 0;
    let releaseFirst;
    const firstStarted = new Promise(resolve => { releaseFirst = resolve; });
    let historyAtSecondTurn = null;
    const handler = makeWsHandler({
      agent: makeAgent({
        runAgentLoop: async (messages, _emitter, _opts, _getAbort, setAbort) => {
          calls++;
          if (calls === 1) {
            const controller = new AbortController();
            setAbort(controller);
            releaseFirst();
            await new Promise((_resolve, reject) => {
              controller.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
            });
            return;
          }
          historyAtSecondTurn = messages.map(m => m.content);
        },
      }),
      varRoot: TEST_DIR,
    });
    handler(ws);

    const first = ws.emit({ type: "chat", text: "first", turnId: "turn-a" });
    await firstStarted;
    const second = ws.emit({ type: "chat", text: "second", turnId: "turn-b" });
    await Promise.all([first, second]);

    assert.equal(historyAtSecondTurn[0], "first");
    assert.match(
      historyAtSecondTurn[1],
      /^\[Note: you were interrupted[\s\S]*\n\nsecond$/,
      "a message with no attachments still carries the note into history",
    );
  });

  test("a chat superseded while still queued records the user message but runs no turn work", async (t) => {
    const ws = makeWs(t);
    let calls = 0;
    let releaseA;
    const startedA = new Promise(resolve => { releaseA = resolve; });
    let historyAtLastTurn = null;
    const forcedSkills = [];
    const handler = makeWsHandler({
      agent: makeAgent({
        getSkillList: () => [{ name: "debugging" }],
        runAgentLoop: async (messages, _emitter, opts, _getAbort, setAbort) => {
          calls++;
          forcedSkills.push(opts.forcedSkills);
          if (calls === 1) {
            const controller = new AbortController();
            setAbort(controller);
            releaseA();
            await new Promise((_resolve, reject) => {
              controller.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
            });
            return;
          }
          historyAtLastTurn = messages.map(m => (typeof m.content === "string" ? m.content : m.content[0].text));
        },
      }),
      varRoot: TEST_DIR,
    });
    handler(ws);

    const a = ws.emit({ type: "chat", text: "first", turnId: "turn-a" });
    await startedA;
    const b = ws.emit({ type: "chat", text: "/debugging second", turnId: "turn-b" });
    const c = ws.emit({ type: "chat", text: "third", turnId: "turn-c" });
    await Promise.all([a, b, c]);

    assert.deepStrictEqual(sentOf(ws, "turn_complete"), [
      { type: "turn_complete", turnId: "turn-a", status: "interrupted" },
      { type: "turn_complete", turnId: "turn-b", status: "interrupted" },
      { type: "turn_complete", turnId: "turn-c", status: "completed" },
    ]);

    assert.equal(calls, 2, "the superseded queued turn must not run the agent loop");
    assert.equal(sentOf(ws, "thinking").length, 2);

    assert.deepEqual(forcedSkills, [[], []], "the skill of a dead turn must not reach another turn");

    assert.equal(historyAtLastTurn.length, 3);
    assert.equal(historyAtLastTurn[0], "first");
    assert.equal(historyAtLastTurn[1], "second", "the queued turn's message is recorded, without an interrupted note");
    assert.match(
      historyAtLastTurn[2],
      /^\[Note: you were interrupted/,
      "the note is handed to the turn that actually generates",
    );
  });

  test("forced skills go to the turn of their own message, also in a round-table", async (t) => {
    const ws = makeWs(t);
    const seen = [];
    const record = name => async (_messages, _emitter, opts) => { seen.push([name, opts.forcedSkills]); return ""; };
    const discussing = {
      provider: { name: "test", model: "m" },
      runAgentLoop: async (...args) => {
        await record("round-table")(...args);
        throw new Error("end of the test discussion");
      },
    };
    makeWsHandler({
      agent: makeAgent({ getSkillList: () => [{ name: "debugging" }], runAgentLoop: record("chat") }),
      roundtable: { roundtableAvailable: true, getAgents: async () => ({ primaryRoundtable: discussing, verifier: discussing }) },
      store: { listAll: async () => [] },
      varRoot: TEST_DIR,
    })(ws);

    await ws.emit({ type: "chat", text: "/debugging first", forcedSkills: ["pdf"], turnId: "turn-a" });
    await ws.emit({ type: "chat", text: "/debugging second", roundtable: true, turnId: "turn-b" });
    await ws.emit({ type: "chat", text: "third", turnId: "turn-c" });

    assert.deepEqual(seen, [["chat", ["pdf", "debugging"]], ["round-table", ["debugging"]], ["chat", []]]);
  });

  test("each round-table answer carries the price of its own model (F-R4-A19-7)", async (t) => {
    const ws = makeWs(t);
    const speaker = (name, model) => ({
      provider: { name, model },
      runAgentLoop: async (_messages, emitter) => {
        emitter.send({ type: "stream_end", text: "AGREED: Tabs.", usage: { input_tokens: 1, output_tokens: 1 } });
        return "AGREED: Tabs.";
      },
    });
    makeWsHandler({
      agent: makeAgent(),
      roundtable: { roundtableAvailable: true, getAgents: async () => ({ primaryRoundtable: speaker("deepseek", "paid-model"), verifier: speaker("codex", "sub-model") }) },
      store: { listAll: async () => [] },
      varRoot: TEST_DIR,
    })(ws);

    await ws.emit({ type: "chat", text: "Tabs or spaces?", roundtable: true, turnId: "turn-a" });

    assert.deepEqual(sentOf(ws, "stream_end").filter(e => e.agent_id).slice(0, 2).map(e => e.cost), [
      { model: "paid-model", costRates: null, local: false, subscription: false },
      { model: "sub-model", costRates: null, local: false, subscription: true },
    ]);
  });

  test("closing the socket during an active generating turn does not throw and suppresses the late rejection", async (t) => {
    const ws = makeWs(t);
    const loggedErrors = [];
    t.mock.method(logger, "error", (...args) => loggedErrors.push(args.map(String).join(" ")));

    let releaseStarted;
    const started = new Promise(resolve => { releaseStarted = resolve; });
    let controller;
    const handler = makeWsHandler({
      agent: makeAgent({
        runAgentLoop: async (_messages, _emitter, _opts, _getAbort, setAbort) => {
          controller = new AbortController();
          setAbort(controller);
          releaseStarted();
          await new Promise((_resolve, reject) => {
            controller.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          });
        },
      }),
      store: { listAll: async () => [] },
      varRoot: TEST_DIR,
    });

    handler(ws);
    const chatPromise = ws.emit({ type: "chat", text: "hello", turnId: "turn-close" });
    await started;

    assert.doesNotThrow(() => ws.triggerClose());
    assert.ok(controller.signal.aborted, "close handler aborts the live turn's controller");

    await chatPromise;

    assert.ok(
      !loggedErrors.some(l => l.includes("finaliseSession error") || l.includes("message handler error")),
      `no error should be logged for an expected socket-close abort: ${JSON.stringify(loggedErrors)}`
    );
  });

  test("pushes the user message to history and calls runAgentLoop", async (t) => {
    const ws       = makeWs(t);
    const loopMsgs = [];

    const handler = makeWsHandler({
      agent: makeAgent({
        runAgentLoop: async (msgs) => { loopMsgs.push([...msgs]); return ""; },
      }),
      store:     {},
      varRoot: TEST_DIR,
    });

    handler(ws);
    await ws.emit({ type: "chat", text: "hello world" });

    const last = loopMsgs[0];
    assert.ok(last.some(m => m.role === "user" && m.content === "hello world"));
  });

  test("sends 'thinking' before running the agent loop", async (t) => {
    const ws    = makeWs(t);
    const order = [];

    const handler = makeWsHandler({
      agent: makeAgent({
        runAgentLoop: async () => { order.push("loop"); return ""; },
      }),
      store:     {},
      varRoot: TEST_DIR,
    });

    handler(ws);
    // patch send to track order
    const origSend = ws.send.mock.calls;
    handler(ws);

    // simpler: just check thinking was sent before stream events
    const ws2   = makeWs(t);
    const sentOrder = [];
    const origWsSend = ws2.send;
    ws2.send = t.mock.fn((raw) => {
      const msg = JSON.parse(raw);
      sentOrder.push(msg.type);
      origWsSend.call(ws2, raw);
    });

    const handler2 = makeWsHandler({
      agent: makeAgent({ runAgentLoop: async () => { sentOrder.push("loop"); return ""; } }),
      store: {}, varRoot: TEST_DIR,
    });
    handler2(ws2);
    await ws2.emit({ type: "chat", text: "hi" });

    const thinkIdx = sentOrder.indexOf("thinking");
    const loopIdx  = sentOrder.indexOf("loop");
    assert.ok(thinkIdx !== -1, "thinking was sent");
    assert.ok(thinkIdx < loopIdx, "thinking sent before loop runs");
  });

  test("calls handleRememberIntent when NO_TOOLS is true and text matches", async (t) => {
    const ws           = makeWs(t);
    const rememberCalls = [];

    const handler = makeWsHandler({
      agent: makeAgent({
        NO_TOOLS:      true,
        handleRememberIntent: async (text) => rememberCalls.push(text),
      }),
      store:     {},
      varRoot: TEST_DIR,
    });

    handler(ws);
    await ws.emit({ type: "chat", text: "remember that I prefer dark mode" });

    assert.strictEqual(rememberCalls.length, 1);
    assert.ok(rememberCalls[0].includes("remember that"));
  });

  test("does not call handleRememberIntent when NO_TOOLS is false", async (t) => {
    const ws            = makeWs(t);
    const rememberCalls = [];

    const handler = makeWsHandler({
      agent: makeAgent({
        NO_TOOLS:      false,
        handleRememberIntent: async (text) => rememberCalls.push(text),
      }),
      store:     {},
      varRoot: TEST_DIR,
    });

    handler(ws);
    await ws.emit({ type: "chat", text: "remember that I prefer dark mode" });

    assert.strictEqual(rememberCalls.length, 0);
  });

  test("does not call handleRememberIntent when text does not match the intent", async (t) => {
    const ws            = makeWs(t);
    const rememberCalls = [];

    const handler = makeWsHandler({
      agent: makeAgent({
        NO_TOOLS:      true,
        handleRememberIntent: async (text) => rememberCalls.push(text),
      }),
      store:     {},
      varRoot: TEST_DIR,
    });

    handler(ws);
    await ws.emit({ type: "chat", text: "what is the weather today?" });

    assert.strictEqual(rememberCalls.length, 0);
  });

  test("sends memories after the agent loop completes", async (t) => {
    const ws        = makeWs(t);
    const listAllSpy = [];

    const handler = makeWsHandler({
      agent: makeAgent(),
      store:     { listAll: async () => { listAllSpy.push(1); return []; } },
      varRoot: TEST_DIR,
    });

    handler(ws);
    await ws.emit({ type: "chat", text: "hi" });

    assert.ok(listAllSpy.length >= 1);
    assert.ok(sentOf(ws, "memories").length >= 1);
  });

  test("summarizes Codex in isolation and resets its persisted thread", async (t) => {
    const ws = makeWs(t);
    const loopOpts = [];
    const resets = [];
    const agent = makeAgent({
      provider: { name: "codex", model: "gpt-5.4-mini", contextWindow: 200000 },
      runAgentLoop: async (messages, _emitter, opts) => {
        loopOpts.push(opts);
        if (opts.isolatedProviderSession) return "- Compact summary";
        messages.push({ role: "assistant", content: "Answer" });
        return "Answer";
      },
      resetProviderSession: (...args) => resets.push(args),
    });
    const handler = makeWsHandler({
      agent,
      store: { listAll: async () => [] },
      varRoot: TEST_DIR,
    });

    handler(ws);
    const sessionId = sentOf(ws, "session_created")[0].id;
    await ws.emit({ type: "chat", text: "First topic" });
    await ws.emit({ type: "chat", text: "Second topic" });
    await ws.emit({ type: "chat", text: "summarize the conversation" });

    assert.equal(loopOpts.at(-1).isolatedProviderSession, true);
    assert.deepEqual(resets, [[sessionId, "codex"]]);
    assert.equal(sentOf(ws, "context_summarized").at(-1).ok, true);
  });

  describe("a summary goes to memory only after a yes", () => {
    const FAILURES = {
      "an error result": async (_name, _args, _meta, { onRawResult }) => { onRawResult({ isError: true }); return "store is closed"; },
      "an error text": async () => "❌ Tool error (remember): store is closed",
    };
    async function summarized(t, callTool) {
      const ws = makeWs(t);
      const agent = makeAgent({
        callTool,
        runAgentLoop: async (messages, _emitter, opts) => {
          if (opts.noTools) return "- Port 5433";
          messages.push({ role: "assistant", content: "Answer" });
          return "Answer";
        },
      });
      makeWsHandler({ agent, store: { listAll: async () => [] }, varRoot: TEST_DIR })(ws);
      await ws.emit({ type: "chat", text: "First topic" });
      await ws.emit({ type: "chat", text: "Second topic" });
      await ws.emit({ type: "summarize" });
      return ws;
    }
    const saves = (callTool) => callTool.mock.calls.filter(c => c.arguments[0] === "remember");

    test("yes saves it once and confirms it", async (t) => {
      const callTool = t.mock.fn(async () => "saved");
      const ws = await summarized(t, callTool);
      assert.equal(saves(callTool).length, 0);
      await ws.emit({ type: "save_summary", accepted: true });
      await ws.emit({ type: "save_summary", accepted: true });
      assert.equal(saves(callTool).length, 1);
      assert.match(saves(callTool)[0].arguments[1].content, /5433/);
      assert.deepEqual(sentOf(ws, "summary_saved").map(m => m.ok), [true, false]);
    });

    test("no saves nothing, also when a yes comes later", async (t) => {
      const callTool = t.mock.fn(async () => "saved");
      const ws = await summarized(t, callTool);
      await ws.emit({ type: "save_summary", accepted: false });
      await ws.emit({ type: "save_summary", accepted: true });
      assert.equal(saves(callTool).length, 0);
    });

    for (const [name, failure] of Object.entries(FAILURES)) {
      test(`a failed save (${name}) is reported, and the user can try again`, async (t) => {
        let broken = true;
        const callTool = t.mock.fn(async (...args) => (broken && args[0] === "remember" ? failure(...args) : "saved"));
        const ws = await summarized(t, callTool);
        await ws.emit({ type: "save_summary", accepted: true });
        assert.equal(sentOf(ws, "summary_saved").at(-1).ok, false);
        broken = false;
        await ws.emit({ type: "save_summary", accepted: true });
        assert.equal(sentOf(ws, "summary_saved").at(-1).ok, true);
      });
    }
  });

  // capability_notice / images_dropped (provider-ux-parity WS6/F1) was
  // deleted 2026-08-26: every provider now either carries an image natively
  // or routes it through the local vision bridge (ensureVisionEngine for a
  // cloud text-only provider), so there is no longer a "this provider
  // silently can't see images" case to notify the user about.
});

// ─── "stop" message ───────────────────────────────────────────────────────────

describe("message type: confirm_action", () => {
  test("db_execute write: runs the tool with the confirmation token", async (t) => {
    const ws = makeWs(t);
    const callTool = t.mock.fn(async () => "Wrote 1 row.");
    makeHandler({ callTool })(ws);

    await ws.emit({ type: "confirm_action", token: "db_918ap8", tool: "db_execute" });

    assert.strictEqual(callTool.mock.calls.length, 1);
    assert.deepStrictEqual(callTool.mock.calls[0].arguments,
      ["db_execute", { confirmation_token: "db_918ap8" }]);
    assert.strictEqual(sentOf(ws, "error").length, 0);
    const end = sentOf(ws, "stream_end");
    assert.strictEqual(end.at(-1).text, "Wrote 1 row.");
  });

  test("index_folder authorization: confirms through the host tool and refreshes Allowed Paths", async (t) => {
    const ws = makeWs(t);
    const callTool = t.mock.fn(async () => "✅ Authorized and indexing started.");
    makeHandler({ callTool })(ws);

    await ws.emit({ type: "confirm_action", token: "idx_918ap8", tool: "index_folder" });

    assert.strictEqual(callTool.mock.calls.length, 1);
    assert.deepStrictEqual(callTool.mock.calls[0].arguments,
      ["index_folder", { confirmation_token: "idx_918ap8" }]);
    assert.strictEqual(sentOf(ws, "error").length, 0);
    assert.ok(sentOf(ws, "paths_updated").length >= 1, "the Paths panel receives the persisted allowlist");
    assert.strictEqual(sentOf(ws, "stream_end").at(-1).text, "✅ Authorized and indexing started.");
  });

  test("an approved action continues the agent with a synthetic note, then ends the turn", async (t) => {
    const ws = makeWs(t);
    const callTool = t.mock.fn(async () => "Wrote 1 row.");
    const seen = [];
    const runAgentLoop = t.mock.fn(async (msgs) => { seen.push([...msgs]); return ""; });
    makeHandler({ callTool, runAgentLoop })(ws);

    await ws.emit({ type: "confirm_action", token: "db_918ap8", tool: "db_execute" });

    assert.strictEqual(runAgentLoop.mock.calls.length, 1);
    const [result, note] = seen[0].slice(-2);
    assert.deepStrictEqual(result, { role: "assistant", content: "Wrote 1 row." });
    assert.strictEqual(note.role, "user");
    assert.match(note.content, /approved the pending `db_execute` action/);
    assert.strictEqual(note[SYNTHETIC_USER], true);
    assert.strictEqual(sentOf(ws, "turn_complete").at(-1).status, "completed");
  });

  test("a duplicate approval does not interrupt the running continuation turn", async (t) => {
    const ws = makeWs(t);
    let calls = 0;
    const callTool = t.mock.fn(async () => {
      calls += 1;
      if (calls > 1) throw new Error("token already used");
      return "Wrote 1 row.";
    });
    let release;
    const held = new Promise(resolve => { release = resolve; });
    let signal;
    const runAgentLoop = t.mock.fn(async (_msgs, _emitter, _opts, _getAbort, setAbort) => {
      const controller = new AbortController();
      setAbort(controller);
      signal = controller.signal;
      await held;
      return "";
    });
    makeHandler({ callTool, runAgentLoop })(ws);

    const first = ws.emit({ type: "confirm_action", token: "db_918ap8", tool: "db_execute" });
    while (runAgentLoop.mock.calls.length === 0) await new Promise(resolve => setImmediate(resolve));
    await ws.emit({ type: "confirm_action", token: "db_918ap8", tool: "db_execute" });

    assert.strictEqual(signal.aborted, false, "the duplicate must not abort the running turn");
    release();
    await first;
    assert.strictEqual(runAgentLoop.mock.calls.length, 1);
    assert.deepStrictEqual(sentOf(ws, "turn_complete").map(m => m.status), ["completed"]);
  });

  test("a confirmation that failed can be tried again (F-R4-A04-10)", async (t) => {
    const ws = makeWs(t);
    let calls = 0;
    const callTool = t.mock.fn(async () => {
      if (++calls === 1) throw new Error("engine is busy");
      return "Wrote 1 row.";
    });
    makeHandler({ callTool })(ws);
    const confirm = { type: "confirm_action", token: "db_918ap8", tool: "db_execute" };

    await ws.emit(confirm);
    assert.match(sentOf(ws, "error").at(-1).text, /engine is busy/);
    await ws.emit(confirm);
    assert.equal(sentOf(ws, "stream_end").at(-1).text, "Wrote 1 row.");
    await ws.emit(confirm);
    assert.equal(calls, 2, "a confirmation that worked does not run again");
  });

  test("an invalid confirmation does not continue the agent", async (t) => {
    const ws = makeWs(t);
    const runAgentLoop = t.mock.fn(async () => "");
    makeHandler({ runAgentLoop })(ws);

    await ws.emit({ type: "confirm_action", token: "xx_918ap8", tool: "db_execute" });

    assert.strictEqual(runAgentLoop.mock.calls.length, 0);
    assert.strictEqual(sentOf(ws, "turn_complete").at(-1).status, "completed");
  });

  test("rejects an unknown tool as an invalid confirmation request", async (t) => {
    const ws = makeWs(t);
    const callTool = t.mock.fn(async () => "OK");
    makeHandler({ callTool })(ws);

    await ws.emit({ type: "confirm_action", token: "db_918ap8", tool: "db_query" });

    assert.strictEqual(callTool.mock.calls.length, 0);
    assert.strictEqual(sentOf(ws, "error").at(-1).text, "Invalid confirmation request.");
  });

  test("rejects a malformed token prefix", async (t) => {
    const ws = makeWs(t);
    const callTool = t.mock.fn(async () => "OK");
    makeHandler({ callTool })(ws);

    await ws.emit({ type: "confirm_action", token: "xx_918ap8", tool: "db_execute" });

    assert.strictEqual(callTool.mock.calls.length, 0);
    assert.strictEqual(sentOf(ws, "error").at(-1).text, "Invalid confirmation request.");
  });
});

describe("message type: interrupt_decision", () => {
  test("a refused edit shows the action again, and the next decision works (F-R4-A04-10)", async (t) => {
    const ws = makeWs(t);
    const store = Object.assign(makeMemoryInterruptStore(), { listAll: async () => [] });
    await store.createAgentInterrupt({
      id: "wr_retry1", sessionId: "session-a", toolName: "write_file", digest: "sha256:abc",
      canonicalArguments: { path: "/tmp/example.txt", content: "hello" }, allowedDecisions: ["approve", "edit", "reject"],
    });
    makeWsHandler({ agent: makeAgent(), store, varRoot: TEST_DIR })(ws);
    await new Promise(resolve => setImmediate(resolve));
    const shown = sentOf(ws, "interrupts").length;

    await ws.emit({ type: "interrupt_decision", id: "wr_retry1", decision: "edit", editedArguments: { path: "/not-allowed/a.txt", content: "x" } });
    assert.match(sentOf(ws, "error").at(-1).text, /Write not allowed/);
    assert.equal(sentOf(ws, "interrupts").length, shown + 1);
    assert.equal(sentOf(ws, "interrupts").at(-1).interrupts[0].id, "wr_retry1");

    await ws.emit({ type: "interrupt_decision", id: "wr_retry1", decision: "reject" });
    assert.equal(sentOf(ws, "interrupt_decided").at(-1).interrupt.status, "rejected");
  });

  test("records reject decisions and refreshes pending interrupt cards", async (t) => {
    const ws = makeWs(t);
    const store = makeInterruptStore({
      id: "wr_reject1",
      session_id: "session-a",
      run_id: null,
      tool_name: "write_file",
      canonical_arguments: { path: "/tmp/example.txt", content: "hello", targetDigest: null },
      protected_payload_ref: null,
      digest: "sha256:abc",
      allowed_decisions: ["approve", "edit", "reject", "respond"],
      decision: null,
      decision_payload: null,
      status: "pending",
      created_at: "2026-07-07T00:00:00.000Z",
      updated_at: "2026-07-07T00:00:00.000Z",
      decided_at: null,
      claimed_at: null,
      completed_at: null,
      expires_at: null,
    });
    const runAgentLoop = t.mock.fn(async () => "");
    const handler = makeWsHandler({
      agent: makeAgent({ runAgentLoop }),
      store,
      varRoot: TEST_DIR,
    });

    handler(ws);
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(sentOf(ws, "interrupts").at(-1).interrupts.length, 1);

    await ws.emit({ type: "interrupt_decision", id: "wr_reject1", decision: "reject", response: "wrong target" });
    assert.strictEqual(runAgentLoop.mock.calls.length, 0, "a rejection must not continue the agent");

    const decided = sentOf(ws, "interrupt_decided").at(-1);
    assert.strictEqual(decided.interrupt.status, "rejected");
    assert.strictEqual(decided.interrupt.decision, "reject");
    assert.strictEqual(sentOf(ws, "interrupts").at(-1).interrupts.length, 0);
    assert.strictEqual(sentOf(ws, "stream_end").at(-1).text, "Action rejected. Nothing was executed.");
  });
});

describe("message type: stop", () => {
  test("sends stream_end with empty text", async (t) => {
    const ws = makeWs(t);
    makeHandler()(ws);
    await ws.emit({ type: "stop" });

    const end = sentOf(ws, "stream_end");
    assert.strictEqual(end.length, 1);
    assert.strictEqual(end[0].text, "");
  });

  test("aborts the in-flight controller when one has been set", async (t) => {
    const ws       = makeWs(t);
    let capturedSetAbort;

    const handler = makeWsHandler({
      agent: makeAgent({
        runAgentLoop: async (_msgs, _emitter, _opts, _getAbort, setAbort) => {
          capturedSetAbort = setAbort;
          return "";
        },
      }),
      store:     {},
      varRoot: TEST_DIR,
    });

    handler(ws);
    // Run a chat so runAgentLoop receives the setAbort callback
    await ws.emit({ type: "chat", text: "hi" });

    // Manually inject a controller via the captured setter
    const controller = new AbortController();
    capturedSetAbort(controller);

    await ws.emit({ type: "stop" });

    assert.ok(controller.signal.aborted);
  });
});

// ─── "get_memories" message ───────────────────────────────────────────────────

describe("message type: get_memories", () => {
  test("calls store.listAll and emits a memories event", async (t) => {
    const ws   = makeWs(t);
    const rows = [{ id: "a", type: "fact", title: "test", content: "c", tags: ["x"], importance: 4, created_at: null, pinned: true }];
    const expected = [{ id: "a", type: "fact", title: "test", content: "c", tags: ["x"], importance: 4, createdAt: null, pinned: true }];

    const handler = makeWsHandler({
      agent: makeAgent(),
      store:     { listAll: async () => rows },
      varRoot: TEST_DIR,
    });

    handler(ws);
    await ws.emit({ type: "get_memories" });

    const mems = sentOf(ws, "memories");
    assert.ok(mems.length > 0);
    assert.deepStrictEqual(mems[mems.length - 1].memories, expected);
  });
});

// ─── "delete_memory" message ──────────────────────────────────────────────────

describe("message type: delete_memory", () => {
  test("calls callTool('forget', { id }) and sends deleted event", async (t) => {
    const ws        = makeWs(t);
    const toolCalls = [];

    const handler = makeWsHandler({
      agent: makeAgent({
        callTool: async (name, args) => { toolCalls.push({ name, args }); return "OK"; },
      }),
      store:     {},
      varRoot: TEST_DIR,
    });

    handler(ws);
    await ws.emit({ type: "delete_memory", id: "abc-123" });

    assert.strictEqual(toolCalls.length, 1);
    assert.strictEqual(toolCalls[0].name, "forget");
    assert.deepStrictEqual(toolCalls[0].args, { id: "abc-123" });

    const deleted = sentOf(ws, "deleted");
    assert.strictEqual(deleted.length, 1);
    assert.strictEqual(deleted[0].id, "abc-123");
  });

  test("sends an error event when callTool throws", async (t) => {
    const ws = makeWs(t);

    const handler = makeWsHandler({
      agent: makeAgent({
        callTool: async () => { throw new Error("store unreachable"); },
      }),
      store:     {},
      varRoot: TEST_DIR,
    });

    handler(ws);
    await ws.emit({ type: "delete_memory", id: "xyz" });

    const errors = sentOf(ws, "error");
    assert.ok(errors.length > 0);
    assert.ok(errors[0].text.includes("Delete failed"));
    assert.ok(errors[0].text.includes("store unreachable"));
  });
});

// ─── "set_paths" message ──────────────────────────────────────────────────────

describe("message type: set_paths", () => {
  test("tells the folder watchers about the new list", async (t) => {
    const ws = makeWs(t);
    let calls = 0;
    makeHandler({}, { onPathsChanged: async () => { calls++; } })(ws);
    await ws.emit({ type: "set_paths", paths: [] });
    assert.equal(calls, 1);
  });

  test("sends paths_updated with the new allowlist when a valid array is supplied", async (t) => {
    const ws      = makeWs(t);
    const tmpdir  = os.tmpdir();
    makeHandler()(ws);

    await ws.emit({ type: "set_paths", paths: [tmpdir] });

    const updated = sentOf(ws, "paths_updated");
    assert.ok(updated.length >= 1, "paths_updated was sent");
    assert.ok(Array.isArray(updated[0].paths), "payload carries a paths array");
  });

  test("a folder saved in Settings is in the next chat's instructions, without a page reload", async (t) => {
    const ws = makeWs(t);
    let extraSystem = "";
    makeHandler({
      runAgentLoop: async (_messages, _emitter, opts) => { extraSystem = opts.extraSystem; return ""; },
    })(ws);

    await ws.emit({ type: "set_paths", paths: ["/tmp/aperio-librarian"] });
    await ws.emit({ type: "chat", text: "hello", turnId: "t1" });

    assert.match(extraSystem, /aperio-librarian`/);
    await ws.emit({ type: "set_paths", paths: [] });
  });

  test("is refused with bad_field when paths is not an array", async (t) => {
    const ws = makeWs(t);
    makeHandler()(ws);

    await ws.emit({ type: "set_paths", paths: "/not-an-array" });

    assert.strictEqual(sentOf(ws, "paths_updated").length, 0);
    assert.deepEqual(sentOf(ws, "error").map(e => e.code), ["bad_field"]);
  });

  test("is refused with bad_field when a path entry is not a non-empty string", async (t) => {
    for (const paths of [[123], ["  "]]) {
      const ws = makeWs(t);
      makeHandler()(ws);

      await ws.emit({ type: "set_paths", paths });

      assert.strictEqual(sentOf(ws, "paths_updated").length, 0);
      assert.deepEqual(sentOf(ws, "error").map(e => e.code), ["bad_field"], JSON.stringify(paths));
    }
  });

  test("each connection gets its own paths_updated echo", async (t) => {
    const wsA    = makeWs(t);
    const wsB    = makeWs(t);
    const tmpdir = os.tmpdir();
    const handler = makeHandler();
    handler(wsA);
    handler(wsB);

    // The allowlist is app-wide now; set_paths echoes paths_updated only to the
    // emitting connection (send() is per-ws), so neither stream gets the other's.
    await wsA.emit({ type: "set_paths", paths: [tmpdir] });
    await wsB.emit({ type: "set_paths", paths: [tmpdir] });

    assert.strictEqual(wsA.sent.filter(m => m.type === "paths_updated").length, 1);
    assert.strictEqual(wsB.sent.filter(m => m.type === "paths_updated").length, 1);
  });
});

// ─── Error handling ───────────────────────────────────────────────────────────

describe("error handling", () => {
  test("sends error event when message is not valid JSON", async (t) => {
    const ws = makeWs(t);
    makeHandler()(ws);

    // Emit raw bytes that are not valid JSON
    const listeners = {};
    const ws2 = {
      sent: [],
      send: t.mock.fn((raw) => ws2.sent.push(JSON.parse(raw))),
      on:   (e, h) => { listeners[e] = h; },
    };
    makeHandler()(ws2);
    await listeners["message"]?.(Buffer.from("not { json"));

    const errors = ws2.sent.filter(m => m.type === "error");
    assert.deepEqual(errors.map(e => e.code), ["bad_json"]);
    assert.ok(!errors[0].text.includes("not { json"), "the error never echoes the raw frame");
  });

  test("an unknown type gets unknown_type, and the socket keeps working", async (t) => {
    const ws = makeWs(t);
    makeHandler()(ws);

    await ws.emit({ type: "unknown_type_xyz" });
    await ws.emit({ type: "chat", text: "still alive", turnId: "after-bad" });

    assert.deepEqual(sentOf(ws, "error").map(e => e.code), ["unknown_type"]);
    assert.deepEqual(sentOf(ws, "turn_complete").map(m => [m.turnId, m.status]), [["after-bad", "completed"]]);
  });

  test("a bad field gets bad_field with the field name, and no handler runs", async (t) => {
    const ws = makeWs(t);
    let loops = 0;
    makeHandler({ runAgentLoop: async () => { loops++; return ""; } })(ws);

    await ws.emit({ type: "chat", text: "hi", turnId: "x".repeat(129) });

    const [error] = sentOf(ws, "error");
    assert.equal(error.code, "bad_field");
    assert.match(error.text, /chat\.turnId/);
    assert.equal(loops, 0);
    assert.equal(sentOf(ws, "turn_complete").length, 0);
  });

  test("does not send a ws error when store.listAll fails — only logs", async (t) => {
    const ws    = makeWs(t);
    const logged = [];
    t.mock.method(logger, "error", (...a) => logged.push(a.map(String).join(" ")));

    const handler = makeWsHandler({
      agent: makeAgent(),
      store:     { listAll: async () => { throw new Error("db down"); } },
      varRoot: TEST_DIR,
    });

    handler(ws);
    await ws.emit({ type: "get_memories" });

    // No ws error message sent
    assert.strictEqual(sentOf(ws, "error").length, 0);
    // But it was logged
    assert.ok(logged.some(l => l.includes("db down")));
  });
});

// ─── Session switching releases the abandoned session's dedup cache ───────────
// (llamacpp-multiturn-latency.md Step 3 review, round 5, P2): resume_session
// reassigns this connection's sessionId to a different conversation, but the
// close handler only ever clears whatever sessionId is CURRENT at close time
// — an earlier session this same socket switched away from would otherwise
// keep its cached raw document text alive for the rest of the connection,
// not just until the socket eventually closes.
//
// The dedup cache namespace is `docSessionId` — a random id fixed for the
// life of the CONNECTION — never the persisted `sessionId` (round 6, P1):
// two different WebSockets can resume/branch to the SAME persisted session,
// each with its own independent `messages` array, so keying the cache by
// `sessionId` let one socket's real read populate a cache the other socket's
// later doc_batch call would then hit, handing it an "already read" pointer
// for text its own model never received. switchSessionId() clears THIS
// connection's docSessionId-keyed cache on every switch (not the raw
// sessionId(s) involved), and the close handler clears it again.

describe("resume_session clears the CONNECTION's doc_batch dedup cache immediately, not deferred to socket close", () => {
  test("switching sessions clears the connection's docSessionId cache — never the raw sessionId — right away; closing clears it again", async (t) => {
    const { createSession } = await import("../../../lib/helpers/sessions.js");
    const ws = makeWs(t);
    const clearCalls = [];

    const handler = makeWsHandler({
      agent: makeAgent({
        clearDocSessionCache: async (id) => { clearCalls.push(id); },
      }),
      store: { listAll: async () => [] },
      varRoot: TEST_DIR,
    });

    handler(ws);
    await ws.emit({ type: "init" });

    const originalSessionId = sentOf(ws, "session_created")[0].id;
    const otherId = createSession({ model: "claude-haiku-4-5", provider: "anthropic", source: "web" });

    await ws.emit({ type: "resume_session", id: otherId });

    assert.equal(clearCalls.length, 1, "resume_session must clear the cache exactly once, right away");
    const docSessionId = clearCalls[0];
    assert.notEqual(docSessionId, originalSessionId, "the dedup namespace must not be the persisted sessionId this connection started with");
    assert.notEqual(docSessionId, otherId, "the dedup namespace must not be the persisted sessionId being resumed either");

    ws.triggerClose();

    assert.deepEqual(
      clearCalls, [docSessionId, docSessionId],
      "closing the socket must clear the SAME connection-scoped docSessionId again — it never changes for this connection's lifetime",
    );
  });

  test("two sockets resuming the SAME persisted session get independent dedup caches, so one's real read can never surface as a false 'already read' pointer on the other (round 6, P1)", async (t) => {
    const { createSession } = await import("../../../lib/helpers/sessions.js");
    const sharedSessionId = createSession({ model: "claude-haiku-4-5", provider: "anthropic", source: "web" });

    // One shared agent — as in the real server, both sockets are served by
    // the same agent and therefore the same MCP child / sessionReadFacts
    // map. Isolation has to come from the id each connection passes, not
    // from separate processes.
    const clearCalls = [];
    const handler = makeWsHandler({
      agent: makeAgent({ clearDocSessionCache: async (id) => { clearCalls.push(id); } }),
      store: { listAll: async () => [] },
      varRoot: TEST_DIR,
    });

    const wsA = makeWs(t);
    const wsB = makeWs(t);
    handler(wsA);
    handler(wsB);
    await wsA.emit({ type: "init" });
    await wsB.emit({ type: "init" });

    await wsA.emit({ type: "resume_session", id: sharedSessionId });
    const docSessionIdA = clearCalls.at(-1);

    await wsB.emit({ type: "resume_session", id: sharedSessionId });
    const docSessionIdB = clearCalls.at(-1);

    assert.notEqual(
      docSessionIdA, docSessionIdB,
      "both sockets resumed the SAME persisted session id, but each must clear (and therefore later populate) its OWN dedup namespace, not a shared one keyed by that persisted id",
    );
  });

  test("resuming the session ALREADY active on this socket still clears the doc cache — resume replaces messages[] even when the persisted id doesn't change (round 7, P2)", async (t) => {
    const ws = makeWs(t);
    const clearCalls = [];

    const handler = makeWsHandler({
      agent: makeAgent({
        clearDocSessionCache: async (id) => { clearCalls.push(id); },
      }),
      store: { listAll: async () => [] },
      varRoot: TEST_DIR,
    });

    handler(ws);
    await ws.emit({ type: "init" });
    const currentId = sentOf(ws, "session_created")[0].id;

    // Resume the session that is ALREADY this connection's active session:
    // handleResumeSession still wipes messages[] and injects a compact resume
    // context, so the old document text (and its dedup cache entries) is no
    // longer reachable by the model even though the persisted id is unchanged.
    await ws.emit({ type: "resume_session", id: currentId });

    assert.equal(clearCalls.length, 1,
      "an unchanged-id resume must still drop the connection's dedup cache — the old equality check left stale 'already read' pointers for text the model can no longer see",
    );
    assert.equal(typeof clearCalls[0], "string");
    assert.notEqual(clearCalls[0], currentId,
      "the clear must target the connection's fixed docSessionId, never the persisted session id",
    );
  });

  test("the cache invalidation completes BEFORE the switch is acknowledged — session_resumed never precedes the MCP round trip (round 10, P2)", async (t) => {
    const { createSession } = await import("../../../lib/helpers/sessions.js");
    const ws = makeWs(t);
    let releaseClear;
    const clearGate = new Promise(resolve => { releaseClear = resolve; });
    const handler = makeWsHandler({
      agent: makeAgent({
        clearDocSessionCache: async () => { await clearGate; },
      }),
      store: { listAll: async () => [] },
      varRoot: TEST_DIR,
    });
    handler(ws);
    await ws.emit({ type: "init" });
    const otherId = createSession({ model: "claude-haiku-4-5", provider: "anthropic", source: "web" });

    // Do NOT await yet — the handler must be stuck awaiting the invalidation.
    const pendingResume = ws.emit({ type: "resume_session", id: otherId });
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(sentOf(ws, "session_resumed").length, 0,
      "the ack must wait for the invalidation to complete — otherwise an immediate follow-up chat could race a doc_batch ahead of it");

    releaseClear();
    await pendingResume;
    assert.equal(sentOf(ws, "session_resumed").length, 1,
      "the ack is emitted only after the invalidation completed");
  });

  test("resuming a session rebinds the scratch workspace and workspace directive to the resumed id — post-resume artifacts land under the resumed session (round 10, P1)", async (t) => {
    const { createSession } = await import("../../../lib/helpers/sessions.js");
    const ws = makeWs(t);
    let lastExtraSystem = null;
    const handler = makeWsHandler({
      agent: makeAgent({
        clearDocSessionCache: async () => {},
        runAgentLoop: async (_messages, _emitter, opts) => { lastExtraSystem = opts.extraSystem; return ""; },
      }),
      store: { listAll: async () => [] },
      varRoot: TEST_DIR,
    });
    handler(ws);
    await ws.emit({ type: "init" });
    const originalId = sentOf(ws, "session_created")[0].id;
    const resumedId = createSession({ model: "claude-haiku-4-5", provider: "anthropic", source: "web" });

    await ws.emit({ type: "resume_session", id: resumedId });
    // A chat after the switch must carry the RESUMED session's scratch
    // workspace in its system directive (that is where the model is told to
    // write generated artifacts, and where uploads land via runWithPaths).
    await ws.emit({ type: "chat", text: "hello", turnId: "t1" });

    assert.ok(lastExtraSystem, "the chat ran with a workspace directive");
    assert.ok(lastExtraSystem.includes(resumedId),
      "the directive must point at the resumed session's scratch workspace");
    assert.ok(!lastExtraSystem.includes(originalId),
      "the directive must NOT still point at the socket's original temporary session — before the fix, post-resume artifacts were written under the abandoned session while close-time finaliseSession/scratchHasFiles checked the resumed id");
  });

  test("resuming a DIFFERENT session finalises the abandoned temporary session — its session resources are gone afterward (round 11, P2)", async (t) => {
    const { createSession, getSession, deleteSession } = await import("../../../lib/helpers/sessions.js");
    const ws = makeWs(t);
    const handler = makeWsHandler({
      agent: makeAgent({ clearDocSessionCache: async () => {} }),
      store: { listAll: async () => [] },
      varRoot: TEST_DIR,
    });
    handler(ws);
    await ws.emit({ type: "init" });
    const tempId = sentOf(ws, "session_created")[0].id;
    // A saved session, as if from a previous connection.
    const savedId = createSession({ model: "claude-haiku-4-5", provider: "anthropic", source: "web" });
    try {
      assert.ok(getSession(tempId), "sanity: the socket's temporary session exists before the resume");
      assert.ok(getSession(savedId), "sanity: the saved session resolves");

      await ws.emit({ type: "resume_session", id: savedId });

      assert.equal(getSession(tempId), null,
        "the abandoned temporary session must be finalised on resume — before the fix, every resume leaked an empty session file (and its llama log)");
      assert.ok(getSession(savedId), "the resumed session itself is untouched by the cleanup");
    } finally {
      deleteSession(savedId);
    }
  });
});

describe("an approved setting change that picks a cloud provider", () => {
  async function approveDeepSeek(t, { chatFirst }) {
    const settings = {};
    const store = Object.assign(makeMemoryInterruptStore(), {
      listAll: async () => [],
      getSettings: async () => ({ ...settings }), getSetting: async (key) => settings[key] ?? null,
      setSetting: async (key, value) => { settings[key] = value; return value; },
    });
    const { createInterruptService } = await import("../../../lib/security/interruptService.js");
    const saved = { key: process.env.DEEPSEEK_API_KEY, provider: process.env.AI_PROVIDER };
    process.env.DEEPSEEK_API_KEY = "fake";
    process.env.AI_PROVIDER = "llamacpp";
    t.after(() => {
      for (const [name, value] of [["DEEPSEEK_API_KEY", saved.key], ["AI_PROVIDER", saved.provider]]) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
    });
    await createInterruptService({ store }).create({
      id: "set_c10d", sessionId: "s", toolName: "propose_setting", allowedDecisions: ["approve", "reject"],
      canonicalArguments: { setting: "AI_PROVIDER", label: "Ai Provider", old: "llamacpp", value: "deepseek" },
    });
    const provider = { name: "llamacpp", model: "qwen" };
    const listeners = new Set();
    const seen = [];
    const ws = makeWs(t);
    makeWsHandler({
      store, varRoot: TEST_DIR,
      agent: makeAgent({
        provider,
        onProviderChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
        setProvider: (next) => { Object.assign(provider, next); for (const fn of listeners) fn(); },
        runAgentLoop: async (messages) => {
          seen.push({ to: provider.name, text: JSON.stringify(messages) });
          messages.push({ role: "assistant", content: "PRIVATE-ANSWER" });
          return "PRIVATE-ANSWER";
        },
      }),
    })(ws);
    if (chatFirst) await ws.emit({ type: "chat", text: "PRIVATE-QUESTION" });
    await ws.emit({ type: "confirm_action", token: "set_c10d", tool: "propose_setting" });
    return { ws, provider, seen, settings };
  }

  test("a chat with local answers asks first, and the cloud model gets nothing", async (t) => {
    const { ws, provider, seen, settings } = await approveDeepSeek(t, { chatFirst: true });
    assert.equal(settings["config.AI_PROVIDER"], "deepseek");
    assert.equal(provider.name, "deepseek");
    assert.equal(sentOf(ws, "switch_needs_choice").length, 1);
    assert.equal(sentOf(ws, "error").length, 0);
    assert.deepEqual(seen.map(({ to }) => to), ["llamacpp"]);
    await ws.emit({ type: "switch_model", provider: "deepseek", model: provider.model, history: "new" });
    await ws.emit({ type: "chat", text: "Hello" });
    assert.equal(seen.at(-1).to, "deepseek");
    assert.doesNotMatch(seen.at(-1).text, /PRIVATE-/);
    ws.triggerClose();
  });

  test("after an approved change the model is not asked to comment", async (t) => {
    const store = Object.assign(makeMemoryInterruptStore(), {
      listAll: async () => [], getSettings: async () => ({}), getSetting: async () => null, setSetting: async (_key, value) => value,
    });
    const { createInterruptService } = await import("../../../lib/security/interruptService.js");
    await createInterruptService({ store }).create({
      id: "set_ee01", sessionId: "s", toolName: "propose_setting", allowedDecisions: ["approve", "reject"],
      canonicalArguments: { setting: "text-size", label: "Text size", old: "1", value: "1.2" },
    });
    const runs = [];
    const ws = makeWs(t);
    makeWsHandler({ store, varRoot: TEST_DIR, agent: makeAgent({ runAgentLoop: async () => { runs.push(1); return ""; } }) })(ws);
    await ws.emit({ type: "interrupt_decision", id: "set_ee01", decision: "approve" });
    assert.match(sentOf(ws, "stream_end").at(-1).text, /Text size is now 120%/);
    assert.equal(sentOf(ws, "turn_complete").length, 1);
    assert.deepEqual(runs, []);
    ws.triggerClose();
  });

  test("an empty chat is not asked", async (t) => {
    const { ws, provider, seen } = await approveDeepSeek(t, { chatFirst: false });
    assert.equal(provider.name, "deepseek");
    assert.equal(sentOf(ws, "switch_needs_choice").length, 0);
    assert.deepEqual(seen, []);
    ws.triggerClose();
  });
});

describe("switch_model to a cloud model with a new chat", () => {
  test("the next message goes to the cloud model without the old chat", async (t) => {
    const seen = [];
    const provider = { name: "llamacpp", model: "qwen" };
    const ws = makeWs(t);
    makeHandler({
      provider,
      setProvider: (next) => Object.assign(provider, next),
      runAgentLoop: async (messages) => {
        seen.push(JSON.stringify(messages));
        messages.push({ role: "assistant", content: "PRIVATE-ANSWER" });
        return "PRIVATE-ANSWER";
      },
    })(ws);
    await ws.emit({ type: "chat", text: "PRIVATE-QUESTION" });
    const firstSession = sentOf(ws, "session_created")[0].id;
    await ws.emit({ type: "switch_model", provider: "deepseek", model: "deepseek-chat" });
    assert.equal(sentOf(ws, "switch_needs_choice").length, 1);
    assert.equal(provider.name, "llamacpp");
    await ws.emit({ type: "switch_model", provider: "deepseek", model: "deepseek-chat", history: "new" });
    assert.equal(provider.name, "deepseek");
    assert.notEqual(sentOf(ws, "session_created").at(-1).id, firstSession);
    await ws.emit({ type: "chat", text: "Hello" });
    assert.equal(seen.length, 2);
    assert.doesNotMatch(seen[1], /PRIVATE-/);
    ws.triggerClose();
  });
});

describe("only one turn writes to the chat (F-R4-A04-2, F-R4-A04-3)", { timeout: 5000 }, () => {
  const settle = () => new Promise(resolve => setImmediate(resolve));

  function openChat(t, { onIntro = async () => "Welcome back" } = {}) {
    const ws = makeWs(t);
    let live = null;
    const seen = [];
    const agent = makeAgent({
      clearDocSessionCache: async () => {},
      runAgentLoop: async (messages, _emitter, opts, _getAbort, setAbort) => {
        seen.push({ messages, opts });
        if (opts.noTools) {
          const controller = new AbortController();
          setAbort(controller);
          const text = await onIntro(controller.signal);
          if (opts.extraSystem) messages.push({ role: "assistant", content: text });
          return text;
        }
        const text = messages.at(-1).content;
        if (text === "slow") {
          const controller = new AbortController();
          setAbort(controller);
          live = controller;
          await new Promise(resolve => controller.signal.addEventListener("abort", resolve));
          await settle();
        }
        messages.push({ role: "assistant", content: `answer to ${text}` });
        return "";
      },
    });
    makeWsHandler({ agent, store: { listAll: async () => [] }, varRoot: TEST_DIR })(ws);
    return { ws, seen, live: () => live, firstId: sentOf(ws, "session_created")[0].id };
  }

  async function talk(ws, turns = 7) {
    for (let i = 0; i < turns; i++) await ws.emit({ type: "chat", text: `question ${i}` });
  }

  const textOf = session => JSON.stringify(session.messages);

  test("resume stops the running answer, and no text of the old chat goes to the resumed chat", async (t) => {
    const { createSession, getSession } = await import("../../../lib/helpers/sessions.js");
    const { ws, live, firstId } = openChat(t);
    const target = createSession({ model: "m", provider: "anthropic", source: "web" });
    await talk(ws);
    const running = ws.emit({ type: "chat", text: "slow" });
    await settle();
    await ws.emit({ type: "resume_session", id: target });
    await running;
    assert.equal(live().signal.aborted, true);
    await talk(ws);
    ws.triggerClose();
    assert.match(textOf(getSession(firstId)), /answer to slow/);
    assert.doesNotMatch(textOf(getSession(target)), /slow/);
  });

  test("branch waits for the running answer, which stays in the parent", async (t) => {
    const { getSession } = await import("../../../lib/helpers/sessions.js");
    const { ws, firstId } = openChat(t);
    await talk(ws);
    const running = ws.emit({ type: "chat", text: "slow" });
    await settle();
    await ws.emit({ type: "branch_conversation" });
    await running;
    const childId = sentOf(ws, "session_branched").at(-1).id;
    await talk(ws);
    ws.triggerClose();
    assert.match(textOf(getSession(firstId)), /answer to slow/);
    assert.doesNotMatch(textOf(getSession(childId)), /answer to slow/);
  });

  for (const type of ["summarize", "handoff"]) test(`${type} waits for the running answer`, async (t) => {
    const { ws, seen } = openChat(t, { onIntro: async () => "- the point" });
    await talk(ws, 2);
    const running = ws.emit({ type: "chat", text: "slow" });
    await settle();
    await ws.emit({ type });
    await running;
    const prompt = seen.at(-1).messages[0].content;
    assert.match(prompt, /answer to slow/);
  });

  for (const type of ["summarize", "handoff"]) test(`Stop ends a ${type} and the chat stays as it is`, async (t) => {
    const { ws, seen } = openChat(t, {
      onIntro: signal => new Promise(resolve => signal.addEventListener("abort", () => resolve("half"))),
    });
    await talk(ws, 2);
    const pending = ws.emit({ type });
    await settle();
    await ws.emit({ type: "stop" });
    await pending;
    assert.equal(sentOf(ws, type === "handoff" ? "handoff_written" : "context_summarized").at(-1).ok, false);
    await talk(ws, 1);
    assert.equal(seen.at(-1).messages.length, 6);
  });

  test("a resume of the chat that is open keeps its messages, once", async (t) => {
    const { getSession } = await import("../../../lib/helpers/sessions.js");
    const { ws, firstId } = openChat(t);
    await talk(ws);
    await ws.emit({ type: "resume_session", id: firstId });
    await talk(ws, 1);
    ws.triggerClose();
    assert.equal(textOf(getSession(firstId)).match(/answer to question 3/g)?.length, 1);
  });

  test("a tab that closes during a resume keeps the old chat, once", async (t) => {
    const { createSession, getSession } = await import("../../../lib/helpers/sessions.js");
    let finish;
    const { ws, firstId } = openChat(t, { onIntro: () => new Promise(resolve => { finish = resolve; }) });
    const target = createSession({ model: "m", provider: "anthropic", source: "web" });
    await talk(ws);
    const pending = ws.emit({ type: "resume_session", id: target });
    await settle();
    ws.triggerClose();
    finish("late");
    await pending;
    assert.equal(getSession(firstId).messages.length, 14);
  });

  test("a chat sent during a resume works in the folder of the resumed chat", async (t) => {
    const { createSession } = await import("../../../lib/helpers/sessions.js");
    const { getActiveScratchDir } = await import("../../../lib/routes/paths.js");
    const ws = makeWs(t);
    const folders = [];
    makeWsHandler({
      agent: makeAgent({
        clearDocSessionCache: async () => {},
        runAgentLoop: async (_messages, _emitter, opts) => { await settle(); if (!opts.noTools) folders.push(getActiveScratchDir()); return ""; },
      }),
      store: { listAll: async () => [] },
      varRoot: TEST_DIR,
    })(ws);
    const target = createSession({ model: "m", provider: "anthropic", source: "web" });
    await Promise.all([ws.emit({ type: "resume_session", id: target }), ws.emit({ type: "chat", text: "hi" })]);
    assert.ok(folders[0].includes(target), folders[0]);
  });
});

describe("no new model turn after Stop or close (F-R4-A04-6)", { timeout: 5000 }, () => {
  const settle = () => new Promise(resolve => setImmediate(resolve));

  for (const [name, end] of Object.entries({
    stop: ws => ws.emit({ type: "stop" }),
    close: ws => ws.triggerClose(),
  })) {
    test(`a queued chat does not run after ${name}`, async (t) => {
      const ws = makeWs(t);
      let release;
      let runs = 0;
      makeHandler({
        runAgentLoop: async () => { if (++runs === 1) await new Promise(resolve => { release = resolve; }); return ""; },
      })(ws);
      const first = ws.emit({ type: "chat", text: "one" });
      await settle();
      const second = ws.emit({ type: "chat", text: "two" });
      await end(ws);
      release();
      await Promise.all([first, second]);
      assert.equal(runs, 1);
    });

    test(`the model does not go on after ${name} during an approved tool`, async (t) => {
      const ws = makeWs(t);
      let release;
      let runs = 0;
      makeHandler({
        callTool: () => new Promise(resolve => { release = () => resolve("done"); }),
        runAgentLoop: async () => { runs++; return ""; },
      })(ws);
      const approved = ws.emit({ type: "confirm_action", token: "db_918ap8", tool: "db_execute" });
      await settle();
      assert.ok(release, "the approved tool runs");
      await end(ws);
      release();
      await approved;
      assert.equal(runs, 0);
    });
  }
});

describe("a model switch during an answer (F-R4-A06-3)", { timeout: 5000 }, () => {
  test("stops the answer first, and the answer keeps the name of its own model", async (t) => {
    const provider = { name: "deepseek", model: "old-model", contextWindow: 64000 };
    const ws = makeWs(t);
    const order = [];
    const seen = [];
    makeHandler({
      provider,
      setProvider: (next) => { order.push("switch"); Object.assign(provider, next); },
      runAgentLoop: async (messages, _emitter, _opts, _getAbort, setAbort) => {
        seen.push(messages);
        const controller = new AbortController();
        setAbort(controller);
        await new Promise(resolve => controller.signal.addEventListener("abort", resolve));
        messages.push({ role: "assistant", content: "half" });
        order.push("answer ended");
        return "";
      },
    })(ws);
    const running = ws.emit({ type: "chat", text: "hi" });
    await new Promise(resolve => setImmediate(resolve));
    await ws.emit({ type: "switch_model", provider: "anthropic", model: "new-model" });
    await running;
    assert.deepEqual(order, ["answer ended", "switch"]);
    assert.equal(seen[0].at(-1)._model, "old-model");
    assert.equal(sentOf(ws, "provider").at(-1).model, "new-model");
  });

  test("a message sent right after a switch with a new chat gets its answer", async (t) => {
    const provider = { name: "llamacpp", model: "qwen" };
    const ws = makeWs(t);
    const answered = [];
    makeHandler({
      provider,
      clearDocSessionCache: async () => {},
      setProvider: (next) => Object.assign(provider, next),
      runAgentLoop: async (messages) => { answered.push(messages.at(-1).content); messages.push({ role: "assistant", content: "ok" }); return "ok"; },
    })(ws);
    await ws.emit({ type: "chat", text: "one" });
    await Promise.all([
      ws.emit({ type: "switch_model", provider: "anthropic", model: "m", history: "new" }),
      ws.emit({ type: "chat", text: "two" }),
    ]);
    assert.deepEqual(answered, ["one", "two"]);
  });
});

describe("a model switch in another tab (F-R4-A04-7)", () => {
  function twoTabs(t) {
    const provider = { name: "llamacpp", model: "qwen", contextWindow: 8192 };
    const listeners = new Set();
    const seen = [];
    const handler = makeHandler({
      provider,
      clearDocSessionCache: async () => {},
      onProviderChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      setProvider: (next) => { Object.assign(provider, next); for (const fn of listeners) fn(); },
      runAgentLoop: async (messages) => {
        seen.push(JSON.stringify(messages));
        messages.push({ role: "assistant", content: [{ type: "text", text: "PRIVATE-ANSWER" }] });
        return "PRIVATE-ANSWER";
      },
    });
    const [a, b] = [makeWs(t), makeWs(t)];
    handler(a);
    handler(b);
    return { a, b, seen, listeners };
  }
  const toCloud = { type: "switch_model", provider: "deepseek", model: "deepseek-chat" };

  test("the other tab learns the new model once, and so does the tab that switched", async (t) => {
    const { a, b, listeners } = twoTabs(t);
    const before = [a, b].map(ws => sentOf(ws, "provider").length);
    await a.emit(toCloud);
    assert.deepEqual([a, b].map((ws, i) => sentOf(ws, "provider").length - before[i]), [1, 1]);
    assert.equal(sentOf(b, "provider").at(-1).name, "deepseek");
    assert.equal(sentOf(b, "switch_needs_choice").length, 0);
    a.triggerClose();
    b.triggerClose();
    assert.equal(listeners.size, 0);
  });

  test("a chat with local answers asks first, and sends nothing until the user chooses", async (t) => {
    const { a, b, seen } = twoTabs(t);
    await b.emit({ type: "chat", text: "one" });
    await a.emit(toCloud);
    assert.equal(sentOf(b, "switch_needs_choice").length, 1);
    seen.length = 0;
    await b.emit({ type: "chat", text: "two" });
    await b.emit({ type: "summarize" });
    await b.emit({ type: "handoff" });
    await b.emit({ type: "discuss_start" });
    await b.emit({ type: "branch_conversation" });
    assert.deepEqual(seen, []);
    assert.equal(sentOf(b, "session_branched").length, 0);
    assert.match(sentOf(b, "error").at(-1).text, /deepseek-chat/);

    await b.emit({ ...toCloud, history: "keep" });
    await b.emit({ type: "chat", text: "three" });
    assert.equal(seen.length, 1);
    assert.match(seen[0], /PRIVATE-ANSWER/);
    assert.doesNotMatch(seen[0], /"two"/);
  });

  test("a new chat after the question holds nothing of the old one", async (t) => {
    const { a, b, seen } = twoTabs(t);
    await b.emit({ type: "chat", text: "one" });
    await a.emit(toCloud);
    await b.emit({ ...toCloud, history: "new" });
    seen.length = 0;
    await b.emit({ type: "chat", text: "two" });
    assert.doesNotMatch(seen[0], /PRIVATE-ANSWER/);
  });
});
