import "#require-box";
import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as nextTick } from "node:timers/promises";
import logger from "../../../lib/helpers/logger.js";
import { createInterruptPruner } from "../../../lib/workers/interrupt-prune.js";

const HOUR = 60 * 60 * 1000;
const savedRetention = process.env.SESSION_RETENTION_DAYS;

afterEach(() => {
  if (savedRetention === undefined) delete process.env.SESSION_RETENTION_DAYS;
  else process.env.SESSION_RETENTION_DAYS = savedRetention;
});

function fakeStore(overrides = {}) {
  const calls = [];
  const step = (name, answer) => async before => { calls.push([name, before]); return answer; };
  return {
    calls,
    expireAgentInterrupts: step("expire", 0),
    failLostAgentInterrupts: step("fail", []),
    pruneAgentInterrupts: step("prune", 0),
    ...overrides,
  };
}

describe("interrupt clean-up worker (F-R4-A17-7)", () => {
  test("cleans at the start, then every hour, and stops", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: new Date("2026-06-01T12:00:00.000Z") });
    process.env.SESSION_RETENTION_DAYS = "10";
    const store = fakeStore();
    const worker = createInterruptPruner({ store });
    await nextTick();
    assert.deepEqual(store.calls, [
      ["expire", "2026-06-01T12:00:00.000Z"],
      ["fail", "2026-06-01T11:00:00.000Z"],
      ["prune", "2026-05-22T12:00:00.000Z"],
    ]);
    t.mock.timers.tick(HOUR);
    await nextTick();
    assert.equal(store.calls.length, 6);
    worker.stop();
    t.mock.timers.tick(HOUR);
    await nextTick();
    assert.equal(store.calls.length, 6);
  });

  test("names each action with an unknown end in the log", async (t) => {
    const warn = t.mock.method(logger, "warn", () => {});
    const store = fakeStore({ failLostAgentInterrupts: async () => [{ id: "wr_1", tool_name: "write_file" }] });
    createInterruptPruner({ store }).stop();
    await nextTick();
    assert.equal(warn.mock.callCount(), 1);
    assert.match(warn.mock.calls[0].arguments[0], /write_file \(wr_1\).*unknown/);
  });

  test("a store error is logged and does not escape", async (t) => {
    const error = t.mock.method(logger, "error", () => {});
    createInterruptPruner({ store: fakeStore({ expireAgentInterrupts: async () => { throw new Error("locked"); } }) }).stop();
    await nextTick();
    assert.equal(error.mock.callCount(), 1);
  });

  test("does nothing with a store that has no interrupts", () => {
    assert.doesNotThrow(() => createInterruptPruner({ store: {} }).stop());
  });
});
