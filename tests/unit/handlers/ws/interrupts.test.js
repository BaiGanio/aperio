import "#require-box";
import { describe, test, mock } from "node:test";
import assert from "node:assert/strict";

// =============================================================================
// handleConfirmAction — approve a stashed tool-confirmation
// =============================================================================
describe("handleConfirmAction", () => {
  function makeDeps(overrides) {
    return Object.assign({
      store: {},
      callTool: mock.fn(async function () { return "Done."; }),
      messages: [],
      send: mock.fn(),
      sessionLogger: { error: mock.fn() },
    }, overrides);
  }

  test("sends error when tool is not in CONFIRMABLE_TOOLS", async function () {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const deps = makeDeps();
    await mod.handleConfirmAction({ token: "wr_abc", tool: "unknown_tool" }, deps);

    assert.equal(deps.send.mock.calls.length, 1);
    assert.equal(deps.send.mock.calls[0].arguments[0], "error");
    assert.match(deps.send.mock.calls[0].arguments[1].text, /Invalid confirmation/);
  });

  test("sends error when token is not a string", async function () {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const deps = makeDeps();
    await mod.handleConfirmAction({ token: 12345, tool: "write_file" }, deps);

    assert.equal(deps.send.mock.calls[0].arguments[0], "error");
    assert.match(deps.send.mock.calls[0].arguments[1].text, /Invalid confirmation/);
  });

  test("sends error when token format is invalid", async function () {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const deps = makeDeps();
    await mod.handleConfirmAction({ token: "bad-format-xxx", tool: "write_file" }, deps);

    assert.equal(deps.send.mock.calls[0].arguments[0], "error");
    assert.match(deps.send.mock.calls[0].arguments[1].text, /Invalid confirmation/);
  });

  test("sends error when token is missing", async function () {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const deps = makeDeps();
    await mod.handleConfirmAction({ tool: "write_file" }, deps);

    assert.equal(deps.send.mock.calls[0].arguments[0], "error");
  });

  test("falls back to callTool when decideAndMaybeExecute returns 404", async function () {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const send = mock.fn();
    const callTool = mock.fn(async function () { return "Done."; });
    await mod.handleConfirmAction(
      { token: "wr_abc123", tool: "write_file" },
      { store: {}, callTool, messages: [], send, sessionLogger: { error: mock.fn() } },
    );

    // 404 triggers the callTool fallback, which succeeds
    assert.equal(callTool.mock.calls.length, 1);
    assert.equal(callTool.mock.calls[0].arguments[0], "write_file");

    // stream_end is sent on success
    const streamEnd = send.mock.calls.find(function (c) { return c.arguments[0] === "stream_end"; });
    assert.ok(streamEnd, "stream_end sent on successful fallback execution");
  });

  test("sends thinking signal after validation passes", async function () {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const send = mock.fn();
    await mod.handleConfirmAction(
      { token: "wr_abc123", tool: "write_file" },
      { store: {}, callTool: mock.fn(), messages: [], send, sessionLogger: { error: mock.fn() } },
    );

    assert.ok(send.mock.calls.some(function (c) { return c.arguments[0] === "thinking"; }));
  });
});

describe("an approved setting change", () => {
  async function run(handler, data, switched) {
    const { makeMemoryInterruptStore } = await import("../../../../lib/security/memoryInterruptStore.js");
    const { createInterruptService } = await import("../../../../lib/security/interruptService.js");
    const settings = {};
    const store = Object.assign(makeMemoryInterruptStore(), {
      getSettings: async () => ({ ...settings }), getSetting: async (key) => settings[key] ?? null,
      setSetting: async (key, value) => { settings[key] = value; return value; },
    });
    await createInterruptService({ store }).create({
      id: "set_ab12", sessionId: "s", toolName: "propose_setting", allowedDecisions: ["approve", "reject"],
      canonicalArguments: { setting: "voice", label: "Voice responses", old: "off", value: "on" },
    });
    const applied = [];
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const next = await mod[handler](data, {
      store, messages: [], send: mock.fn(), sessionLogger: { error: mock.fn() },
      onApplied: (change) => { applied.push(change); return switched; },
    });
    return { applied, next, settings };
  }

  for (const [handler, data] of [
    ["handleConfirmAction", { token: "set_ab12", tool: "propose_setting" }],
    ["handleInterruptDecision", { id: "set_ab12", decision: "approve" }],
  ]) {
    test(`${handler} saves it, tells the window, and does not ask the model to comment`, async () => {
      const { applied, next, settings } = await run(handler, data, false);
      assert.deepEqual(settings, { "aperio-tts": "true" });
      assert.deepEqual(applied, [{ setting: "voice", value: "on", screen: { key: "aperio-tts", value: "true" } }]);
      assert.equal(next, null);
    });

    test(`${handler} sends nothing to the new model after a switch`, async () => {
      assert.equal((await run(handler, data, true)).next, null);
    });
  }
});

