import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { latencyStats, summarize } from "../../../lib/helpers/evalMetrics.js";

describe("latencyStats", () => {
  test("returns mean, stdev, p95, max and max event-loop lag", () => {
    const stats = latencyStats([100, 200, 300, 400, 5000], [3, 40, 7]);
    assert.equal(stats.n, 5);
    assert.equal(stats.meanMs, 1200);
    assert.equal(Math.round(stats.stdevMs), 2127);
    assert.equal(stats.p95Ms, 5000);
    assert.equal(stats.maxMs, 5000);
    assert.equal(stats.maxEventLoopLagMs, 40);
  });

  test("max is reported even when p95 hides the freeze", () => {
    const stats = latencyStats([...Array(99).fill(100), 9000], [1]);
    assert.equal(stats.p95Ms, 100);
    assert.equal(stats.maxMs, 9000);
  });

  test("one sample has no spread", () => {
    const stats = latencyStats([250]);
    assert.equal(stats.stdevMs, 0);
    assert.equal(stats.maxEventLoopLagMs, 0);
  });

  test("no samples fails loudly", () => {
    assert.throws(() => latencyStats([], []), /no latency samples/);
  });
});

describe("summarize", () => {
  test("reports mean and spread over runs", () => {
    assert.deepEqual(summarize([0.5, 0.75, 1, 0.75, 0.5]), { n: 5, mean: 0.7, stdev: 0.2092, min: 0.5, max: 1 });
  });

  test("no values fails loudly", () => {
    assert.throws(() => summarize([]), /no values/);
  });
});
