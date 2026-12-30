import "#require-box";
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
};

function sseTurn(genTps) {
  const enc = new TextEncoder();
  const chunks = [
    'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":""}}],"usage":null}\n\n',
    'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":null}],"usage":null}\n\n',
    `data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],`
      + `"usage":{"input_tokens":10,"output_tokens":2}`
      + `${genTps === null ? "" : `,"timings":{"predicted_per_second":${genTps},"prompt_per_second":50}`}}\n\n`,
    'data: [DONE]\n\n',
  ];
  return new ReadableStream({
    start(ctrl) { for (const c of chunks) ctrl.enqueue(enc.encode(c)); ctrl.close(); },
  });
}

function makeFetchMock(queue) {
  let i = 0;
  return async (url) => {
    const tag = String(url);
    if (tag.includes("/health")) return { ok: true, status: 200, text: async () => "" };
    if (tag.includes("/chat/completions")) {
      const genTps = queue[i++];
      return { ok: true, status: 200, body: sseTurn(genTps), text: async () => "" };
    }
    return { ok: false, status: 404, text: async () => "Not found" };
  };
}

async function makeLlamaCppAgent(t) {
  stubMcpTransport(t);
  process.env.AI_PROVIDER = "llamacpp";
  process.env.LLAMACPP_MODEL = "test/slow-model";
  return createAgent({ root: FAKE_ROOT, version: "1.0.0" });
}

function makeChat(agent, emitter) {
  const messages = [];
  let turns = 0;
  const say = async (count = 1) => {
    for (let i = 0; i < count; i++) {
      messages.push({ role: "user", content: `turn ${turns++}` });
      await agent.runAgentLoop(messages, emitter);
    }
  };
  return { messages, say };
}

function slowTurnEvents(emitterSend) {
  return emitterSend.mock.calls
    .map(c => c.arguments[0])
    .filter(m => m.type === "slow_local_turn_detected");
}

describe("Slow-turn diagnostic (llamacpp.md Phase 5)", () => {
  test("fires once after 3 consecutive slow turns, not before", async (t) => {
    t.mock.method(globalThis, "fetch", makeFetchMock([2, 2, 2]));
    const agent = await makeLlamaCppAgent(t);
    const emitter = { send: t.mock.fn() };
    const chat = makeChat(agent, emitter);

    await chat.say();
    assert.equal(slowTurnEvents(emitter.send).length, 0, "1 slow turn: no evidence yet");

    await chat.say();
    assert.equal(slowTurnEvents(emitter.send).length, 0, "2 slow turns: still not enough evidence");

    await chat.say();
    const events = slowTurnEvents(emitter.send);
    assert.equal(events.length, 1, "3rd consecutive slow turn fires the diagnostic");
    assert.equal(events[0].model, "test/slow-model");
    assert.equal(events[0].genTps, 2);
    assert.ok(events[0].hint, "carries a recommendation string");
  });

  test("does not fire again in the same session once emitted", async (t) => {
    t.mock.method(globalThis, "fetch", makeFetchMock([1, 1, 1, 1, 1]));
    const agent = await makeLlamaCppAgent(t);
    const emitter = { send: t.mock.fn() };
    const chat = makeChat(agent, emitter);

    await chat.say(5);
    assert.equal(slowTurnEvents(emitter.send).length, 1, "latched — fires exactly once per session");
  });

  test("a fast turn resets the streak", async (t) => {
    t.mock.method(globalThis, "fetch", makeFetchMock([2, 2, 50, 2, 2]));
    const agent = await makeLlamaCppAgent(t);
    const emitter = { send: t.mock.fn() };
    const chat = makeChat(agent, emitter);

    await chat.say(5);
    assert.equal(slowTurnEvents(emitter.send).length, 0, "streak reset by the fast turn — never reached 3 in a row");
  });

  test("fast turns never fire the diagnostic", async (t) => {
    t.mock.method(globalThis, "fetch", makeFetchMock([80, 80, 80]));
    const agent = await makeLlamaCppAgent(t);
    const emitter = { send: t.mock.fn() };
    const chat = makeChat(agent, emitter);

    await chat.say(3);
    assert.equal(slowTurnEvents(emitter.send).length, 0);
  });

  test("slow turns of two chats are not added together (F-R4-A05-4)", async (t) => {
    t.mock.method(globalThis, "fetch", makeFetchMock([2, 2, 2, 2, 2, 2]));
    const agent = await makeLlamaCppAgent(t);
    const emitter = { send: t.mock.fn() };
    const first = makeChat(agent, emitter);
    const second = makeChat(agent, emitter);

    await first.say(2);
    await second.say(2);
    assert.equal(slowTurnEvents(emitter.send).length, 0);
    await first.say();
    assert.equal(slowTurnEvents(emitter.send).length, 1);
    await second.say();
    assert.equal(slowTurnEvents(emitter.send).length, 2, "a warning in one chat does not silence the other chat");
  });

  test("a model switch starts the count again, and the new model can be reported (F-R4-A05-4)", async (t) => {
    t.mock.method(globalThis, "fetch", makeFetchMock([2, 2, 2, 2, 2, 2]));
    const agent = await makeLlamaCppAgent(t);
    const emitter = { send: t.mock.fn() };
    const chat = makeChat(agent, emitter);

    await chat.say(3);
    agent.setProvider({ name: "llamacpp", model: "test/other-model" });
    await chat.say(2);
    assert.deepEqual(slowTurnEvents(emitter.send).map(e => e.model), ["test/slow-model"]);
    await chat.say();
    assert.deepEqual(slowTurnEvents(emitter.send).map(e => e.model), ["test/slow-model", "test/other-model"]);
  });

  test("a turn without a measured speed does not count the old speed again (F-R4-A05-4)", async (t) => {
    t.mock.method(globalThis, "fetch", makeFetchMock([2, 2, null, null]));
    const agent = await makeLlamaCppAgent(t);
    const emitter = { send: t.mock.fn() };

    await makeChat(agent, emitter).say(4);
    assert.equal(slowTurnEvents(emitter.send).length, 0);
  });

  test("a new chat in the same tab starts the count again (F-R4-A05-4)", async (t) => {
    t.mock.method(globalThis, "fetch", makeFetchMock([2, 2, 2, 2]));
    const agent = await makeLlamaCppAgent(t);
    const emitter = { send: t.mock.fn() };
    const chat = makeChat(agent, emitter);

    await chat.say(2);
    chat.messages.length = 0;
    await chat.say(2);
    assert.equal(slowTurnEvents(emitter.send).length, 0);
  });
});