// =============================================================================
// handleInterruptDecision — approve/edit/reject/respond to an interrupt
// =============================================================================
describe("handleInterruptDecision", () => {
  function makeDeps(overrides) {
    return Object.assign({
      store: {},
      messages: [],
      send: mock.fn(),
      sessionLogger: { error: mock.fn() },
    }, overrides);
  }

  test("sends error when decision is invalid", async function () {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const deps = makeDeps();
    await mod.handleInterruptDecision({ id: "int_1", decision: "invalid" }, deps);

    assert.equal(deps.send.mock.calls[0].arguments[0], "error");
    assert.match(deps.send.mock.calls[0].arguments[1].text, /Invalid interrupt decision/);
  });

  test("ignores invalid id field name — uses undefined which is not a string", async function () {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const send = mock.fn();
    await mod.handleInterruptDecision(
      { decision: "approve" },
      { store: {}, messages: [], send, sessionLogger: { error: mock.fn() } },
    );

    assert.equal(send.mock.calls[0].arguments[0], "error");
  });

  test("uses id field for decision", async function () {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const send = mock.fn();
    await mod.handleInterruptDecision(
      { id: "del_xyz99", decision: "reject" },
      { store: {}, messages: [], send, sessionLogger: { error: mock.fn() } },
    );

    // Should not send "Invalid interrupt decision"
    const invalidCalls = send.mock.calls.filter(function (c) {
      return c.arguments[0] === "error";
    });
    // decideAndMaybeExecute will fail, so there WILL be an error, but
    // it should be about the execution failure, not "Invalid interrupt decision"
    const onlyInvalid = invalidCalls.filter(function (c) {
      return c.arguments[1].text === "Invalid interrupt decision.";
    });
    assert.equal(onlyInvalid.length, 0);
  });

  test("sends thinking for approve decision", async function () {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const send = mock.fn();
    await mod.handleInterruptDecision(
      { id: "del_xyz99", decision: "approve" },
      { store: {}, messages: [], send, sessionLogger: { error: mock.fn() } },
    );

    assert.ok(send.mock.calls.some(function (c) { return c.arguments[0] === "thinking"; }));
  });

  test("sends thinking for edit decision", async function () {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const send = mock.fn();
    await mod.handleInterruptDecision(
      { id: "del_xyz99", decision: "edit", editedArguments: { content: "new" } },
      { store: {}, messages: [], send, sessionLogger: { error: mock.fn() } },
    );

    assert.ok(send.mock.calls.some(function (c) { return c.arguments[0] === "thinking"; }));
  });

  test("does NOT send thinking for reject decision", async function () {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const send = mock.fn();
    await mod.handleInterruptDecision(
      { id: "del_xyz99", decision: "reject" },
      { store: {}, messages: [], send, sessionLogger: { error: mock.fn() } },
    );

    assert.equal(send.mock.calls.some(function (c) { return c.arguments[0] === "thinking"; }), false);
  });

  test("does NOT send thinking for respond decision", async function () {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const send = mock.fn();
    await mod.handleInterruptDecision(
      { id: "del_xyz99", decision: "respond", response: "checking now" },
      { store: {}, messages: [], send, sessionLogger: { error: mock.fn() } },
    );

    assert.equal(send.mock.calls.some(function (c) { return c.arguments[0] === "thinking"; }), false);
  });

  test("sends error when decideAndMaybeExecute fails", async function () {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const send = mock.fn();
    await mod.handleInterruptDecision(
      { id: "del_xyz99", decision: "approve" },
      { store: {}, messages: [], send, sessionLogger: { error: mock.fn() } },
    );

    const errorCall = send.mock.calls.find(function (c) { return c.arguments[0] === "error"; });
    assert.ok(errorCall, "error was sent on failure");
  });
});

