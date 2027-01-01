import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createBootOnce } from "../../../lib/server/bootOnce.js";
import { createCleanupList } from "../../../lib/server/cleanup.js";

describe("a start that fails (F-R4-A01-3)", () => {
  test("shows its error, and a second call starts again", async () => {
    const failures = [];
    let runs = 0;
    const boot = createBootOnce({
      boot: async () => { if (++runs === 1) throw new Error("no engine"); },
      isReady: () => false,
      onFailure: async (err) => { failures.push(err.message); },
    });

    await assert.rejects(boot.bootOnce(), /no engine/);
    assert.equal(boot.error.message, "no engine");
    assert.deepEqual(failures, ["no engine"]);

    await boot.bootOnce();
    assert.equal(runs, 2);
    assert.equal(boot.error, null);
  });

  test("the error is shown only after the cleanup, so a new start cannot meet the old one", async () => {
    let endCleanup;
    const boot = createBootOnce({
      boot: async () => { throw new Error("no engine"); },
      isReady: () => false,
      onFailure: () => new Promise((resolve) => { endCleanup = resolve; }),
    });
    const first = boot.bootOnce();
    first.catch(() => {});
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(boot.error, null);
    assert.equal(boot.bootOnce(), first);
    endCleanup();
    await assert.rejects(first);
    assert.ok(boot.error);
    assert.equal(boot.running, null);
  });

  test("calls at the same time share one start, and a ready app does not start again", async () => {
    let runs = 0;
    let ready = false;
    const boot = createBootOnce({ boot: async () => { runs++; ready = true; }, isReady: () => ready, onFailure: async () => {} });
    await Promise.all([boot.bootOnce(), boot.bootOnce()]);
    await boot.bootOnce();
    assert.equal(runs, 1);
  });
});

describe("the cleanup after a failed start (F-R4-A01-4)", () => {
  test("runs the newest step first, once, and continues after an error", async () => {
    const calls = [];
    const cleanup = createCleanupList();
    cleanup.add("store", () => calls.push("store"));
    cleanup.add("engine", async () => { calls.push("engine"); throw new Error("already gone"); });
    cleanup.add("agent", () => calls.push("agent"));
    await cleanup.run();
    await cleanup.run();
    assert.deepEqual(calls, ["agent", "engine", "store"]);
  });
});
