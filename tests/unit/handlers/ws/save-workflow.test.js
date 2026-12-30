import "#require-box";
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { handleSaveWorkflow } from "../../../../lib/emitters/handlers/ws/suggestions.js";
import { parseClientFrame } from "../../../../lib/emitters/handlers/ws/schema.js";

test("save_workflow saves a workflow memory and answers workflow_saved", async () => {
  const callTool = mock.fn(async () => "saved");
  const send = mock.fn();
  const data = { title: "add-notes", request: "Write todo.md", steps: ["write_file todo.md", "read_file todo.md"] };
  await handleSaveWorkflow(data, { callTool, send, sessionLogger: { error() {} }, store: null });
  const [name, args] = callTool.mock.calls[0].arguments;
  assert.equal(name, "remember");
  assert.equal(args.type, "workflow");
  assert.equal(args.title, "add-notes");
  assert.deepEqual(send.mock.calls[0].arguments, ["workflow_saved", { title: "add-notes", steps: data.steps }]);
});

test("a failed save answers with an error, not a receipt", async () => {
  const send = mock.fn();
  await handleSaveWorkflow({ title: "x", steps: ["write_file a"] }, { callTool: async () => { throw new Error("db down"); }, send, sessionLogger: { error() {} }, store: null });
  assert.equal(send.mock.calls[0].arguments[0], "error");
  assert.match(send.mock.calls[0].arguments[1].text, /db down/);
  assert.equal(send.mock.calls[0].arguments[1].code, "workflow_save_failed");
});

test("the save_workflow frame is accepted with a title and steps, and refused without steps", () => {
  const ok = parseClientFrame(JSON.stringify({ type: "save_workflow", title: "add-notes", request: "r", steps: ["write_file todo.md"] }));
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.msg.steps, ["write_file todo.md"]);
  const missing = parseClientFrame(JSON.stringify({ type: "save_workflow", title: "add-notes" }));
  assert.equal(missing.ok, false);
});
