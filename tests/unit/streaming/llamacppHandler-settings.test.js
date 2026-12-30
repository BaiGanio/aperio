import "#require-box";
import { describe, test, mock, before } from "node:test";
import assert from "node:assert/strict";

let LlamaCppStreamHandler;
before(async () => {
  process.env.LLAMACPP_STREAM_IDLE_TIMEOUT_MS = "abc";
  process.env.LLAMACPP_THINKING_TIMEOUT_MS = "not-a-number";
  ({ LlamaCppStreamHandler } = await import("../../../lib/streaming/llamacppHandler.js"));
});

const noopAdapter = () => ({
  thinks: false,
  createState: () => ({}),
  processDelta: (delta) => ({ contentToken: delta.content ?? null }),
  stripReasoning: (text) => text,
});

describe("timeout settings — invalid values fall back to the documented defaults", () => {
  test("a nonnumeric idle timeout still ends a stalled stream instead of spinning", async (t) => {
    // parseInt("abc") is NaN. An unnormalized NaN makes setTimeout fire
    // immediately AND poisons the remaining-idle arithmetic, so the read loop
    // spins on the same pending read forever: no stall reported, no cutoff,
    // one core pinned. This test hangs (and times out) if that regresses.
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const cancel = mock.fn(async () => {});
    const response = {
      body: { getReader: () => ({ read: () => new Promise(() => {}), cancel }) },
    };
    const h = new LlamaCppStreamHandler(response, { send: mock.fn() }, noopAdapter(), mock.fn(), { name: "test-provider" });

    const resultPromise = h.process();
    t.mock.timers.tick(120_000); // the documented default, not the bad setting
    const result = await resultPromise;

    assert.match(h.streamError, /stalled — no data received for 120s/);
    assert.equal(cancel.mock.calls.length, 1);
    assert.equal(result.text, "");
  });

  test("a nonnumeric thinking timeout falls back to the 180s default", () => {
    const response = { body: { getReader: () => ({ read: () => new Promise(() => {}) }) } };
    const h = new LlamaCppStreamHandler(response, { send: mock.fn() }, noopAdapter(), mock.fn(), { name: "test-provider" });
    assert.equal(h.thinkingTimeoutMs, 180_000);
  });

  test("a caller-supplied budget that is not a usable number disables the guard rather than arming it", () => {
    // The cutoff cancels and discards a turn, so nonsense must fail safe.
    const response = { body: { getReader: () => ({ read: () => new Promise(() => {}) }) } };
    const build = (budget) => new LlamaCppStreamHandler(
      response, { send: mock.fn() }, noopAdapter(), mock.fn(), { name: "test-provider" }, false, budget);

    assert.equal(build(NaN).thinkingTimeoutMs, 0);
    assert.equal(build(-5).thinkingTimeoutMs, 0);
    assert.equal(build(0).thinkingTimeoutMs, 0, "0 stays 0 — the documented way to disable it");
    assert.equal(build(1000).thinkingTimeoutMs, 1000);
  });
});

describe("timeout settings are read at call time", () => {
  const withEnv = async (vars, fn) => {
    const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    Object.assign(process.env, vars);
    try { return await fn(); }
    finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
  };

  test("an idle timeout set after import ends a stalled stream at the new value", (t) => withEnv({ LLAMACPP_STREAM_IDLE_TIMEOUT_MS: "5000" }, async () => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const response = { body: { getReader: () => ({ read: () => new Promise(() => {}), cancel: mock.fn(async () => {}) }) } };
    const h = new LlamaCppStreamHandler(response, { send: mock.fn() }, noopAdapter(), mock.fn(), { name: "test-provider" });
    const resultPromise = h.process();
    t.mock.timers.tick(5_000);
    await resultPromise;
    assert.match(h.streamError, /stalled — no data received for 5s/);
  }));

  test("a thinking timeout set after import is the new default budget", () => withEnv({ LLAMACPP_THINKING_TIMEOUT_MS: "90000" }, () => {
    const response = { body: { getReader: () => ({ read: () => new Promise(() => {}) }) } };
    const h = new LlamaCppStreamHandler(response, { send: mock.fn() }, noopAdapter(), mock.fn(), { name: "test-provider" });
    assert.equal(h.thinkingTimeoutMs, 90_000);
  }));
});
