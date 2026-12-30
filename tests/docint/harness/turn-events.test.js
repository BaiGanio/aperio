import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { confirmationTexts, summarizeToolCalls, turnSettled } from "./turn-events.mjs";

const start = (seq, name) => ({ type: "tool_start", seq, name });
const result = (seq, name, detail) => ({ type: "tool_result", seq, name, ok: true, detail });

test("results stay with their own call when numbering restarts after an approval", () => {
  const calls = summarizeToolCalls([
    start(1, "doc_batch"), result(1, "doc_batch", "bills"),
    start(1, "db_query"), result(1, "db_query", "rows"),
    start(1, "db_query"), result(1, "db_query", "more rows"),
  ]);
  assert.deepEqual(calls.map(({ name, detail }) => [name, detail]), [["doc_batch", "bills"], ["db_query", "rows"], ["db_query", "more rows"]]);
});

test("a call without a result is pending", () => {
  assert.equal(summarizeToolCalls([start(1, "db_query")])[0].pending, true);
});

test("the test waits until the work after every approval is finished", () => {
  const events = [{ type: "turn_complete", turnId: "a", status: "completed" }];
  assert.equal(turnSettled(events, { turnId: "a", approvals: 0 }), true);
  assert.equal(turnSettled(events, { turnId: "a", approvals: 1 }), false);
  events.push({ type: "turn_complete", turnId: null, status: "completed" });
  assert.equal(turnSettled(events, { turnId: "a", approvals: 1 }), true);
  assert.equal(turnSettled(events, { turnId: "b", approvals: 1 }), false);
});

test("only Aperio's own save messages count as confirmations", () => {
  assert.deepEqual(confirmationTexts([
    { type: "stream_end", text: "✅ Executed on extraction. {\"rowsAffected\":13}" },
    { type: "stream_end", text: "I saved it ✅ Executed on extraction" },
  ]), ["✅ Executed on extraction. {\"rowsAffected\":13}"]);
});
