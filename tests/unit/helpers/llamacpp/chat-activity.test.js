import "#require-box";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { holdBackgroundJobs, runWhenChatIdle, whenChatIdle } from "../../../../lib/helpers/llamacpp/chatActivity.js";

const settled = async promise => {
  let done = false;
  promise.then(() => { done = true; });
  await new Promise(resolve => setImmediate(resolve));
  return done;
};

describe("chat activity gate", () => {
  test("with no chat running, a background job goes at once", async () => {
    assert.equal(await whenChatIdle(), true);
  });

  test("a background job waits until the chat turn ends", async () => {
    const release = holdBackgroundJobs();
    const waiting = whenChatIdle();
    assert.equal(await settled(waiting), false);
    release();
    assert.equal(await waiting, true);
  });

  test("it waits for every running turn, and a double release counts once", async () => {
    const first = holdBackgroundJobs();
    const second = holdBackgroundJobs();
    const waiting = whenChatIdle();
    first();
    first();
    assert.equal(await settled(waiting), false);
    second();
    assert.equal(await waiting, true);
  });

  test("a job that is running when a turn starts is stopped, then retried after the turn", async () => {
    const signals = [];
    let release;
    const job = runWhenChatIdle(signal => {
      signals.push(signal);
      if (signals.length === 1) return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
      return Promise.resolve("done");
    });
    await new Promise(resolve => setImmediate(resolve));
    release = holdBackgroundJobs();
    assert.equal(signals[0].aborted, true, "the turn start stops the running job");
    assert.equal(await settled(job), false, "the retry waits for the turn");
    release();
    assert.equal(await job, "done");
    assert.equal(signals.length, 2);
  });

  test("a job that fails on its own is not retried", async () => {
    let calls = 0;
    await assert.rejects(runWhenChatIdle(async () => { calls++; throw new Error("HTTP 500"); }), /HTTP 500/);
    assert.equal(calls, 1);
  });

  test("a job gives up after its last attempt", async () => {
    let calls = 0;
    const job = runWhenChatIdle(signal => { calls++; return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))); }, { maxAttempts: 2 });
    for (let i = 0; i < 2; i++) {
      await new Promise(resolve => setImmediate(resolve));
      holdBackgroundJobs()();
    }
    await assert.rejects(job, /aborted/);
    assert.equal(calls, 2);
  });

  test("a job never waits longer than its limit", async () => {
    const release = holdBackgroundJobs();
    assert.equal(await whenChatIdle({ maxWaitMs: 5 }), false);
    release();
  });
});
