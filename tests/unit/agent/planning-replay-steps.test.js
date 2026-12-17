import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createPlanningState,
  createPlanningContextMiddleware,
  createPlanningToolMiddleware,
} from "../../../lib/agent/planning-middleware.js";

const PLAN = 'APERIO_PLAN: {"steps":[{"tool":"write_file","purpose":"Create todo.md with 3 lines"},{"tool":"read_file","purpose":"Verify current content"},{"tool":"write_file","purpose":"Add 4th line"}]}';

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
