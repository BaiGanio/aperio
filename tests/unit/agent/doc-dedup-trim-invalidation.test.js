import { test, describe, mock } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createAgent } from "../../../lib/agent.js";

const FAKE_ROOT = "/fake/project";

const stubMcpTransport = (t) => {
  t.mock.method(StdioClientTransport.prototype, "start", async () => {});
  t.mock.method(StdioClientTransport.prototype, "close", async () => {});
  t.mock.method(Client.prototype, "connect", async () => {});
  t.mock.method(Client.prototype, "listTools", async () => ({ tools: [] }));
  t.mock.method(Client.prototype, "callTool", async () => ({
    content: [{ type: "text", text: "No memories found." }],
  }));
  const requestMock = t.mock.method(Client.prototype, "request", async () => ({}));
  return requestMock;
};

function sseTurn() {
  const enc = new TextEncoder();
  const chunks = [
    'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":""}}],"usage":null}\n\n',
    'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":null}],"usage":null}\n\n',
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],'
      + '"usage":{"input_tokens":10,"output_tokens":2},'
      + '"timings":{"predicted_per_second":50,"prompt_per_second":50}}\n\n',
    'data: [DONE]\n\n',
  ];
  return new ReadableStream({
    start(ctrl) { for (const c of chunks) ctrl.enqueue(enc.encode(c)); ctrl.close(); },
  });
}

function makeFetchMock() {
  return async (url) => {
    const tag = String(url);
    if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
    if (tag.includes("/chat/completions")) {
      return { ok: true, status: 200, body: sseTurn(), text: async () => "" };
    }
    return { ok: false, status: 404, text: async () => "Not found" };
  };
}

async function makeLlamaCppAgent(t) {
  const requestMock = stubMcpTransport(t);
  process.env.AI_PROVIDER = "llamacpp";
  process.env.LLAMACPP_MODEL = "test/dedup-model";
  const agent = await createAgent({ root: FAKE_ROOT, version: "1.0.0" });
  return { agent, requestMock };
}

function clearCalls(requestMock) {
  return requestMock.mock.calls
    .map(c => c.arguments[0])
    .filter(req => req?.method === "aperio/clearDocSessionCache");
}

function longHistory(count) {
  return Array.from({ length: count }, (_, index) => ({
    role: index % 2 ? "assistant" : "user",
    content: `message ${index} ` + "x".repeat(600),
  }));
}

async function makeSmallWindowAgent(t) {
  const made = await makeLlamaCppAgent(t);
  made.agent.provider.contextWindow = 8192;
  return made;
}

describe("context trims invalidate the connection's doc_batch dedup cache and hand the cut turns to the caller", () => {
  test("a history trim clears the dedup cache for the loop's docSessionId and cuts the stored history", async (t) => {
    t.mock.method(globalThis, "fetch", makeFetchMock());
    const { agent, requestMock } = await makeSmallWindowAgent(t);
    const emitter = { send: t.mock.fn() };
    const trimmed = [];

    const messages = longHistory(45);
    const original = [...messages];
    await agent.runAgentLoop(messages, emitter, { docSessionId: "conn-1", onHistoryTrimmed: dropped => trimmed.push(dropped) });

    const calls = clearCalls(requestMock);
    assert.equal(calls.length, 1, "one trim in this single-hop turn — exactly one clear");
    assert.equal(calls[0].params.sessionId, "conn-1");
    assert.equal(trimmed.length, 1, "the cut turns go to the caller once");
    assert.ok(trimmed[0].length > 0 && trimmed[0].length % 2 === 0, "whole turns: a user message and its answer");
    assert.deepEqual(trimmed[0], original.slice(0, trimmed[0].length), "the oldest turns, in order");
    assert.equal(messages[0], original[trimmed[0].length], "the stored history now starts at the first kept turn");
    const trimEvents = emitter.send.mock.calls.map(c => c.arguments[0]).filter(e => e.type === "context_trimmed");
    assert.equal(trimEvents.length, 1, "one context_trimmed event");
    assert.equal(trimEvents[0].dropped, trimmed[0].length);
  });

  test("a short history under the trim mark clears nothing and keeps every message", async (t) => {
    t.mock.method(globalThis, "fetch", makeFetchMock());
    const { agent, requestMock } = await makeLlamaCppAgent(t);
    const emitter = { send: t.mock.fn() };
    const trimmed = [];

    const messages = [
      { role: "user", content: "one" },
      { role: "assistant", content: "two" },
      { role: "user", content: "three" },
    ];
    await agent.runAgentLoop(messages, emitter, { docSessionId: "conn-2", onHistoryTrimmed: dropped => trimmed.push(dropped) });

    assert.deepEqual(clearCalls(requestMock), []);
    assert.deepEqual(trimmed, []);
    assert.equal(messages[0].content, "one");
  });

  test("a loop without a docSessionId (non-WebSocket caller) never clears anything", async (t) => {
    t.mock.method(globalThis, "fetch", makeFetchMock());
    const { agent, requestMock } = await makeSmallWindowAgent(t);
    const emitter = { send: t.mock.fn() };

    await agent.runAgentLoop(longHistory(45), emitter, {});

    assert.deepEqual(clearCalls(requestMock), [],
      "no docSessionId — there is no connection-scoped dedup cache to invalidate");
  });

  test("every later trim clears again — there is no latch", async (t) => {
    t.mock.method(globalThis, "fetch", makeFetchMock());
    const { agent, requestMock } = await makeSmallWindowAgent(t);
    const emitter = { send: t.mock.fn() };

    const messages = longHistory(45);
    await agent.runAgentLoop(messages, emitter, { docSessionId: "conn-3" });
    messages.push(...longHistory(45));
    await agent.runAgentLoop(messages, emitter, { docSessionId: "conn-3" });

    const calls = clearCalls(requestMock);
    assert.equal(calls.length, 2, "each trim invalidates");
    assert.ok(calls.every(c => c.params.sessionId === "conn-3"));
  });
});

describe("a user turn too big for the window", () => {
  test("ends with one context_full error, no model call, and the user's words kept", async (t) => {
    const fetchMock = t.mock.method(globalThis, "fetch", makeFetchMock());
    const { agent } = await makeSmallWindowAgent(t);
    const emitter = { send: t.mock.fn() };
    const huge = { role: "user", content: "y".repeat(60_000) };
    const messages = [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }, huge];

    const text = await agent.runAgentLoop(messages, emitter, { docSessionId: "conn-4" });

    assert.equal(text, "");
    const errors = emitter.send.mock.calls.map(c => c.arguments[0]).filter(e => e.type === "error");
    assert.equal(errors.length, 1);
    assert.equal(errors[0].code, "context_full");
    assert.equal(fetchMock.mock.calls.filter(c => String(c.arguments[0]).includes("/chat/completions")).length, 0);
    assert.equal(messages.at(-1), huge);
  });
});
