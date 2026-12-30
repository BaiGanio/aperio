import "#require-box";
import { describe, test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import logger from "../../../lib/helpers/logger.js";
import { adoptThinking, createTurn } from "../../../lib/agent/providers/turn-kit.js";
import { TOOL_REPEAT_LIMIT, TURN_STEP_NUDGE, TOOL_REPEAT_NUDGE } from "../../../lib/tools/executor.js";

const saved = process.env.APERIO_TURN_MAX_TOOL_STEPS;
afterEach(() => {
  mock.restoreAll();
  if (saved === undefined) delete process.env.APERIO_TURN_MAX_TOOL_STEPS;
  else process.env.APERIO_TURN_MAX_TOOL_STEPS = saved;
});

function makeTurn(overrides = {}) {
  const sent = [];
  let current = null;
  const turn = createTurn({
    emitter: { send: (e) => sent.push(e) },
    getAbort: () => current,
    setAbort: (c) => { current = c; },
    provider: { model: "m1" },
    label: "test",
    ...overrides,
  });
  return { turn, sent, abort: () => current?.abort() };
}

const toolPair = (id) => [
  { role: "assistant", content: [{ type: "tool_use", id, name: "recall", input: { q: "same" } }] },
  { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "r" }] },
];

describe("createTurn", () => {
  test("beginPass sets a fresh controller, resets usage and keeps the high-water mark", () => {
    const { turn } = makeTurn();
    assert.equal(turn.beginPass(), true);
    turn.usage.input_tokens = 50;
    assert.equal(turn.beginPass(), true);
    assert.equal(turn.tokenHWM, 50);
    assert.equal(turn.usage.input_tokens, 0);
    assert.ok(turn.controller instanceof AbortController);
  });

  test("an abort marks the turn cancelled and the next beginPass refuses", () => {
    const { turn, abort } = makeTurn();
    turn.beginPass();
    abort();
    assert.equal(turn.cancelled, true);
    assert.equal(turn.beginPass(), false);
  });

  test("makeUsage shapes the usage object", () => {
    const { turn } = makeTurn({ makeUsage: () => ({ input_tokens: 0, extra: 0 }) });
    turn.beginPass();
    assert.deepEqual(turn.usage, { input_tokens: 0, extra: 0 });
  });

  test("endEmpty sends an empty stream_end and returns an empty string", () => {
    const { turn, sent } = makeTurn();
    assert.equal(turn.endEmpty(), "");
    assert.deepEqual(sent.map((e) => [e.type, e.text]), [["stream_end", ""]]);
  });

  test("emitError sends start, warning token and end; started skips the start", () => {
    const { turn, sent } = makeTurn();
    assert.equal(turn.emitError("bad"), "bad");
    assert.equal(turn.emitError("worse", { started: true, prefix: "⚠️ X error: ", endText: "partial" }), "worse");
    assert.deepEqual(sent.map((e) => [e.type, e.text]), [
      ["stream_start", undefined], ["token", "⚠️ bad"], ["stream_end", "bad"],
      ["token", "⚠️ X error: worse"], ["stream_end", "partial"],
    ]);
  });

  test("requestFailed: AbortError ends empty, timeout says Request timeout, other errors log", () => {
    const warns = [], errors = [];
    mock.method(logger, "warn", (...a) => warns.push(a[0]));
    mock.method(logger, "error", (...a) => errors.push(a[0]));
    const { turn, sent } = makeTurn();
    assert.equal(turn.requestFailed(Object.assign(new Error("x"), { name: "AbortError" })), "");
    assert.equal(turn.requestFailed(Object.assign(new Error("t"), { isTimeout: true }), { timeoutMs: 2000 }), "Request timeout");
    assert.equal(turn.requestFailed(new Error("boom")), "boom");
    assert.match(warns[0], /\[test\] request timed out after 2s/);
    assert.match(errors[0], /\[test\] request failed: boom/);
    assert.deepEqual(sent.filter((e) => e.type === "token").map((e) => e.text), ["⚠️ Request timeout", "⚠️ boom"]);
  });

  test("afterToolPass caps tool steps once and sets the step nudge", () => {
    process.env.APERIO_TURN_MAX_TOOL_STEPS = "2";
    mock.method(logger, "warn", () => {});
    const { turn, sent } = makeTurn();
    turn.beginPass();
    assert.equal(turn.afterToolPass([]), null);
    assert.equal(turn.forceAnswerOnly, false);
    assert.equal(turn.afterToolPass([]), null);
    assert.equal(turn.afterToolPass([]), null);
    const capped = sent.filter((e) => e.type === "tool_step_limit");
    assert.deepEqual(capped, [{ type: "tool_step_limit", steps: 2, limit: 2, model: "m1" }]);
    assert.equal(turn.forceAnswerOnly, true);
    assert.equal(turn.answerOnlyNudge, TURN_STEP_NUDGE);
  });

  test("afterToolPass ends the turn when it was cancelled", () => {
    const { turn, sent, abort } = makeTurn();
    turn.beginPass();
    abort();
    assert.equal(turn.afterToolPass([]), "");
    assert.equal(sent.at(-1).type, "stream_end");
  });

  test("afterToolPass returns empty and clears a pending confirm", () => {
    const emitter = { send: () => {}, _confirmPending: true };
    const turn = createTurn({ emitter, getAbort: () => null, setAbort: () => {}, provider: { model: "m1" }, label: "t" });
    turn.beginPass();
    assert.equal(turn.afterToolPass([]), "");
    assert.equal("_confirmPending" in emitter, false);
    assert.equal(turn.toolSteps, 0);
  });

  test("runToolCalls calls tools in order and reuses a cached result", async () => {
    const warns = [];
    mock.method(logger, "warn", (m) => warns.push(m));
    const { turn, sent } = makeTurn();
    const callTool = mock.fn(async (name, input) => `${name}:${input.q}`);
    const results = await turn.runToolCalls([
      { id: "a", name: "recall", input: { q: "1" }, cached: null },
      { id: "b", name: "recall", input: { q: "2" }, cached: "old" },
    ], callTool, { announce: true });
    assert.equal(callTool.mock.callCount(), 1);
    assert.deepEqual(results[0], { type: "tool_result", tool_use_id: "a", content: "recall:1" });
    assert.equal(results[1].tool_use_id, "b");
    assert.match(String(results[1].content), /old/);
    assert.match(warns[0], /\[test\] duplicate tool call "recall"/);
    assert.deepEqual(sent.map((e) => e.type), ["tool", "tool"]);
  });

  test("afterToolPass stops repeated identical tool calls", () => {
    mock.method(logger, "warn", () => {});
    const messages = [];
    for (let i = 0; i < TOOL_REPEAT_LIMIT; i++) messages.push(...toolPair(`c${i}`));
    const guarded = makeTurn();
    guarded.turn.beginPass();
    guarded.turn.afterToolPass(messages);
    assert.deepEqual(guarded.sent.filter((e) => e.type === "tool_repeat_break"), [{ type: "tool_repeat_break", repeats: TOOL_REPEAT_LIMIT, model: "m1" }]);
    assert.equal(guarded.turn.forceAnswerOnly, true);
    assert.equal(guarded.turn.answerOnlyNudge, TOOL_REPEAT_NUDGE);
  });
});

