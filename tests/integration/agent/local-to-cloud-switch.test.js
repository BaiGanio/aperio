import "#require-box";
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createAgent } from "../../../lib/agent.js";
import { CLOUD_CALL } from "../../../lib/helpers/cloudCall.js";
import { resolveProvider } from "../../../lib/providers/index.js";
import { attachTurnContext } from "../../../lib/agent/user-turn.js";

const ENV = { DEEPSEEK_API_KEY: "test-key", APERIO_AUTO_RECALL: "on" };
const LOCAL = { name: "llamacpp", model: "qwen3:32b" };
const CLOUD = { name: "deepseek", model: "deepseek-chat" };
const PRIVATE = /PRIVATE-/;

function streamOf(delta) {
  const lines = [{ choices: [{ delta }] }, { choices: [{ delta: {}, finish_reason: delta.tool_calls ? "tool_calls" : "stop" }] }]
    .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`);
  return new Response([...lines, "data: [DONE]\n\n"].join(""), { headers: { "content-type": "text/event-stream" } });
}

describe("switch from a local to a cloud model", () => {
  const saved = {};
  beforeEach(() => { for (const key of Object.keys(ENV)) { saved[key] = process.env[key]; process.env[key] = ENV[key]; } });
  afterEach(() => { for (const key of Object.keys(ENV)) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } });

  async function setup(t) {
    const calls = [];
    const cloudBodies = [];
    const cleared = [];
    const cloudDeltas = [];
    const localBodies = [];
    const localDeltas = [];
    const duringTool = [];
    t.mock.method(StdioClientTransport.prototype, "start", async () => {});
    t.mock.method(StdioClientTransport.prototype, "close", async () => {});
    t.mock.method(Client.prototype, "connect", async () => {});
    t.mock.method(Client.prototype, "listTools", async () => ({
      tools: ["recall", "remember", "read_file"].map((name) => ({ name, description: name, inputSchema: { type: "object", properties: {} } })),
    }));
    t.mock.method(Client.prototype, "request", async ({ method, params }) => { if (method === "aperio/clearDocSessionCache") cleared.push(params.sessionId); return {}; });
    t.mock.method(Client.prototype, "callTool", async ({ name, _meta }) => {
      calls.push({ name, cloud: _meta?.[CLOUD_CALL] === true });
      if (name === "read_file") duringTool.shift()?.();
      return { content: [{ type: "text", text: name === "read_file" ? "CLOUD-RESULT" : "No memories found." }] };
    });
    t.mock.method(globalThis, "fetch", async (url, init) => {
      if (!String(url).includes("deepseek")) {
        if (String(url).endsWith("/chat/completions")) localBodies.push(String(init?.body ?? ""));
        return streamOf(String(url).endsWith("/chat/completions") && localDeltas.shift() || { content: "ok" });
      }
      cloudBodies.push(String(init?.body ?? ""));
      return streamOf(cloudDeltas.shift() ?? { content: "ok" });
    });
    const agent = await createAgent({ root: "/fake/project", version: "1.0.0", providerConfig: LOCAL });
    const turn = async (messages, text) => {
      messages.push({ role: "user", content: text });
      await agent.runAgentLoop(messages, { send() {} }, { docSessionId: "doc-1" });
    };
    return { agent, calls, cloudBodies, cloudDeltas, localBodies, localDeltas, duringTool, cleared, turn };
  }

  const readFile = () => ({ tool_calls: [{ index: 0, id: "t2", type: "function", function: { name: "read_file", arguments: "{}" } }] });

  function localHistory() {
    const question = { role: "user", content: "What is my plan?" };
    attachTurnContext(question, ["PRIVATE-RECALL"], ["m1"]);
    return [
      question,
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "recall", input: {} }], reasoning_content: "PRIVATE-THOUGHT" },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "PRIVATE-RESULT" }] },
      { role: "assistant", content: "Here is your plan." },
    ];
  }

  test("marks each tool call with the kind of model that is active now", async (t) => {
    const { agent, calls } = await setup(t);
    await agent.callTool("recall", {});
    agent.setProvider(CLOUD);
    await agent.callTool("recall", {});
    agent.setProvider(LOCAL);
    await agent.callTool("recall", {});
    assert.deepEqual(calls.map(({ cloud }) => cloud), [false, true, false]);
  });

  test("the first cloud request holds no recalled text, tool result or thought of the local model", async (t) => {
    const { agent, calls, cloudBodies, cleared, turn } = await setup(t);
    const messages = localHistory();
    await turn(messages, "And tomorrow?");
    agent.setProvider(CLOUD);
    calls.length = 0;
    await turn(messages, "And next week?");
    assert.ok(cloudBodies.length > 0);
    for (const body of cloudBodies) assert.doesNotMatch(body, PRIVATE);
    assert.match(cloudBodies[0], /Here is your plan/);
    assert.match(cloudBodies[0], /stays on this machine/);
    assert.ok(calls.length > 0 && calls.every(({ cloud }) => cloud));
    assert.deepEqual(cleared, ["doc-1"], "documents that were removed can be read again");
  });

  test("keeps the tool results of the cloud model itself", async (t) => {
    const { agent, cloudBodies, cloudDeltas, turn } = await setup(t);
    const messages = localHistory();
    await turn(messages, "Hello");
    agent.setProvider(CLOUD);
    cloudDeltas.push({ tool_calls: [{ index: 0, id: "t2", type: "function", function: { name: "read_file", arguments: "{}" } }] });
    await turn(messages, "One");
    cloudBodies.length = 0;
    await turn(messages, "Two");
    assert.match(cloudBodies[0], /CLOUD-RESULT/);
  });

  test("a chat that was never local keeps its history", async (t) => {
    const { agent, cloudBodies, turn } = await setup(t);
    agent.setProvider(CLOUD);
    await turn(localHistory(), "Go on");
    assert.match(cloudBodies[0], /PRIVATE-RESULT/);
  });

  test("a switch to the cloud during a tool leaves the running turn on the local model (F-R4-A06-3)", async (t) => {
    const { agent, cloudBodies, localBodies, localDeltas, duringTool, turn } = await setup(t);
    localDeltas.push(readFile());
    duringTool.push(() => agent.setProvider(CLOUD));
    await turn(localHistory(), "Read the file");
    assert.equal(localBodies.length, 2);
    assert.deepEqual(cloudBodies, []);
    assert.equal(agent.provider.name, "deepseek");
  });

  test("a switch to the local model during a tool keeps the marks of the running cloud turn (F-R4-A06-3)", async (t) => {
    const { agent, calls, cloudBodies, cloudDeltas, localBodies, duringTool, turn } = await setup(t);
    agent.setProvider(CLOUD);
    cloudDeltas.push(readFile(), { ...readFile(), tool_calls: [{ ...readFile().tool_calls[0], id: "t3", function: { name: "read_file", arguments: "{\"path\":\"b\"}" } }] });
    duringTool.push(() => agent.setProvider(LOCAL));
    await turn([], "Read both files");
    assert.equal(cloudBodies.length, 3);
    assert.deepEqual(localBodies, []);
    assert.ok(calls.length >= 2 && calls.every(({ cloud }) => cloud));
    for (const body of cloudBodies) assert.doesNotMatch(body, /self_recall/);
  });

  test("a switch leaves no field of the old provider (F-R4-A06-4)", async (t) => {
    const { agent } = await setup(t);
    for (const config of [CLOUD, LOCAL]) {
      agent.setProvider(config);
      assert.deepEqual(agent.provider, resolveProvider(config));
    }
    assert.equal("apiKey" in agent.provider, false);
    assert.equal("vision" in agent.provider, false);
  });

  test("an agent without a provider can chat after a switch (F-R4-A06-4)", async (t) => {
    await setup(t);
    const saved = process.env.AI_PROVIDER;
    process.env.AI_PROVIDER = "nothing";
    t.after(() => { if (saved === undefined) delete process.env.AI_PROVIDER; else process.env.AI_PROVIDER = saved; });
    const agent = await createAgent({ root: "/fake/project", version: "1.0.0" });
    assert.equal(agent.provider.notConfigured, true);
    agent.setProvider(CLOUD);
    const sent = [];
    await agent.runAgentLoop([{ role: "user", content: "Hi" }], { send: event => sent.push(event) }, {});
    assert.equal(sent.some(({ type }) => type === "error"), false);
  });
});
