import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { askModel } from "../../../lib/agent/ask-model.js";

const ask = (runAgentLoop, hooks = {}) => {
  const sent = [];
  const answer = askModel(runAgentLoop, "Summarize", { emitter: { send: event => sent.push(event) }, opts: { noTools: true }, ...hooks });
  return { answer, sent };
};

describe("askModel (F-R4-A17-3)", () => {
  test("returns the answer and passes the events on", async () => {
    const { answer, sent } = ask(async (messages, emitter, opts) => {
      assert.deepEqual(messages, [{ role: "user", content: "Summarize" }]);
      assert.equal(opts.noTools, true);
      emitter.send({ type: "stream_end", text: "- a point" });
      return "- a point";
    });
    assert.equal(await answer, "- a point");
    assert.equal(sent.length, 1);
  });

  test("a failed answer throws with the provider text", async () => {
    await assert.rejects(ask(async (_m, emitter) => {
      emitter.send({ type: "stream_end", text: "fetch failed", failed: true });
      return "fetch failed";
    }).answer, /fetch failed/);
    await assert.rejects(ask(async (_m, emitter) => { emitter.send({ type: "error", text: "no provider" }); return ""; }).answer, /no provider/);
  });

  test("a stopped answer throws and the controller is released", async () => {
    let controller = null;
    await assert.rejects(ask(async (_m, _e, _o, _get, setAbort) => {
      setAbort(new AbortController());
      controller.abort();
      return "half";
    }, { getAbort: () => controller, setAbort: next => { controller = next; } }).answer, /stopped/i);
    assert.equal(controller, null);
  });
});