describe("adoptThinking", () => {
  test("marks the model as thinking and tells the client once", () => {
    const sent = [];
    const state = { thinks: false };
    const provider = { name: "llamacpp", model: "org/New-GGUF:Q4" };
    adoptThinking({ state, provider, emitter: { send: (e) => sent.push(e) } });
    adoptThinking({ state, provider, emitter: { send: (e) => sent.push(e) } });
    assert.equal(state.thinks, true);
    assert.deepEqual(sent, [{ type: "provider", name: "llamacpp", model: "org/New-GGUF:Q4", thinks: true, thinking: { mode: "always", on: true } }]);
  });

  test("does nothing for a model already known to think", () => {
    const sent = [];
    adoptThinking({ state: { thinks: true }, provider: { name: "llamacpp", model: "m" }, emitter: { send: (e) => sent.push(e) } });
    assert.deepEqual(sent, []);
  });
});

describe("createTurn — stop and timeout (F-R4-A17-1)", () => {
  test("after a stop in the first tool, the second does not run and still gets a result", async () => {
    const { turn, abort } = makeTurn();
    turn.beginPass();
    const callTool = mock.fn(async () => { abort(); return "done"; });
    const results = await turn.runToolCalls([{ id: "a", name: "one", input: {} }, { id: "b", name: "two", input: {} }], callTool);
    assert.equal(callTool.mock.callCount(), 1);
    assert.deepEqual(results.map(result => result.tool_use_id), ["a", "b"]);
    assert.match(results[1].content, /not run/i);
  });

  test("a request timeout shows an error; a user stop does not", () => {
    mock.method(logger, "warn", () => {});
    const { turn } = makeTurn();
    const aborted = (extra) => Object.assign(new Error("aborted"), { name: "AbortError" }, extra);
    assert.equal(turn.requestFailed(aborted({ isTimeout: true }), { timeoutMs: 1000 }), "Request timeout");
    assert.equal(turn.requestFailed(aborted(), {}), "");
  });
});
