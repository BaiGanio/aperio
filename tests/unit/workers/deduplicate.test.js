import "#require-box";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { deduplicateMemories } from "../../../lib/workers/deduplicate.js";
import logger from "../../../lib/helpers/logger.js";

const INITIAL_DELAY = 30_000;
const INTERVAL      = 10 * 60 * 1000;

// Drain the microtask queue so async callTool callbacks can settle
// after fake-timer callbacks fire synchronously.
const drain = () => new Promise(resolve => setImmediate(resolve));

describe("deduplicateMemories", () => {
  test("does not call callTool immediately on registration", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

    const calls = [];
    deduplicateMemories(async (name) => { calls.push(name); return "No result"; });

    assert.strictEqual(calls.length, 0);
  });

  test("calls callTool with correct args after the initial delay", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

    const calls = [];
    deduplicateMemories(async (name, args) => {
      calls.push({ name, args });
      return "No result";
    });

    t.mock.timers.tick(INITIAL_DELAY);
    await drain();
    await drain();

    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].name, "deduplicate_memories");
    assert.deepStrictEqual(calls[0].args, { threshold: 0.97, dry_run: true });
  });

  test("repeats on every interval tick after the initial run", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

    const calls = [];
    deduplicateMemories(async (name, args) => {
      calls.push({ name, args });
      return "No result";
    });

    t.mock.timers.tick(INITIAL_DELAY);
    await drain(); await drain();
    assert.strictEqual(calls.length, 1);

    t.mock.timers.tick(INTERVAL);
    await drain(); await drain();
    assert.strictEqual(calls.length, 2);

    t.mock.timers.tick(INTERVAL);
    await drain(); await drain();
    assert.strictEqual(calls.length, 3);
  });

  describe("the check is skipped when no memory changed (F-R4-A20-8)", () => {
    async function runs(t, prints, answer = async () => "No result") {
      t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
      const calls = [];
      let round = 0;
      const worker = deduplicateMemories(
        async (name) => { calls.push(name); return answer(calls.length); },
        async () => { const print = prints[round++]; if (print instanceof Error) throw print; return print; },
      );
      for (let i = 0; i < prints.length; i++) {
        t.mock.timers.tick(i ? INTERVAL : INITIAL_DELAY);
        await drain(); await drain();
      }
      worker.stop();
      return calls.length;
    }

    test("no second scan without a memory change", async (t) => {
      assert.equal(await runs(t, ["a", "a", "a"]), 1);
    });

    test("a memory change starts a new scan", async (t) => {
      assert.equal(await runs(t, ["a", "a", "b", "b"]), 2);
    });

    test("a scan that failed is tried again", async (t) => {
      t.mock.method(logger, "warn", () => {});
      assert.equal(await runs(t, ["a", "a", "a"], async (n) => { if (n === 1) throw new Error("down"); return "No result"; }), 2);
    });

    test("a scan that was refused is tried again", async (t) => {
      assert.equal(await runs(t, ["a", "a", "a"], async (n) => (n === 1 ? "❌ being reindexed" : "No result")), 2);
    });

    test("the scan runs when the change check fails", async (t) => {
      assert.equal(await runs(t, [new Error("no table"), new Error("no table")]), 2);
    });
  });

  test("does not fire before the initial delay has elapsed", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

    const calls = [];
    deduplicateMemories(async () => { calls.push(1); return "No result"; });

    t.mock.timers.tick(INITIAL_DELAY - 1);
    assert.strictEqual(calls.length, 0);
  });

  test("logs (rather than silently swallowing) errors thrown by callTool", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

    const warnings = [];
    t.mock.method(logger, "warn", (...args) => warnings.push(args.map(String).join(" ")));

    deduplicateMemories(async () => { throw new Error("network failure"); });

    t.mock.timers.tick(INITIAL_DELAY);
    await drain(); await drain();
    // reaching here without an unhandled rejection means the error didn't escape the worker
    assert.ok(warnings.some(w => w.includes("deduplication run failed") && w.includes("network failure")));
  });

  test("logs when the result has more than one non-empty line", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

    const logged = [];
    t.mock.method(logger, "info", (...args) => logged.push(args.map(String).join(" ")));

    deduplicateMemories(async () => "duplicate pair found\nid: aaa\nid: bbb");

    t.mock.timers.tick(INITIAL_DELAY);
    await drain(); await drain();

    assert.ok(logged.some(l => l.includes("Deduplication")));
  });

  test("does not log when the result is a single non-empty line", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

    const logged = [];
    t.mock.method(console, "log", (...args) => logged.push(args.join(" ")));

    deduplicateMemories(async () => "No duplicates found.");

    t.mock.timers.tick(INITIAL_DELAY);
    await drain(); await drain();

    assert.strictEqual(logged.length, 0);
  });

  test("does not log when the result is blank / empty", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

    const logged = [];
    t.mock.method(console, "log", (...args) => logged.push(args.join(" ")));

    deduplicateMemories(async () => "");

    t.mock.timers.tick(INITIAL_DELAY);
    await drain(); await drain();

    assert.strictEqual(logged.length, 0);
  });
});
