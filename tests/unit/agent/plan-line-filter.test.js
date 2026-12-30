import "#require-box";
import { test, describe, mock } from "node:test";
import assert from "node:assert/strict";
import { installPlanLineFilter } from "../../../lib/agent/plan-line-filter.js";
import { findPlanBlock, stripPlanBlocks } from "../../../lib/agent/plan-block.js";
import { parseWorkflowRow } from "../../../lib/agent/workflow-replay.js";
import { ToolExecutor } from "../../../lib/tools/executor.js";

const SCREEN_PLAN = "APERIO_PLAN: {\n  \"steps\": [\n    { \"tool\": \"write_file\", \"args\": { \"content\": \"Task item 1\\\\nTask item 2\\\\nTask item 3\", \"path\": \"todo.md\" }, \"purpose\": \"Create todo.md with the initial 3 lines.\" },\n    { \"tool\": \"read_file\", \"args\": { \"path\": \"todo.md\" }, \"purpose\": \"Read the existing content.\" },\n    { \"tool\": \"write_file\", \"args\": { \"content\": \"[Content from Step 2]\\\\nTask item 4\", \"path\": \"todo.md\" }, \"purpose\": \"Append the 4th line.\" }\n  ],\n  \"parallel\": []\n}";

function stream(chunks, endText = chunks.join("")) {
  const sent = [];
  const emitter = { send: msg => sent.push(msg) };
  const original = emitter.send;
  const filter = installPlanLineFilter(emitter);
  emitter.send({ type: "stream_start" });
  for (const text of chunks) emitter.send({ type: "token", text });
  emitter.send({ type: "stream_end", text: endText });
  filter.restore();
  assert.equal(emitter.send, original, "restore puts back the exact original send");
  const tokens = sent.filter(m => m.type === "token").map(m => m.text).join("");
  return { tokens, end: sent.find(m => m.type === "stream_end").text, types: sent.map(m => m.type) };
}

const chunked = (text, size) => text.match(new RegExp(`[\\s\\S]{1,${size}}`, "g"));

describe("installPlanLineFilter", () => {
  test("hides a plan written over many lines, streamed in small chunks", () => {
    const { tokens, end } = stream(chunked(`${SCREEN_PLAN}\nOn it.`, 7));
    assert.equal(tokens, "On it.");
    assert.equal(end, "On it.");
  });

  test("hides a plan that comes after other text", () => {
    assert.equal(stream(["Sure.\n", SCREEN_PLAN]).tokens, "Sure.\n");
  });

  test("drops a one-line plan split across chunks and keeps the text after it", () => {
    assert.equal(stream(["APER", "IO_PLAN:{\"steps\":[]}", "\nHello ", "there"]).tokens, "Hello there");
  });

  test("passes normal text through unchanged", () => {
    const { tokens, end } = stream(["The ", "answer is 42.\nNext line."]);
    assert.equal(tokens, "The answer is 42.\nNext line.");
    assert.equal(end, "The answer is 42.\nNext line.");
  });

  test("keeps short text that only looks like the start of the marker", () => {
    const { tokens, types } = stream(["AP"]);
    assert.equal(tokens, "AP");
    assert.deepEqual(types, ["stream_start", "token", "stream_end"]);
  });

  test("leaves the marker alone when it is not at the start of a line", () => {
    assert.equal(stream(["Use APERIO_PLAN: lines."]).tokens, "Use APERIO_PLAN: lines.");
  });
});

describe("findPlanBlock / stripPlanBlocks", () => {
  test("finds the whole multi-line plan JSON", () => {
    const block = findPlanBlock(`${SCREEN_PLAN}\nrest`);
    assert.equal(JSON.parse(block.json).steps.length, 3);
  });

  test("removes plan blocks and returns other text untouched", () => {
    assert.equal(stripPlanBlocks(`${SCREEN_PLAN}\nDone.`), "Done.");
    assert.equal(stripPlanBlocks("Done."), "Done.");
  });
});

describe("ToolExecutor with a plan in the reply", () => {
  function makeExecutor() {
    const callTool = mock.fn(async () => "ok");
    const emitter = { send: mock.fn() };
    const messages = [{ role: "user", content: "Write todo.md with 3 lines, then add a 4th line." }];
    const executor = new ToolExecutor(callTool, emitter, messages, ["write_file", "read_file"]);
    executor.allowPlanOnly = true;
    const streamHandler = { flushRemainingTokenBuffer: mock.fn(), flushBufferedContent: mock.fn(), tokenBuffer: "" };
    return { executor, callTool, messages, streamHandler };
  }

  for (const thinks of [false, true]) {
    test(`a plan-only reply runs no tool and keeps the turn going (thinks=${thinks})`, async () => {
      const { executor, callTool, messages, streamHandler } = makeExecutor();
      const reply = thinks
        ? await executor.executeThinkingResponse(SCREEN_PLAN, [], streamHandler, true)
        : await executor.executeNonThinkingResponse(SCREEN_PLAN, [], streamHandler);
      assert.equal(reply, null, "null means the loop calls the model again");
      assert.equal(executor.planOnly, true);
      assert.equal(callTool.mock.calls.length, 0, "a plan step must never run as a tool call");
      assert.match(messages.at(-1).content[0].text, /APERIO_PLAN/, "the plan stays in history so the planner can read it");
    });
  }

  test("a plan followed by a real text tool call runs the real call, not the plan's first step", async () => {
    const { executor, callTool, streamHandler } = makeExecutor();
    const text = `${SCREEN_PLAN}\n{"name": "read_file", "arguments": {"path": "notes.md"}}`;
    await executor.executeNonThinkingResponse(text, [], streamHandler);
    assert.equal(callTool.mock.calls.length, 1);
    assert.equal(callTool.mock.calls[0].arguments[0], "read_file");
    assert.deepEqual(callTool.mock.calls[0].arguments[1], { path: "notes.md" });
  });

  test("a second plan-only reply in the same turn is not allowed to loop", async () => {
    const { executor, callTool, streamHandler } = makeExecutor();
    executor.allowPlanOnly = false;
    const reply = await executor.executeNonThinkingResponse(SCREEN_PLAN, [], streamHandler);
    assert.notEqual(reply, null);
    assert.equal(callTool.mock.calls.length, 0);
  });
});

describe("parseWorkflowRow", () => {
  test("reads id, title and text from a recall row", () => {
    const row = "[WORKFLOW] Weekly report [similarity: 82.0%] (importance: 3)\nstep one\nTags: none\nID: wf-1";
    assert.deepEqual(parseWorkflowRow(row), { id: "wf-1", title: "Weekly report", text: row });
  });

  test("returns null for no match or a non-workflow row", () => {
    assert.equal(parseWorkflowRow(""), null);
    assert.equal(parseWorkflowRow("No memories found."), null);
    assert.equal(parseWorkflowRow("[FACT] x (importance: 3)\ny\nTags: none\nID: f-1"), null);
  });
});
