import "#require-box";
import { afterEach, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import logger from "../../../lib/helpers/logger.js";
import { runLlamaCppLoop } from "../../../lib/agent/providers/llamacpp.js";
import { runDeepSeekLoop } from "../../../lib/agent/providers/deepseek.js";
import { runAnthropicLoop } from "../../../lib/agent/providers/anthropic.js";
import { runGeminiLoop } from "../../../lib/agent/providers/gemini.js";

const WINDOW_FULL = /context window is full/;
const LENGTH_LIMIT = /length limit/;
const NO_RESPONSE = /produced no response/;
const CUT_ADVICE = /cut off because you ran out of room/;

beforeEach(() => {
  for (const level of ["info", "warn", "error"]) mock.method(logger, level, () => {});
});
afterEach(() => mock.restoreAll());

const sse = (payload) => `data: ${JSON.stringify(payload)}\n\n`;
const delta = (fields) => sse({ choices: [{ delta: fields }] });
const nativeCall = (index, name, args) => delta({ tool_calls: [{ index, id: `t${index}`, function: { name, arguments: args } }] });
const finish = (reason, input = 10, output = 5) =>
  sse({ choices: [{ delta: {}, finish_reason: reason }], usage: { prompt_tokens: input, completion_tokens: output } });
const FINAL = [delta({ content: "Done." }), finish("stop")];

function serve(...replies) {
  const bodies = [];
  mock.method(globalThis, "fetch", async (url, init) => {
    if (!String(url).includes("/chat/completions")) return { ok: true, status: 200, json: async () => ({}), text: async () => "" };
    bodies.push(JSON.parse(init.body));
    const reply = replies[Math.min(bodies.length, replies.length) - 1];
    const chunks = typeof reply === "function" ? reply(bodies.length) : reply;
    return { ok: true, status: 200, text: async () => "", body: new Blob(chunks).stream() };
  });
  return bodies;
}

async function runChat({ loop = runLlamaCppLoop, thinks = false, window = 2048, tools = ["write_file", "delete_file", "db_schema"] } = {}) {
  const messages = [{ role: "user", content: "Go" }];
  const events = [];
  const callTool = mock.fn(async () => "ok");
  const result = await loop(messages, { send: (e) => events.push(e) }, {}, undefined, () => {}, {
    provider: { name: loop === runDeepSeekLoop ? "deepseek" : "llamacpp", model: "test-model", baseURL: "http://127.0.0.1:1/v1", llamacppBaseURL: "http://127.0.0.1:1", contextWindow: window, vision: false },
    callTool,
    getSystemPrompt: () => "Be helpful.",
    getOpenAiTools: () => tools.map((name) => ({ type: "function", function: { name } })),
    reasoningAdapter: {
      createState: () => ({}),
      processDelta: (d) => ({ contentToken: d.content ?? "" }),
      thinks,
      stripReasoning: (t) => t,
    },
    state: { noTools: false, thinks },
  });
  return summary({ messages, events, callTool, result });
}

function summary(run) {
  const blocks = run.messages.flatMap((m) => Array.isArray(m.content) ? m.content : []);
  return {
    ...run,
    notes: run.events.filter((e) => e.type === "token" && (WINDOW_FULL.test(e.text) || LENGTH_LIMIT.test(e.text))).map((e) => e.text),
    calls: run.callTool.mock.calls.map((c) => c.arguments.slice(0, 2)),
    toolUses: blocks.filter((b) => b.type === "tool_use"),
    toolResults: blocks.filter((b) => b.type === "tool_result"),
    history: JSON.stringify(run.messages),
  };
}

function assertPaired({ toolUses, toolResults }) {
  assert.deepEqual(toolResults.map((r) => r.tool_use_id), toolUses.map((u) => u.id));
}

describe("a text answer that is cut off", () => {
  for (const thinks of [false, true]) {
    test(`shows one note when the window is full (thinking model: ${thinks})`, async () => {
      serve([delta({ content: "Once upon a" }), finish("length", 29, 2019)]);
      const run = await runChat({ thinks });
      assert.equal(run.notes.length, 1);
      assert.match(run.notes[0], WINDOW_FULL);
      assert.ok(run.events.findIndex((e) => WINDOW_FULL.test(e.text)) < run.events.findIndex((e) => e.type === "stream_end"));
      assert.deepEqual(run.messages.at(-1).content, [{ type: "text", text: "Once upon a" }]);
      assert.equal(run.result, "Once upon a");
    });
  }

  test("names the length limit when the window still has room, or when usage is missing", async () => {
    for (const end of [finish("length", 29, 100), sse({ choices: [{ delta: {}, finish_reason: "length" }] })]) {
      serve([delta({ content: "Once" }), end]);
      const run = await runChat();
      assert.equal(run.notes.length, 1);
      assert.match(run.notes[0], LENGTH_LIMIT);
      assert.doesNotMatch(run.history, LENGTH_LIMIT);
    }
  });

  test("DeepSeek shows the same note", async () => {
    serve([delta({ content: "Once" }), finish("length", 29, 100)]);
    const run = await runChat({ loop: runDeepSeekLoop });
    assert.equal(run.notes.length, 1);
    assert.match(run.notes[0], LENGTH_LIMIT);
  });

  test("a finished answer has no note, and no request sets max_tokens", async () => {
    const bodies = serve(FINAL);
    const run = await runChat();
    assert.deepEqual(run.notes, []);
    assert.ok(bodies.every((body) => !("max_tokens" in body)));
  });
});

describe("a tool call that is cut off", () => {
  for (const [title, name, args] of [
    ["broken", "write_file", '{"content":"[A full story'],
    ["empty", "delete_file", ""],
  ]) {
    test(`does not run with ${title} arguments, and the model is asked for smaller parts`, async () => {
      serve([nativeCall(0, name, args), finish("length")], FINAL);
      const run = await runChat();
      assert.deepEqual(run.calls, []);
      assert.match(run.toolResults[0].content, CUT_ADVICE);
      assert.match(run.toolResults[0].content, /smaller parts/);
      assert.doesNotMatch(run.toolResults[0].content, /Retry with one valid JSON object/);
      assertPaired(run);
      assert.equal(run.result, "Done.");
    });
  }

  test("empty arguments still run in a finished call", async () => {
    serve([nativeCall(0, "db_schema", ""), finish("tool_calls")], FINAL);
    assert.deepEqual((await runChat()).calls, [["db_schema", {}]]);
  });

  test("complete arguments run even when the reply was cut after them", async () => {
    serve([nativeCall(0, "db_schema", '{"table":"a"}'), finish("length")], FINAL);
    assert.deepEqual((await runChat()).calls, [["db_schema", { table: "a" }]]);
  });

  test("calls before the cut one run, and every call gets a result", async () => {
    serve([nativeCall(0, "db_schema", ""), nativeCall(1, "write_file", '{"path":"a'), finish("length")], FINAL);
    const run = await runChat();
    assert.deepEqual(run.calls, [["db_schema", {}]]);
    assert.equal(run.toolResults.length, 2);
    assertPaired(run);
  });

  for (const [title, text] of [
    ["brace", '<|tool_call|>call:write_file{"path":"a.txt","content":"abc'],
    ["tag", "<tool_call><function=write_file><parameter=path>a.txt</parameter><parameter=content>abc"],
    ["bracket", "[tool_call](write_file) [path]a.txt[/path] [content]abc"],
  ]) {
    for (const thinks of [false, true]) {
      test(`a call written as text does not run (${title} form, thinking model: ${thinks})`, async () => {
        serve([delta({ content: text }), finish("length")], FINAL);
        const run = await runChat({ thinks });
        assert.deepEqual(run.calls, []);
        assert.match(run.toolResults[0].content, CUT_ADVICE);
        assertPaired(run);
      });
    }
  }

  test("after two cut calls the model must answer without tools", async () => {
    const bodies = serve((n) => [nativeCall(0, "write_file", `{"content":"part ${n}`), finish("length")]);
    const run = await runChat();
    assert.equal(bodies.length, 3);
    assert.ok(bodies[1].tools);
    assert.equal(bodies[2].tools, undefined);
    assert.match(JSON.stringify(bodies[2].messages.at(-1)), /not done/);
    assert.deepEqual(run.calls, []);
  });

  test("history keeps only the start of long cut arguments", async () => {
    serve([nativeCall(0, "write_file", `{"content":"${"x".repeat(50_000)}`), finish("length")], FINAL);
    assert.ok((await runChat()).history.length < 5000);
  });

  test("broken arguments in a finished call keep the JSON advice", async () => {
    serve([nativeCall(0, "write_file", '{"path":'), finish("tool_calls")], FINAL);
    assert.match(JSON.stringify((await runChat()).calls), /Retry with one valid JSON object/);
  });
});

describe("a cut reply with no answer", () => {
  for (const thinks of [false, true]) {
    test(`shows the cut-off note after one retry (thinking model: ${thinks})`, async () => {
      const bodies = serve([delta({ reasoning_content: "hmm" }), finish("length", 48, 2000)]);
      const run = await runChat({ thinks });
      assert.equal(bodies.length, 2);
      assert.equal(run.notes.length, 1);
      assert.ok(run.events.every((e) => !NO_RESPONSE.test(e.text ?? "")));
    });
  }

  test("shows only the answer when the retry works", async () => {
    serve([delta({ reasoning_content: "hmm" }), finish("length", 48, 2000)], FINAL);
    const run = await runChat();
    assert.equal(run.result, "Done.");
    assert.deepEqual(run.notes, []);
  });
});

function claudeReply(stop_reason, ...blocks) {
  return [
    { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 0 } } },
    ...blocks.flatMap(([content_block, ...deltas], index) => [
      { type: "content_block_start", index, content_block },
      ...deltas.map((d) => ({ type: "content_block_delta", index, delta: d })),
      { type: "content_block_stop", index },
    ]),
    { type: "message_delta", delta: { stop_reason }, usage: { output_tokens: 5 } },
  ];
}
const claudeText = (text) => [{ type: "text", text: "" }, { type: "text_delta", text }];
const claudeTool = (id, name, partial_json) => [{ type: "tool_use", id, name }, { type: "input_json_delta", partial_json }];

