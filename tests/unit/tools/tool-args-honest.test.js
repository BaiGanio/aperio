import "#require-box";
import { describe, test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import logger from "../../../lib/helpers/logger.js";
import { ToolExecutor, extractPipeAngleToolCall, extractTextToolCall } from "../../../lib/tools/executor.js";

const TOOLS = ["remember", "recall", "read_file", "write_file", "list"];

function makeExecutor(callTool = async () => "ok") {
  const events = [];
  const emitter = { send: (e) => events.push(e) };
  const messages = [];
  const executor = new ToolExecutor(callTool, emitter, messages, TOOLS);
  return { executor, events, messages };
}

describe("parseArgs: bad JSON is reported, never repaired, never {}", () => {
  let errorSpy, warnSpy;
  beforeEach(() => { errorSpy = mock.method(logger, "error", () => {}); warnSpy = mock.method(logger, "warn", () => {}); });
  afterEach(() => { errorSpy.mock.restore(); warnSpy.mock.restore(); });

  test("empty or missing arguments mean no arguments", () => {
    const { executor } = makeExecutor();
    for (const raw of ["", "   ", undefined, null]) assert.deepEqual(executor.parseArgs(raw, "recall"), {});
  });

  test("a valid JSON object is returned as is", () => {
    const { executor } = makeExecutor();
    assert.deepEqual(executor.parseArgs('{"query":"Pixel","limit":3}', "recall"), { query: "Pixel", limit: 3 });
  });

  test("truncated JSON is an error that carries the raw text and no other args", () => {
    const { executor } = makeExecutor();
    const raw = '{"query": "Pix';
    const r = executor.parseArgs(raw, "recall");
    assert.deepEqual(Object.keys(r), ["__parse_error__"]);
    assert.ok(r.__parse_error__.includes(raw));
    assert.match(r.__parse_error__, /JSON/);
  });

  test("v1 'repairable' shapes are not repaired for non-destructive tools", () => {
    const { executor } = makeExecutor();
    for (const raw of ['{"key""val"}', '{"path: "/tmp/x"}', '{"path": "/tmp/x}', '{"content": "a "quoted" word"}', "{'single': 1}", '{query: "x"}']) {
      const r = executor.parseArgs(raw, "read_file");
      assert.deepEqual(Object.keys(r), ["__parse_error__"], raw);
      assert.ok(r.__parse_error__.includes(raw), raw);
    }
  });

  test("valid JSON that is not an object is an error too", () => {
    const { executor } = makeExecutor();
    for (const raw of ["[1,2]", '"text"', "42", "null", "true"]) {
      const r = executor.parseArgs(raw, "recall");
      assert.deepEqual(Object.keys(r), ["__parse_error__"], raw);
      assert.match(r.__parse_error__, /object/, raw);
    }
  });

  test("bad JSON sends a tool_args_invalid event with the tool name and raw text", () => {
    const { executor, events } = makeExecutor();
    executor.parseArgs('{"query": "Pix', "recall");
    const ev = events.find((e) => e.type === "tool_args_invalid");
    assert.ok(ev, "a tool_args_invalid event is sent");
    assert.equal(ev.name, "recall");
    assert.equal(ev.raw, '{"query": "Pix');
  });
});

describe("executeToolCalls: a call with bad args never runs with guessed or {} args", () => {
  let errorSpy, warnSpy;
  beforeEach(() => { errorSpy = mock.method(logger, "error", () => {}); warnSpy = mock.method(logger, "warn", () => {}); });
  afterEach(() => { errorSpy.mock.restore(); warnSpy.mock.restore(); });

  test("the tool gets only the parse error, and the model sees it with the raw text", async () => {
    const seen = [];
    const { executor, messages } = makeExecutor(async (name, input) => { seen.push(input); return input.__parse_error__ ? `❌ ${input.__parse_error__}` : "ran"; });
    await executor.executeToolCalls([{ id: "c1", name: "read_file", args: '{"path""/tmp/x"}' }]);
    assert.equal(seen.length, 1);
    assert.deepEqual(Object.keys(seen[0]), ["__parse_error__"]);
    const result = messages.at(-1).content[0].content;
    assert.ok(result.includes('{"path""/tmp/x"}'), result);
  });
});

describe("text-leaked calls: a matched shape with a bad body is an error, never {}", () => {
  test("pipe-angle shape with an unparseable body", () => {
    const r = extractPipeAngleToolCall('<|tool_call>call:remember{content:<|"|>unclosed}<tool_call|>');
    assert.equal(r?.name, "remember");
    assert.ok(r.input.__parse_error__, JSON.stringify(r));
    assert.notDeepEqual(r.input, {});
  });

  test("the same bad body stays an error through extractTextToolCall", () => {
    const r = extractTextToolCall('<|tool_call>call:remember{content:<|"|>unclosed}<tool_call|>', [], TOOLS);
    assert.equal(r?.name, "remember");
    assert.ok(r.input.__parse_error__, JSON.stringify(r));
  });

  test("call:name{bad json} fallback is an error, not {}", () => {
    const r = extractTextToolCall('call:recall{"query": broken here}', [], TOOLS);
    assert.equal(r?.name, "recall");
    assert.ok(r.input.__parse_error__, JSON.stringify(r));
    assert.ok(r.input.__parse_error__.includes("broken here"));
  });

  test("call:name{} with no args is still a call with no args", () => {
    const r = extractTextToolCall("call:list{}", [], TOOLS);
    assert.deepEqual(r, { name: "list", input: {}, trailing: "" });
  });

  test("kwarg call whose args cannot be read is an error, not {}", () => {
    const r = extractTextToolCall("call: recall(the coffee order)", [], TOOLS);
    assert.equal(r?.name, "recall");
    assert.ok(r.input.__parse_error__, JSON.stringify(r));
  });

  test("kwarg call that drops one unreadable pair is an error, not a partial guess", () => {
    const r = extractTextToolCall("call: recall(query='coffee', some junk)", [], TOOLS);
    assert.ok(r.input.__parse_error__, JSON.stringify(r));
  });

  test("a readable kwarg call still works", () => {
    const r = extractTextToolCall("call: recall(query='coffee', limit=3)", [], TOOLS);
    assert.deepEqual(r.input, { query: "coffee", limit: 3 });
  });

  test("an intercepted call with bad args sends tool_args_invalid and the model sees the error", async () => {
    const seen = [];
    const { executor, events } = makeExecutor(async (name, input) => { seen.push(input); return input.__parse_error__ ? `❌ ${input.__parse_error__}` : "ran"; });
    const call = extractTextToolCall('call:recall{"query": broken here}', [], TOOLS);
    await executor.executeInterceptedToolCall(call);
    assert.deepEqual(Object.keys(seen[0]), ["__parse_error__"]);
    assert.ok(events.some((e) => e.type === "tool_args_invalid" && e.name === "recall"));
  });
});
