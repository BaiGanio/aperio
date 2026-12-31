import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { makeCliEmitter } from "../../../lib/emitters/cliEmitter.js";
import { createDecisionInbox, planDecisionCommand } from "../../../lib/terminal/shared.js";
import { EN, fill, resolveStrings } from "../../../lib/terminal/strings.js";
import { resolveSpinnerStage } from "../../../lib/utils/chat-utils.js";
import { LANG_NAMES } from "../../../lib/agent/language.js";

const plain = (text) => text.replace(/\x1b\[[0-9;]*m/g, "");
const DE = resolveStrings("de");

function print(events, strings, options = {}) {
  let text = "";
  const spinner = [];
  const emitter = makeCliEmitter(() => {}, { startSpinner: (label) => spinner.push(label), stopSpinner() {} },
    { strings, live: false, showStats: true, showReasoning: true, ...options, out: (chunk) => { text += chunk; } });
  for (const event of events) emitter.send(event);
  return { text: plain(text), spinner };
}

const EVENTS = [
  { type: "error", text: "x" },
  { type: "slow_local_turn_detected", model: "M", genTps: 2 },
  { type: "tool_repeat_break", model: "M", repeats: 3 },
  { type: "tool_step_limit", model: "M", steps: 9, limit: 9 },
  { type: "tool_budget_exhausted", count: 2, kinds: ["k"] },
  { type: "generated_file", filename: "f" },
  { type: "action_confirm_pending", tool: "write_file", token: "wr_1", label: "L", destructive: true },
  { type: "interrupts", interrupts: [{ id: "a", tool: "write_file" }] },
  { type: "interrupt_decided", decision: "reject", interrupt: { tool: "write_file" } },
  { type: "context_compacting", pct: 86 },
  { type: "context_compacted", ok: true, pct: 40 },
  { type: "recall_result", text: "x" },
  { type: "ttl_chip", title: "T", expires_at: "D" },
  { type: "context_summarized", ok: true },
  { type: "summary_saved", ok: true },
  { type: "summary_saved", ok: false },
  { type: "context_summarized", ok: false, reason: "x" },
  { type: "handoff_written", ok: true, path: "p" },
  { type: "handoff_written", ok: false, reason: "x" },
  { type: "suggestions_saved", saved: 1, total: 2 },
  { type: "workflow_suggestion", names: ["a"] },
  { type: "workflow_replay", title: "T", steps: [] },
  { type: "workflow_saved", title: "T", steps: [] },
  { type: "startup_breakdown", identity: 1, identityFile: "research.md" },
  { type: "roundtable_phase", phase: "review" },
  { type: "roundtable_agreed", rounds: 1 },
  { type: "roundtable_no_agreement", rounds: 1 },
  { type: "roundtable_error", agent_id: "a", phase: "p", message: "m" },
  { type: "roundtable_aborted", rounds: 1 },
  { type: "tool", name: "recall" },
];

describe("terminal output in the chosen language", () => {
  for (const event of EVENTS) {
    test(`${event.type} is not printed in English when German is set`, () => {
      const german = print([event], DE).text;
      assert.notEqual(german, print([event], EN).text);
      assert.doesNotMatch(german, /undefined|\{\w+\}/);
    });
  }

  test("the spinner follows the language", () => {
    const { spinner } = print([{ type: "tool", name: "recall" }], DE);
    assert.deepEqual(spinner, [DE.spin_working]);
    assert.equal(resolveSpinnerStage(12000, DE), DE.spin_still);
  });

  test("a waiting decision uses the language at that moment, after /lang too", () => {
    let strings = EN;
    const inbox = createDecisionInbox(() => strings);
    strings = DE;
    inbox.onDecisionEvent({ type: "action_confirm_pending", tool: "write_file", token: "wr_1" });
    let text = "";
    const out = (chunk) => { text += plain(chunk); };
    inbox.flush(out);
    assert.match(text, new RegExp(DE.confirm_required));
    planDecisionCommand(inbox.pending, "respond hi", out, DE);
    assert.ok(text.includes(fill(DE.confirm_not_accepted, { tool: "write_file", decision: "/respond", offer: "/approve, /reject" })));
  });

  test("every language ships its own terminal texts", () => {
    for (const lang of Object.keys(LANG_NAMES).filter((code) => code !== "en")) {
      const strings = resolveStrings(lang);
      const same = Object.keys(EN).filter((key) => strings[key] === EN[key]);
      assert.ok(same.length <= 8, `${lang} still has English for: ${same.join(", ")}`);
    }
  });
});

test("fill puts values in and keeps an unknown name visible", () => {
  assert.equal(fill("{a} $& {b}", { a: "$1" }), "$1 $& {b}");
});
