import "#require-box";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { recordOfferedTools, buildToolLayout, toolLayoutKwargs } from "../../../../lib/agent/providers/llamacpp-tool-layout.js";
import { toOpenAIMessages } from "../../../../lib/agent/providers/openai-chat.js";

const decl = name => ({ type: "function", function: { name, description: name, parameters: { type: "object", properties: {} } } });
const user = text => ({ role: "user", content: text });
const reply = text => ({ role: "assistant", content: text });
const call = id => ({ role: "assistant", content: [{ type: "tool_use", id, name: "tool_search", input: { query: "x" } }] });
const result = (id, content = "ok") => ({ role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] });
const searchResult = (id, name) => result(id, `Loaded 1 tool(s). You can call them now:\n- ${name}: Read a file.\n  parameters: {"type":"object"}`);
const baseNames = ["recall", "tool_search"];
const layoutOf = (messages, offered) => buildToolLayout({ messages, openaiMessages: toOpenAIMessages(messages, "sys", false), offered, baseNames, declOf: decl });
const lateAt = layout => layout.late.map(l => [l.tool.function.name, l.at]);

describe("recordOfferedTools", () => {
  test("a tool offered on the first pass of a turn anchors to that turn's user message", () => {
    const first = user("hi");
    assert.deepEqual(recordOfferedTools([first], ["read_file"]).get("read_file"), { message: first, next: false });
  });

  test("a tool offered mid-turn anchors to the next user message", () => {
    const first = user("hi");
    assert.deepEqual(recordOfferedTools([first, call("a"), result("a")], ["read_file"]).get("read_file"), { message: first, next: true });
  });

  test("the first anchor wins", () => {
    const first = user("hi");
    const messages = [first];
    recordOfferedTools(messages, ["read_file"]);
    messages.push(reply("ok"), user("again"));
    assert.equal(recordOfferedTools(messages, ["read_file"]).get("read_file").message, first);
  });

  test("each conversation keeps its own record", () => {
    recordOfferedTools([user("a")], ["x"]);
    assert.equal(recordOfferedTools([user("b")], []).size, 0);
  });
});

describe("buildToolLayout", () => {
  test("base tools keep their order and are never late", () => {
    const messages = [user("hi")];
    const layout = layoutOf(messages, recordOfferedTools(messages, ["tool_search", "recall"]));
    assert.deepEqual(layout.base.map(t => t.function.name), baseNames);
    assert.deepEqual(layout.late, []);
  });

  test("a tool offered at a turn start sits before that turn's user message", () => {
    const messages = [user("one"), reply("a"), user("two")];
    const layout = layoutOf(messages, recordOfferedTools(messages, ["read_file"]));
    assert.deepEqual(lateAt(layout), [["read_file", 3]]);
  });

  test("a tool loaded mid-turn is left out until the next user message, then sits before it", () => {
    const messages = [user("one"), call("a"), result("a")];
    const offered = recordOfferedTools(messages, ["read_file"]);
    assert.deepEqual(layoutOf(messages, offered).late, []);
    messages.push(reply("done"), user("two"));
    assert.deepEqual(lateAt(layoutOf(messages, offered)), [["read_file", 5]]);
  });

  test("a tool whose full schema came back in a kept tool_search result gets no second copy", () => {
    const messages = [user("one"), call("a"), searchResult("a", "read_file")];
    const offered = recordOfferedTools(messages, ["read_file"]);
    messages.push(reply("done"), user("two"));
    assert.deepEqual(layoutOf(messages, offered).late, []);
  });

  test("once that tool_search result is trimmed, the tool comes back as a note", () => {
    const messages = [user("one"), call("a"), searchResult("a", "read_file")];
    const offered = recordOfferedTools(messages, ["read_file"]);
    messages.push(reply("done"), user("two"));
    messages.splice(0, 4);
    assert.deepEqual(lateAt(layoutOf(messages, offered)), [["read_file", 1]]);
  });

  test("the place of a late tool does not move when the chat grows", () => {
    const messages = [user("one")];
    const offered = recordOfferedTools(messages, ["read_file"]);
    const first = layoutOf(messages, offered);
    messages.push(call("a"), result("a"), reply("done"), user("two"));
    assert.deepEqual(layoutOf(messages, offered).late, first.late);
  });

  test("trimmed early turns keep later anchors right", () => {
    const messages = [user("one"), reply("a"), user("two")];
    const offered = recordOfferedTools(messages, ["read_file"]);
    messages.splice(0, 2);
    assert.deepEqual(lateAt(layoutOf(messages, offered)), [["read_file", 1]]);
  });

  test("a tool whose anchor was trimmed moves to the first kept user message", () => {
    const first = user("one");
    const messages = [first, reply("a")];
    const offered = recordOfferedTools([first], ["read_file"]);
    messages.splice(0, 2, user("two"), reply("b"), user("three"));
    assert.deepEqual(lateAt(layoutOf(messages, offered)), [["read_file", 1]]);
  });

  test("unknown tools are skipped", () => {
    const messages = [user("x")];
    const layout = buildToolLayout({ messages, openaiMessages: toOpenAIMessages(messages, "sys", false), offered: recordOfferedTools(messages, ["ghost"]), baseNames, declOf: name => name === "ghost" ? undefined : decl(name) });
    assert.deepEqual(layout.late, []);
  });

  test("the layout is the same for the same inputs", () => {
    const messages = [user("x")];
    const offered = recordOfferedTools(messages, ["read_file"]);
    assert.equal(JSON.stringify(layoutOf(messages, offered)), JSON.stringify(layoutOf(messages, offered)));
  });
});

describe("toolLayoutKwargs", () => {
  test("wraps the layout under aperio_tools", () => {
    assert.deepEqual(toolLayoutKwargs({ base: [], late: [] }), { aperio_tools: { base: [], late: [] } });
  });

  test("is empty without a layout", () => {
    assert.deepEqual(toolLayoutKwargs(null), {});
  });
});
