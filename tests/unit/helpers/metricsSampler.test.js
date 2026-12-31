// tests/unit/helpers/metricsSampler.test.js
// The sampler owns its timer: it can be stopped, it never overlaps samples,
// and a stopped sampler stops touching the store.

import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { createMetricsSampler } from "../../../lib/helpers/metricsSampler.js";
import { parseProcessRows } from "../../../lib/helpers/engineUsage.js";

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

/** A promise the test can resolve by hand, used to park a sample mid-flight. */
function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

// Keeps a sample off `/usr/bin/vm_stat` and `sysctl`: spawning those on a busy
// CI runner is what made the timing-based version of the overlap test flaky.
const stubExec = async () => ({ stdout: "" });

describe("createMetricsSampler", () => {
  test("starts with a zeroed cache and fills it after a sample", async () => {
    const sampler = createMetricsSampler({ store: { counts: async () => ({ total: 7, embedded: 3 }) } });
    assert.deepEqual(sampler.getMetrics(), { rss: 0, heap: 0, cpu: 0, embedding_queue_size: 0 });

    await sampler.sample();
    const metrics = sampler.getMetrics();
    assert.equal(typeof metrics.rss, "number");
    assert.equal(typeof metrics.heap, "number");
    assert.equal(metrics.memories_total, 7);
    assert.equal(typeof metrics.cores, "number");
    assert.equal(typeof metrics.platform, "string");
  });

  test("survives a store whose counts() rejects", async () => {
    const sampler = createMetricsSampler({ store: { counts: async () => { throw new Error("db down"); } } });
    await sampler.sample();
    assert.equal(sampler.getMetrics().memories_total, 0);
    assert.equal(typeof sampler.getMetrics().rss, "number");
  });

  test("never runs overlapping samples", async () => {
    let concurrent = 0;
    let maxConcurrent = 0;
    let calls = 0;

    // Each sample parks inside counts() until the test opens its gate, so an
    // overlap is observed by construction instead of by waiting long enough to
    // catch one. Nothing below depends on wall-clock timing.
    const entered = [deferred(), deferred(), deferred(), deferred()];
    const gate    = [deferred(), deferred(), deferred(), deferred()];
    let index = 0;

    const store = {
      async counts() {
        const n = index++;
        calls += 1;
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        entered[n]?.resolve();
        await gate[n]?.promise;
        concurrent -= 1;
        return { total: 0, embedded: 0 };
      },
    };

    const sampler = createMetricsSampler({ store, intervalMs: 0, execImpl: stubExec });
    try {
      sampler.start();
      await entered[0].promise;    // the scheduled sample is parked inside counts()

      // The real overlap risk is an external caller (a route handler) arriving
      // while the loop's own sample is still running: it must join the in-flight
      // sample, not start a second one. collect() reaches store.counts()
      // synchronously, so a second entry has already been counted by the time
      // sample() returns — no waiting needed to see it.
      const joined = sampler.sample();
      assert.equal(maxConcurrent, 1, "samples must not overlap");

      gate[0].resolve();
      await joined;
      assert.equal(calls, 1, "the mid-flight caller must not start a second sample");

      await entered[1].promise;    // the loop goes on sampling by itself
      gate[1].resolve();
    } finally {
      sampler.stop();
      for (const g of gate) g.resolve();
    }

    assert.equal(maxConcurrent, 1, "samples must not overlap");
    assert.ok(calls >= 2, `expected repeated sampling, got ${calls}`);
  });

  test("stop() halts sampling and start() is idempotent", async () => {
    let calls = 0;
    const store = { counts: async () => { calls += 1; return { total: 0, embedded: 0 }; } };
    const sampler = createMetricsSampler({ store, intervalMs: 1 });
    sampler.start();
    sampler.start();             // second start must not add a second loop
    await tick(30);
    sampler.stop();
    assert.equal(sampler.isRunning, false);

    const after = calls;
    await tick(30);
    assert.equal(calls, after, "no samples may run after stop()");
  });

  test("concurrent sample() callers share one in-flight sample", async () => {
    let calls = 0;
    const store = { async counts() { calls += 1; await tick(10); return { total: 1, embedded: 1 }; } };
    const sampler = createMetricsSampler({ store });
    await Promise.all([sampler.sample(), sampler.sample(), sampler.sample()]);
    assert.equal(calls, 1);
  });
});

describe("local engine usage", () => {
  const ROUTER = "  100     1   6144   0:01.00 /opt/homebrew/bin/llama-server";
  const model = (time, rss = 2097152) => `  101   100 ${rss}   ${time} /opt/homebrew/bin/llama-server`;
  const OTHER = "  200     1 999999  50:00.00 /usr/bin/other tool";

  function engineSampler(listings, { pid = 100, platform = "linux" } = {}) {
    const calls = [];
    const execImpl = async (command, options) => {
      if (!command.includes("ps -axo")) return { stdout: "" };
      calls.push(options);
      const next = listings.shift();
      if (next instanceof Error) throw next;
      return { stdout: next.join("\n") };
    };
    const sampler = createMetricsSampler({ execImpl, platform, getEnginePid: () => pid });
    return { sampler, calls };
  }

  test("adds the engine and its children together", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    const { sampler, calls } = engineSampler([
      [ROUTER, model("1:00.00"), OTHER],
      [ROUTER, model("1:12.60"), OTHER],
    ]);
    assert.deepEqual((await sampler.sample()).engine, { cpu: null, rss: 2054 });
    t.mock.timers.setTime(1_002_000);
    assert.deepEqual((await sampler.sample()).engine, { cpu: 630, rss: 2054 });
    assert.equal(calls.length, 2, "one process listing for each sample");
    assert.ok(calls.every(({ timeout }) => timeout > 0));
  });

  test("reports no engine and lists no processes without an engine PID", async () => {
    const { sampler, calls } = engineSampler([], { pid: null });
    assert.equal((await sampler.sample()).engine, null);
    assert.equal(calls.length, 0);
  });

  test("lists no processes on Windows", async () => {
    const { sampler, calls } = engineSampler([], { platform: "win32" });
    assert.equal((await sampler.sample()).engine, null);
    assert.equal(calls.length, 0);
  });

  test("clears the engine when it ends between two samples", async () => {
    const { sampler } = engineSampler([[ROUTER, model("1:00.00")], [OTHER]]);
    assert.ok((await sampler.sample()).engine);
    assert.equal((await sampler.sample()).engine, null);
  });

  test("keeps the other metrics when the process listing fails", async () => {
    const { sampler } = engineSampler([new Error("timed out")]);
    const metrics = await sampler.sample();
    assert.equal(metrics.engine, null);
    assert.equal(typeof metrics.rss, "number");
  });

  test("ignores a stale PID that now belongs to another program", async () => {
    const { sampler } = engineSampler([[ROUTER, OTHER]], { pid: 200 });
    assert.equal((await sampler.sample()).engine, null);
  });
});

describe("parseProcessRows", () => {
  test("reads macOS and Linux CPU times", () => {
    const seconds = parseProcessRows([
      "1 0 10 81:41.63 /sbin/launchd",
      "2 1 10 01:02:03 llama-server",
      "3 1 10 2-01:02:03 llama-server",
      "not a process row",
    ].join("\n")).map(({ cpuSeconds }) => Math.round(cpuSeconds * 100) / 100);
    assert.deepEqual(seconds, [4901.63, 3723, 176523]);
  });
});
