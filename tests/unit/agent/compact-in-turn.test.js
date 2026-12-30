import "#require-box";
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stubMcpTransport } from "../../harness/run-scenario.js";
import { createAgent } from "../../../lib/agent.js";

const saved = {};
let root;
before(() => {
  root = mkdtempSync(join(tmpdir(), "aperio-compact-"));
  for (const key of ["AI_PROVIDER", "LLAMACPP_MODEL", "LLAMA_CACHE"]) saved[key] = process.env[key];
  Object.assign(process.env, { AI_PROVIDER: "llamacpp", LLAMACPP_MODEL: "test/compact-model", LLAMA_CACHE: root });
});
after(() => {
  for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  rmSync(root, { recursive: true, force: true });
});

const sse = (text) => new ReadableStream({
  start(c) {
    const enc = new TextEncoder();
    const send = (json) => c.enqueue(enc.encode(`data: ${JSON.stringify(json)}\n\n`));
    send({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] });
    send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
    c.enqueue(enc.encode("data: [DONE]\n\n"));
    c.close();
  },
});

async function makeAgent(t, onSummary, hostTools = [], { tokensPerChar = null } = {}) {
  stubMcpTransport(t);
  const bodies = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const u = String(url);
    if (u.endsWith("/health")) return { ok: true, status: 200, text: async () => "" };
    if (tokensPerChar && u.endsWith("/tokenize")) {
      const { content } = JSON.parse(init.body);
      return { ok: true, status: 200, json: async () => ({ tokens: Array(Math.ceil(content.length * tokensPerChar)).fill(1) }) };
    }
    if (!u.includes("/chat/completions")) return { ok: false, status: 404, text: async () => "Not found" };
    const body = JSON.parse(init.body);
    bodies.push(body);
    const isSummary = JSON.stringify(body.messages).includes("Summarize the following conversation");
    if (isSummary) return onSummary(body, init);
    return { ok: true, status: 200, text: async () => "", body: sse("FINAL ANSWER") };
  });
  const agent = await createAgent({ root, version: "1.0.0", hostTools });
  agent.provider.contextWindow = 16_384;
  return { agent, bodies };
}

const okSummary = async () => ({ ok: true, status: 200, text: async () => "", body: sse("- goal: move the port to 5433") });

function chatWithToolJump() {
  const messages = [];
  for (let i = 0; i < 14; i++) {
    messages.push({ role: "user", content: `question ${i} ` + "q".repeat(1200) }, { role: "assistant", content: `answer ${i} ` + "a".repeat(1200) });
  }
  messages.push(
    { role: "user", content: "Read the config file." },
    { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "read_file", input: { path: "config" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "CONFIG " + "c".repeat(9000) }] },
  );
  return messages;
}

