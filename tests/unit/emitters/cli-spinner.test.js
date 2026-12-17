import { test } from "node:test";
import assert from "node:assert/strict";
import { makeCliEmitter } from "../../../lib/emitters/cliEmitter.js";

function run(events, { showReasoning = false } = {}) {
  const log = [];
  const emitter = makeCliEmitter(() => log.push("prompt"), {
    startSpinner: label => log.push(`start:${label ?? ""}`),
    stopSpinner: () => log.push("stop"),
  }, { showReasoning, out: text => log.push(`out:${text.replace(/\x1b\[[0-9;]*m/g, "").trim().slice(0, 20)}`) });
  for (const ev of events) emitter.send(ev);
  return log;
}

const turn = [
  { type: "stream_start" },
  { type: "reasoning_start" },
  { type: "reasoning_token", text: "hmm" },
  { type: "reasoning_done" },
  { type: "token", text: "Hello " },
  { type: "token", text: "there." },
  { type: "stream_end", text: "Hello there." },
];

test("the spinner is never stopped before the answer is printed (reasoning hidden)", () => {
  const log = run(turn);
  const firstStop = log.indexOf("stop");
  const firstOut = log.findIndex(e => e.startsWith("out:") && e.includes("Aperio"));
  assert.ok(firstOut > -1, "the answer is printed");
  assert.equal(firstStop, log.lastIndexOf("stop"), "only one stop");
  assert.ok(firstStop < firstOut, "the stop comes right before the answer");
  assert.ok(log.slice(0, firstStop).some(e => e.startsWith("start:")), "a spinner runs while the answer is being written");
});

test("with reasoning shown, the spinner comes back after the thinking box until the answer prints", () => {
  const log = run(turn, { showReasoning: true });
  const doneBox = log.findIndex(e => e.startsWith("out:╰"));
  const answer = log.findIndex(e => e.startsWith("out:") && e.includes("Aperio"));
  assert.ok(doneBox > -1 && answer > doneBox);
  assert.ok(log.slice(doneBox, answer).includes("start:writing"), "spinner restarts after the reasoning box");
});
