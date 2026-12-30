import "#require-box";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario } from "./run-scenario.js";

const SCENARIOS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "scenarios");

function loadScenario(id, overrides = {}) {
  const scenario = { ...JSON.parse(fs.readFileSync(path.join(SCENARIOS_DIR, `${id}.json`), "utf8")), ...overrides };
  scenario.providerScript = Object.assign([...scenario.providerScript], { prepared: [] });
  return scenario;
}

const ofType = (events, type) => events.filter(e => e.type === type);
const userTextOf = prepared => prepared.messages
  .filter(m => m.role === "user")
  .map(m => typeof m.content === "string" ? m.content : m.content.filter(b => b?.type === "text").map(b => b.text).join(""))
  .join("\n");

describe("Workflow replay — a matching saved workflow becomes the turn's plan", () => {
  test("the model adopts the workflow: workflow_replay, plan_created.workflowId, on-track steps, no drift", async (t) => {
    const scenario = loadScenario("workflow-replay");
    const { events, finalText } = await runScenario(t, scenario);

    assert.deepEqual(ofType(events, "workflow_replay").map(({ id, title }) => ({ id, title })), [{ id: "wf-weekly", title: "Weekly report" }]);
    const created = ofType(events, "plan_created");
    assert.equal(created.length, 1);
    assert.equal(created[0].valid, true);
    assert.equal(created[0].workflowId, "wf-weekly");
    assert.deepEqual(ofType(events, "plan_step").map(e => e.status), ["on-track", "on-track", "on-track"]);
    assert.equal(ofType(events, "plan_drift").length, 0);
    assert.deepEqual(ofType(events, "tool_start").map(e => e.name), scenario.expectedToolSequence);
    assert.match(finalText, /weekly report/);
  });

  test("the workflow reaches the model in the user turn, not in the system prompt", async (t) => {
    const scenario = loadScenario("workflow-replay");
    await runScenario(t, scenario);
    const first = scenario.providerScript.prepared[0];
    assert.match(userTextOf(first), /SAVED WORKFLOW/);
    assert.match(userTextOf(first), /fetch_data, then analyze_data, then save_report/);
    assert.doesNotMatch(first.systemPrompt, /SAVED WORKFLOW|APERIO_PLAN/);
  });

  test("the system prompt is the same with and without a matching workflow (prompt cache stays valid)", async (t) => {
    const hit = loadScenario("workflow-replay");
    const miss = loadScenario("workflow-replay", { userMessage: "Please do the monthly summary for this week." });
    await runScenario(t, hit);
    await runScenario(t, miss);
    assert.equal(hit.providerScript.prepared[0].systemPrompt, miss.providerScript.prepared[0].systemPrompt);
    for (const prepared of hit.providerScript.prepared) {
      assert.equal(prepared.systemPrompt, hit.providerScript.prepared[0].systemPrompt, "the system prompt never changes inside the turn");
    }
  });

  test("the APERIO_PLAN line never reaches the user", async (t) => {
    const { events, finalText } = await runScenario(t, loadScenario("workflow-replay"));
    for (const e of events.filter(e => e.type === "token" || e.type === "stream_end")) {
      assert.doesNotMatch(String(e.text ?? ""), /APERIO_PLAN/, `${e.type} leaked the plan line`);
    }
    assert.doesNotMatch(finalText, /APERIO_PLAN/);
  });
});

describe("Workflow replay — saved steps are followed without a written plan", () => {
  const quarterly = (providerScript) => loadScenario("workflow-replay", { userMessage: "Please do the quarterly report.", providerScript });
  const withoutPlan = () => loadScenario("workflow-replay").providerScript.slice(1);

  test("the saved steps become the plan as soon as the first two calls match", async (t) => {
    const scenario = quarterly(withoutPlan());
    const { events } = await runScenario(t, scenario);

    const created = ofType(events, "plan_created");
    assert.equal(created.length, 1);
    assert.equal(created[0].workflowId, "wf-quarterly");
    assert.deepEqual(ofType(events, "workflow_replay").map(e => e.steps), [["fetch_data", "analyze_data sales", "save_report q1.txt"]]);
    assert.deepEqual(ofType(events, "plan_step").map(e => e.index), [0, 1, 2]);
    assert.equal(ofType(events, "plan_drift").length, 0);
    assert.doesNotMatch(userTextOf(scenario.providerScript.prepared[0]), /APERIO_PLAN/);
    assert.match(userTextOf(scenario.providerScript.prepared[0]), /do not mention it to the user/);
  });

  test("a turn that goes another way is not called a replay", async (t) => {
    const script = withoutPlan();
    const { events } = await runScenario(t, quarterly([script[1], script[0], ...script.slice(2)]));
    assert.equal(events.filter(e => e.type.startsWith("plan_") || e.type === "workflow_replay").length, 0);
  });
});

describe("Workflow suggestion — a loose match must not hide it", () => {
  const write = (path) => ({ tool: "write_file", args: { path, content: "x" } });
  const read = (path) => ({ tool: "read_file", args: { path } });
  const shopping = (...steps) => loadScenario("workflow-replay", {
    userMessage: "Make a shopping list.",
    providerScript: [...steps, { text: "Done." }],
  });

  test("the saved workflow matched the request, but the turn did other steps: the new steps are offered", async (t) => {
    const { events } = await runScenario(t, shopping(write("a.csv"), write("b.py"), write("c.md"), read("c.md")));
    assert.equal(ofType(events, "workflow_replay").length, 0);
    const [suggestion] = ofType(events, "workflow_suggestion");
    assert.deepEqual(suggestion.steps, ["write_file a.csv", "write_file b.py", "write_file c.md", "read_file c.md"]);
  });

  test("the turn starts like the saved workflow and then does more: the new steps are offered", async (t) => {
    const { events } = await runScenario(t, loadScenario("workflow-replay", {
      userMessage: "Make two files.",
      providerScript: [write("a.csv"), write("b.py"), write("c.md"), read("c.md"), { text: "Done." }],
    }));
    assert.equal(ofType(events, "workflow_replay").length, 1);
    const [suggestion] = ofType(events, "workflow_suggestion");
    assert.deepEqual(suggestion.steps, ["write_file a.csv", "write_file b.py", "write_file c.md", "read_file c.md"]);
  });

  test("the saved workflow was followed: there is nothing new to save", async (t) => {
    const { events } = await runScenario(t, shopping(write("a.md"), read("a.md"), write("a.md")));
    assert.equal(ofType(events, "workflow_replay").length, 1);
    assert.equal(ofType(events, "workflow_suggestion").length, 0);
  });
});

describe("Workflow replay — no match keeps today's behavior", () => {
  test("a request with no saved workflow emits no plan or replay events and no plan request", async (t) => {
    const scenario = loadScenario("happy-5-tool-chain");
    const { events } = await runScenario(t, scenario);
    assert.equal(events.filter(e => e.type.startsWith("plan_") || e.type === "workflow_replay").length, 0);
    for (const prepared of scenario.providerScript.prepared) {
      assert.doesNotMatch(prepared.systemPrompt, /APERIO_PLAN/);
      assert.doesNotMatch(userTextOf(prepared), /SAVED WORKFLOW/);
    }
  });
});
