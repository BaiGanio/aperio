import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { installPlanLineFilter } from "../../../lib/agent/plan-line-filter.js";
import { stripPlanLines } from "../../../lib/agent/planning-middleware.js";
import { parseWorkflowRow } from "../../../lib/agent/workflow-replay.js";

function stream(chunks, endText = chunks.join("")) {
  const sent = [];
  const emitter = { send: msg => sent.push(msg) };
  const original = emitter.send;
  const filter = installPlanLineFilter(emitter);
  emitter.send({ type: "stream_start" });
  for (const text of chunks) emitter.send({ type: "token", text });
  emitter.send({ type: "stream_end", text: endText });
  filter.restore();
  assert.equal(emitter.send, original, "restore puts back the exact original send");
  const tokens = sent.filter(m => m.type === "token").map(m => m.text).join("");
  return { tokens, end: sent.find(m => m.type === "stream_end").text, types: sent.map(m => m.type) };
}

describe("installPlanLineFilter", () => {
  test("drops a plan line split across chunks and keeps the text after it", () => {
    const { tokens, end } = stream(["APER", "IO_PLAN:{\"steps\":[]}", "\nHello ", "there"]);
    assert.equal(tokens, "Hello there");
    assert.equal(end, "Hello there");
  });

  test("passes normal text through unchanged", () => {
    const { tokens, end } = stream(["The ", "answer is 42."]);
    assert.equal(tokens, "The answer is 42.");
    assert.equal(end, "The answer is 42.");
  });

  test("keeps short text that only looks like the start of the marker", () => {
    const { tokens, types } = stream(["AP"]);
    assert.equal(tokens, "AP");
    assert.deepEqual(types, ["stream_start", "token", "stream_end"]);
  });

  test("drops a plan line that ends the stream with no newline", () => {
    assert.equal(stream(["APERIO_PLAN:{\"steps\":[]}"]).tokens, "");
  });

  test("leaves the marker alone when it is not at the start of a line", () => {
    assert.equal(stream(["Use APERIO_PLAN: lines."]).tokens, "Use APERIO_PLAN: lines.");
  });
});

describe("stripPlanLines", () => {
  test("removes plan lines and returns other text untouched", () => {
    assert.equal(stripPlanLines("APERIO_PLAN:{}\nDone."), "Done.");
    assert.equal(stripPlanLines("Done."), "Done.");
  });
});

describe("parseWorkflowRow", () => {
  test("reads id, title and text from a recall row", () => {
    const row = "[WORKFLOW] Weekly report [similarity: 82.0%] (importance: 3)\nstep one\nTags: none\nID: wf-1";
    assert.deepEqual(parseWorkflowRow(row), { id: "wf-1", title: "Weekly report", text: row });
  });

  test("returns null for no match or a non-workflow row", () => {
    assert.equal(parseWorkflowRow(""), null);
    assert.equal(parseWorkflowRow("No memories found."), null);
    assert.equal(parseWorkflowRow("[FACT] x (importance: 3)\ny\nTags: none\nID: f-1"), null);
  });
});