async function runCloud(loop, client, extra) {
  const messages = [{ role: "user", content: "Go" }];
  const events = [];
  const callTool = mock.fn(async () => "ok");
  const result = await loop(messages, { send: (e) => events.push(e) }, {}, undefined, undefined, {
    provider: { name: "cloud", model: "m", contextWindow: 64000, client },
    callTool,
    getSystemPrompt: () => "Be helpful.",
    ...extra,
  });
  return summary({ messages, events, callTool, result });
}

function runClaude(...replies) {
  let n = 0;
  const requests = [];
  const stream = async function* (request) { requests.push(request); yield* replies[Math.min(n++, replies.length - 1)]; };
  return runCloud(runAnthropicLoop, { messages: { stream: (request) => stream(request) } }, { getAnthropicTools: () => [{ name: "write_file" }] })
    .then((run) => ({ ...run, requests }));
}

describe("Anthropic", () => {
  const FINAL_CLAUDE = claudeReply("end_turn", claudeText("Done."));

  test("a cut tool call does not run and still gets a result", async () => {
    const run = await runClaude(claudeReply("max_tokens", claudeText("Writing"), claudeTool("a", "write_file", '{"content":"abc')), FINAL_CLAUDE);
    assert.deepEqual(run.calls, []);
    assert.match(run.toolResults[0].content, CUT_ADVICE);
    assertPaired(run);
    assert.equal(run.result, "Done.");
  });

  test("a cut tool block that never closed also gets a result", async () => {
    const open = claudeReply("max_tokens", claudeTool("a", "write_file", '{"content":"abc')).filter((e) => e.type !== "content_block_stop");
    const run = await runClaude(open, FINAL_CLAUDE);
    assert.deepEqual(run.calls, []);
    assert.equal(run.toolUses.length, 1);
    assertPaired(run);
  });

  test("two cut calls end the turn without tools", async () => {
    const run = await runClaude(claudeReply("max_tokens", claudeTool("a", "write_file", '{"a')), claudeReply("max_tokens", claudeTool("b", "write_file", '{"b')), FINAL_CLAUDE);
    assert.equal(run.requests.length, 3);
    assert.deepEqual(run.requests[2].tool_choice, { type: "none" });
    assert.match(JSON.stringify(run.requests[2].messages.at(-1)), /not done/);
  });

  test("a cut text answer shows one note and keeps the history clean", async () => {
    const run = await runClaude(claudeReply("max_tokens", claudeText("Once")));
    assert.equal(run.notes.length, 1);
    assert.match(run.notes[0], LENGTH_LIMIT);
    assert.doesNotMatch(run.history, LENGTH_LIMIT);
  });

  test("a cut reply with no content shows the note", async () => {
    const run = await runClaude(claudeReply("max_tokens"));
    assert.equal(run.notes.length, 1);
  });

  test("a thinking block keeps its signature next to a cut call", async () => {
    const thinking = [{ type: "thinking" }, { type: "thinking_delta", thinking: "hmm" }, { type: "signature_delta", signature: "sig" }];
    const run = await runClaude(claudeReply("max_tokens", thinking, claudeTool("a", "write_file", "")), FINAL_CLAUDE);
    assert.equal(run.messages[1].content[0].signature, "sig");
    assert.deepEqual(run.calls, []);
  });

  test("a finished tool call runs as before", async () => {
    const run = await runClaude(claudeReply("tool_use", claudeTool("a", "write_file", '{"path":"a"}')), FINAL_CLAUDE);
    assert.deepEqual(run.calls, [["write_file", { path: "a" }]]);
  });
});

