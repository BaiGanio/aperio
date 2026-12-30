import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createToolGate, UNOFFERED_TOOL_FAILURE } from "../../../lib/agent/tool-gate.js";
import { offeredToolNames } from "../../../lib/agent/tool-profiles.js";

function makeGate() {
  const failures = [];
  const calls = [];
  const gate = createToolGate({
    recordFailure: (kind, detail) => failures.push({ kind, detail }),
    callTool: async (name, input) => { calls.push({ name, input }); return `ran ${name}`; },
  });
  return { gate, failures, calls };
}

test("offeredToolNames reads names from every provider tool shape", () => {
  assert.deepEqual(offeredToolNames([{ name: "a" }, { name: "b" }], "mcp"), ["a", "b"]);
  assert.deepEqual(offeredToolNames([{ name: "a" }], "anthropic"), ["a"]);
  assert.deepEqual(offeredToolNames([{ type: "function", function: { name: "a" } }], "openai"), ["a"]);
  assert.deepEqual(offeredToolNames([{ functionDeclarations: [{ name: "a" }, { name: "b" }] }], "gemini"), ["a", "b"]);
  assert.deepEqual(offeredToolNames([{}], "openai"), []);
});

test("a tool that was never offered is refused and recorded as a failure", async () => {
  const { gate, failures, calls } = makeGate();
  const result = await gate.callOfferedTool("delete_file", { path: "x" });
  assert.match(result, /^❌ Tool "delete_file" is not available in this turn/);
  assert.deepEqual(calls, []);
  assert.deepEqual(failures, [{ kind: UNOFFERED_TOOL_FAILURE, detail: "delete_file" }]);
});

test("an offered tool runs, and offerTools returns the tool list unchanged", async () => {
  const { gate, failures, calls } = makeGate();
  const tools = [{ type: "function", function: { name: "read_file" } }];
  assert.equal(gate.offerTools(tools, "openai"), tools);
  assert.equal(await gate.callOfferedTool("read_file", { path: "x" }), "ran read_file");
  assert.deepEqual(calls, [{ name: "read_file", input: { path: "x" } }]);
  assert.deepEqual(failures, []);
});

test("a tool offered in an earlier pass of the same turn stays callable", async () => {
  const { gate } = makeGate();
  gate.offerTools([{ name: "read_file" }], "mcp");
  gate.offerTools([{ name: "write_file" }], "mcp");
  assert.equal(gate.isOffered("read_file"), true);
  assert.equal(await gate.callOfferedTool("read_file", {}), "ran read_file");
});

test("an empty or missing tool list offers nothing", async () => {
  const { gate } = makeGate();
  gate.offerTools(undefined, "mcp");
  gate.offerTools([{ functionDeclarations: [] }], "gemini");
  assert.equal(gate.isOffered("read_file"), false);
});

test("with noTools, an offered tool is refused too", async () => {
  const calls = [];
  const gate = createToolGate({ recordFailure: () => {}, callTool: async (name) => { calls.push(name); }, noTools: true });
  gate.offerTools([{ name: "read_file" }], "mcp");
  assert.match(await gate.callOfferedTool("read_file", {}), /^❌ Tool "read_file" is not available in this turn/);
  assert.deepEqual(calls, []);
});
