import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { holdBackgroundJobs, whenChatIdle } from "../../../../lib/helpers/llamacpp/chatActivity.js";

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

  test("a job never waits longer than its limit", async () => {
    const release = holdBackgroundJobs();
    assert.equal(await whenChatIdle({ maxWaitMs: 5 }), false);
    release();
  });
});
