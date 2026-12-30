import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  createDecisionInbox, runViewCommand, parseModelCommand, createModelSwitch, planDecisionCommand,
  onOffLabel, rejectedLine, queuedLine, unknownCommandLine,
} from "../../../lib/terminal/shared.js";

const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

function collector() {
  const lines = [];
  const out = (text) => lines.push(strip(text));
  return { out, text: () => lines.join("") };
}

describe("runViewCommand", () => {
  test("/stats flips the view flag and prints the new state", () => {
    const view = { showReasoning: false, showStats: false, showExamples: false, lang: "en" };
    const { out, text } = collector();
    assert.equal(runViewCommand("stats", { view, out, proxy: true, version: "0", onLang: () => {} }), true);
    assert.equal(view.showStats, true);
    assert.match(text(), /stats: on/);
    runViewCommand("stats", { view, out, proxy: true, version: "0", onLang: () => {} });
    assert.equal(view.showStats, false);
    assert.match(text(), /stats: off/);
  });

  test("/reasoning says that it only shows thinking", () => {
    const view = { showReasoning: false, showStats: false, showExamples: false, lang: "en" };
    const { out, text } = collector();
    runViewCommand("reasoning", { view, out, proxy: true, version: "0", onLang: () => {} });
    assert.equal(view.showReasoning, true);
    assert.match(text(), /show thinking: on/);
    runViewCommand("reasoning", { view, out, proxy: true, version: "0", onLang: () => {} });
  });

  test("returns false for a command it does not own", () => {
    const view = { showReasoning: false, showStats: false, showExamples: false, lang: "en" };
    const { out, text } = collector();
    for (const cmd of ["memories", "model a b", "restart", "", "exit"]) {
      assert.equal(runViewCommand(cmd, { view, out, proxy: false, version: "0", onLang: () => {} }), false, cmd);
    }
    assert.equal(text(), "");
  });
});

describe("createModelSwitch", () => {
  test("remembers the last model for the answers new and keep", () => {
    const { out } = collector();
    const modelSwitch = createModelSwitch();
    assert.deepEqual(modelSwitch.read("model deepseek chat", out), { provider: "deepseek", model: "chat" });
    assert.deepEqual(modelSwitch.read("/model new", out), { provider: "deepseek", model: "chat", history: "new" });
    assert.equal(modelSwitch.read("model keep", out), null, "an answer counts once");
  });
});

describe("parseModelCommand", () => {
  test("splits provider and a model name with spaces", () => {
    const { out, text } = collector();
    assert.deepEqual(parseModelCommand("model llamacpp a b", out), { provider: "llamacpp", model: "a b" });
    assert.equal(text(), "");
  });

  test("prints usage and returns null when the model is missing", () => {
    const { out, text } = collector();
    assert.equal(parseModelCommand("model llamacpp", out), null);
    assert.match(text(), /usage: \/model <provider> <name>/);
  });
});

describe("createDecisionInbox + planDecisionCommand", () => {
  test("a confirm event is buffered until flush, then listed and decided", () => {
    const inbox = createDecisionInbox();
    inbox.onDecisionEvent({ type: "action_confirm_pending", tool: "write_file", token: "t1", args: { path: "a.md" } });
    const { out, text } = collector();
    inbox.flush(out);
    assert.match(text(), /write_file/);
    const again = collector();
    inbox.flush(again.out);
    assert.equal(again.text(), "");

    const list = collector();
    assert.equal(planDecisionCommand(inbox.pending, "pending", list.out), null);
    assert.match(list.text(), /write_file/);

    const plan = planDecisionCommand(inbox.pending, "approve", collector().out);
    assert.equal(plan.action, "decide");
    assert.equal(plan.entry.tool, "write_file");
  });

  test("an invalid decision prints the error and returns null", () => {
    const inbox = createDecisionInbox();
    const { out, text } = collector();
    assert.equal(planDecisionCommand(inbox.pending, "approve 7", out), null);
    assert.match(text(), /✖/);
  });
});

describe("terminal lines", () => {
  test("render the shared messages", () => {
    assert.equal(strip(onOffLabel(true)), "on");
    assert.equal(strip(onOffLabel(false)), "off");
    assert.match(strip(rejectedLine("forget")), /rejected — forget did not run/);
    assert.match(strip(queuedLine({ name: "a.txt", sizeKb: 2 })), /queued: a\.txt \(2 KB\)/);
    assert.match(strip(unknownCommandLine("nope extra")), /unknown command: \/nope — type \/help/);
  });
});