describe("handleConfirmAction — sandbox ask", () => {
  const token = "sbx_0123456789ab";
  const deps = (sandboxDecision, store = { getSetting: async () => ({ paths: ["/a"] }), setSetting: async () => {} }) => ({
    store, callTool: mock.fn(), sandboxDecision, messages: [], send: mock.fn(), sessionLogger: { error: mock.fn() },
  });

  test("Allow once runs the decision and continues the turn", async () => {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const sandboxDecision = mock.fn(async () => ({ text: "✅ Allowed once", folder: null }));
    const d = deps(sandboxDecision);
    const tool = await mod.handleConfirmAction({ token, tool: "run_python_script", choice: "once" }, d);
    assert.equal(tool, "run_python_script");
    assert.deepEqual(sandboxDecision.mock.calls[0].arguments, [token, "once"]);
    assert.equal(d.messages.at(-1).content, "✅ Allowed once");
    assert.equal(d.callTool.mock.calls.length, 0);
  });

  test("an unknown choice counts as Allow once", async () => {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const sandboxDecision = mock.fn(async () => ({ text: "ok", folder: null }));
    await mod.handleConfirmAction({ token, tool: "run_shell", choice: "rm" }, deps(sandboxDecision));
    assert.equal(sandboxDecision.mock.calls[0].arguments[1], "once");
  });

  test("Add folder reloads the allowed folders and tells the UI", async () => {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const d = deps(mock.fn(async () => ({ text: "✅ Added", folder: "/Users/u/Downloads" })));
    await mod.handleConfirmAction({ token, tool: "run_node_script", choice: "folder" }, d);
    assert.ok(d.send.mock.calls.some((c) => c.arguments[0] === "paths_updated"));
  });

  test("No does not continue the turn", async () => {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const tool = await mod.handleConfirmAction({ token, tool: "run_node_script", choice: "deny" }, deps(mock.fn(async () => ({ text: "Not allowed", folder: null }))));
    assert.equal(tool, null);
  });

  test("a sandbox token for another tool is refused", async () => {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const sandboxDecision = mock.fn();
    const d = deps(sandboxDecision);
    await mod.handleConfirmAction({ token, tool: "write_file", choice: "once" }, d);
    assert.equal(sandboxDecision.mock.calls.length, 0);
  });
});

describe("handleSandboxNetAnswer", () => {
  const id = "net_0123456789ab";
  const deps = (sandboxNetworkAnswer) => ({ sandboxNetworkAnswer, send: mock.fn(), sessionLogger: { error: mock.fn() } });

  test("passes the answer to the tools process and tells the UI", async () => {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    const answer = mock.fn(async () => ({ ok: true, host: "pypi.org" }));
    const d = deps(answer);
    await mod.handleSandboxNetAnswer({ id, choice: "always" }, d);
    assert.deepEqual(answer.mock.calls[0].arguments, [id, "always"]);
    assert.deepEqual(d.send.mock.calls[0].arguments, ["sandbox_net_answered", { id, choice: "always", ok: true, host: "pypi.org" }]);
  });

  test("refuses a bad id or choice without calling the tools process", async () => {
    const mod = await import("../../../../lib/emitters/handlers/ws/interrupts.js");
    for (const bad of [{ id: "sbx_0123456789ab", choice: "once" }, { id, choice: "folder" }]) {
      const answer = mock.fn();
      const d = deps(answer);
      await mod.handleSandboxNetAnswer(bad, d);
      assert.equal(answer.mock.calls.length, 0);
      assert.equal(d.send.mock.calls[0].arguments[0], "error");
    }
  });
});
