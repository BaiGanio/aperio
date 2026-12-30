import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createPlanningState,
  createPlanningContextMiddleware,
  createPlanningToolMiddleware,
} from "../../../lib/agent/planning-middleware.js";

const PLAN = 'APERIO_PLAN: {"steps":[{"tool":"write_file","purpose":"Create todo.md with 3 lines"},{"tool":"read_file","purpose":"Verify current content"},{"tool":"write_file","purpose":"Add 4th line"}]}';

function replaying(steps) {
  const events = [];
  const state = createPlanningState({ requestPlans: false });
  state.workflow = { id: "wf-1", title: "add-notes", steps: steps.map(tool => ({ tool, args: {}, purpose: tool })) };
  const deps = { state, emitter: { send: e => events.push(e) }, logger: { warn() {}, debug() {}, info() {} } };
  const context = createPlanningContextMiddleware({ ...deps, getToolNames: () => new Set(["write_file", "read_file"]) });
  const { afterTool } = createPlanningToolMiddleware(deps);
  return { context, call: (...names) => names.forEach(name => afterTool({ name })), types: () => events.map(e => e.type) };
}

test("memory lookups between the saved steps are not drift", () => {
  const { call, types } = replaying(["write_file", "read_file", "write_file"]);
  call("recall", "write_file", "load_skill", "read_file", "recall", "write_file");
  assert.deepEqual(types(), ["plan_created", "workflow_replay", "plan_step", "plan_step", "plan_step"]);
});

test("one matching call is not enough, and a later match does not start a replay", () => {
  const { call, types } = replaying(["write_file", "read_file", "write_file"]);
  call("write_file", "write_file", "read_file");
  assert.deepEqual(types(), []);
});

test("a plan written after the saved steps were adopted does not announce the replay twice", () => {
  const { context, call, types } = replaying(["write_file", "read_file"]);
  call("write_file", "read_file");
  context.beforeModel({ messages: [{ role: "assistant", content: PLAN }], promptParts: [], tailAppend: [] });
  assert.equal(types().filter(type => type === "workflow_replay").length, 1);
});

test("a plan sent together with its first tool call starts tracking at step 2, so no false drift", () => {
  const events = [];
  const emitter = { send: e => events.push(e) };
  const logger = { warn() {}, debug() {}, info() {} };
  const state = createPlanningState({ requestPlans: false });
  state.workflow = { id: "wf-1", title: "add-notes" };
  const context = createPlanningContextMiddleware({ state, emitter, logger, getToolNames: () => new Set(["write_file", "read_file"]) });
  const tools = createPlanningToolMiddleware({ state, emitter, logger });

  const messages = [
    { role: "user", content: "Write todo.md with 3 lines, then add a 4th line." },
    { role: "assistant", content: [{ type: "text", text: PLAN }, { type: "tool_use", id: "t1", name: "write_file", input: {} }] },
    { role: "tool", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] },
  ];
  context.beforeModel({ messages, promptParts: [], tailAppend: [] });
  assert.equal(state.currentStepIndex, 1);

  tools.afterTool({ name: "read_file" });
  tools.afterTool({ name: "write_file" });
  assert.equal(events.filter(e => e.type === "plan_drift").length, 0);
  assert.deepEqual(events.filter(e => e.type === "plan_step").map(e => e.index), [1, 2]);
  assert.equal(events.find(e => e.type === "workflow_replay").title, "add-notes");
});