describe("automatic compact inside a turn", () => {
  test("a big tool result leads to a summary before the next model request", async (t) => {
    const { agent, bodies } = await makeAgent(t, okSummary);
    const messages = chatWithToolJump();
    const events = [];
    const trimmed = [];
    const text = await agent.runAgentLoop(messages, { send: (e) => events.push(e) }, { onHistoryTrimmed: (turns, summary) => trimmed.push({ turns, summary }) });

    assert.equal(text, "FINAL ANSWER");
    assert.equal(bodies.length, 2, "first the summary, then the answer");
    const answerRequest = JSON.stringify(bodies[1].messages);
    assert.match(answerRequest, /goal: move the port to 5433/);
    assert.match(answerRequest, /CONFIG ccc/);
    assert.doesNotMatch(answerRequest, /question 0 /);
    assert.equal(trimmed[0].summary, "- goal: move the port to 5433");
    const types = events.map((e) => e.type);
    assert.ok(types.indexOf("context_compacting") < types.indexOf("context_compacted"));
    assert.ok(!JSON.stringify(events).includes("goal: move the port"), "the summary is not shown as an answer");
  });

  test("a summary request that fails does not stop the chat, and its error text is not used as a summary", async (t) => {
    const { agent, bodies } = await makeAgent(t, async () => ({ ok: false, status: 500, text: async () => "engine exploded" }));
    const messages = chatWithToolJump();
    const events = [];
    const trimmed = [];
    const text = await agent.runAgentLoop(messages, { send: (e) => events.push(e) }, { onHistoryTrimmed: (turns, summary) => trimmed.push({ turns, summary }) });
    assert.equal(text, "FINAL ANSWER");
    assert.equal(trimmed[0].summary, null);
    assert.ok(trimmed[0].turns.length > 0);
    assert.doesNotMatch(JSON.stringify(bodies.at(-1)) + JSON.stringify(events), /engine exploded/);
  });

  test("stop during the summary ends the turn and keeps every message", async (t) => {
    let controller = null;
    const { agent, bodies } = await makeAgent(t, async (_body, init) => {
      controller.abort();
      if (init.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
      throw new Error("the summary request did not get the stop");
    });
    const messages = chatWithToolJump();
    const count = messages.length;
    const text = await agent.runAgentLoop(messages, { send() {} }, {}, () => controller, (c) => { controller = c; });
    assert.equal(text, "");
    assert.equal(messages.length, count);
    assert.equal(bodies.length, 1, "no answer request after the stop");
  });
});

describe("a local model keeps the folder rules (F-R4-A07-2)", () => {
  const RULES = "FOLDER-RULES: write only in /work";
  const count = (body) => JSON.stringify(body.messages).split("FOLDER-RULES").length - 1;
  const run = (agent, messages) => agent.runAgentLoop(messages, { send() {} }, { extraSystem: RULES });

  test("also when Aperio looks something up before the first request", async (t) => {
    const { agent, bodies } = await makeAgent(t, okSummary, [{
      name: "doc_repos", description: "List indexed folders", inputSchema: { type: "object", properties: {} }, handler: async () => "/bills",
    }]);
    await run(agent, [{ role: "user", content: "Which folders are indexed?" }]);
    assert.match(JSON.stringify(bodies[0].messages), /\/bills/);
    assert.equal(count(bodies[0]), 1);
  });

  test("also when the message that carried them is trimmed in the middle of a turn", async (t) => {
    const { agent, bodies } = await makeAgent(t, okSummary);
    const messages = [{ role: "user", content: "hello" }];
    await run(agent, messages);
    assert.equal(count(bodies[0]), 1);
    await run(agent, [...messages, ...chatWithToolJump()]);
    assert.ok(!JSON.stringify(bodies.at(-1).messages).includes("question 0 "), "the old turns were trimmed");
    assert.equal(count(bodies.at(-1)), 1);
  });

  test("and the text is sent once, so the prompt cache stays valid", async (t) => {
    const { agent, bodies } = await makeAgent(t, okSummary);
    const messages = [{ role: "user", content: "hello" }];
    await run(agent, messages);
    messages.push({ role: "user", content: "again" });
    await run(agent, messages);
    const [first, second] = bodies.map(body => body.messages);
    assert.equal(count(bodies[1]), 1);
    assert.deepEqual(second.slice(0, first.length), first);
  });
});

describe("old chat goes before the system prompt is cut (F-R4-A07-3)", () => {
  test("when the server counts more tokens than Aperio guessed", async (t) => {
    const { agent, bodies } = await makeAgent(t, okSummary, [], { tokensPerChar: 0.7 });
    await agent.runAgentLoop([{ role: "user", content: "hi" }], { send() {} }, {});
    const messages = [];
    for (let i = 0; i < 18; i++) messages.push({ role: "user", content: `question ${i} ${"q".repeat(900)}` }, { role: "assistant", content: `answer ${i} ${"a".repeat(900)}` });
    messages.push({ role: "user", content: "the new question" });
    const trimmed = [];
    await agent.runAgentLoop(messages, { send() {} }, { onHistoryTrimmed: (turns) => trimmed.push(...turns) });
    const sent = bodies.at(-1);
    assert.equal(sent.messages[0].content, bodies[0].messages[0].content, "the system prompt is complete");
    assert.ok(!JSON.stringify(sent.messages).includes("question 0 "));
    assert.match(sent.messages.at(-1).content, /the new question$/);
    assert.ok(JSON.stringify({ messages: sent.messages, tools: sent.tools }).length * 0.7 < 16_384 * 0.9, "the request fits");
    assert.ok(trimmed.length > 0, "the cut turns are saved");
    assert.ok(messages.length < 37, "the cut stays for the next request");
  });
});