function runGemini(...replies) {
  let n = 0;
  const generateContentStream = async () => {
    const { text = "", calls = [], finishReason } = replies[Math.min(n++, replies.length - 1)];
    const parts = [...(text ? [{ text }] : []), ...calls.map((functionCall) => ({ functionCall }))];
    return {
      stream: (async function* () { yield { candidates: [{ content: { parts }, finishReason }] }; })(),
      response: { usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 }, functionCalls: () => calls },
    };
  };
  return runCloud(runGeminiLoop, { getGenerativeModel: () => ({ generateContentStream }) }, { getGeminiTools: () => [] });
}

describe("Gemini", () => {
  test("a cut text answer shows one note and keeps the history clean", async () => {
    const run = await runGemini({ text: "Once", finishReason: "MAX_TOKENS" });
    assert.equal(run.notes.length, 1);
    assert.match(run.notes[0], LENGTH_LIMIT);
    assert.doesNotMatch(run.history, LENGTH_LIMIT);
  });

  test("a cut call with no arguments does not run", async () => {
    const run = await runGemini({ calls: [{ name: "delete_file", args: {} }], finishReason: "MAX_TOKENS" }, { text: "Done.", finishReason: "STOP" });
    assert.deepEqual(run.calls, []);
    assert.match(run.toolResults[0].content, CUT_ADVICE);
    assertPaired(run);
  });

  test("a finished call with no arguments runs as before", async () => {
    const run = await runGemini({ calls: [{ name: "db_schema", args: {} }], finishReason: "STOP" }, { text: "Done.", finishReason: "STOP" });
    assert.deepEqual(run.calls, [["db_schema", {}]]);
  });
});
