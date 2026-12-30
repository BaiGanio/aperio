import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAgent } from "../../lib/agent.js";
import { makeSinkEmitter } from "../../lib/emitters/sinkEmitter.js";
import { runWithPaths } from "../../lib/routes/paths.js";
import { stubMcpTransport } from "./run-scenario.js";

const genericSchema = { type: "object", properties: {}, additionalProperties: true };
const SCOPE_PREFERENCE = "[PREFERENCE] Invoices live in finance [similarity: 80.0%] (importance: 3)\nSearch /data/finance for invoices.\nTags: scope:invoices\nID: 11111111-1111-4111-8111-111111111111";
const RAG_BLOCK = "## Relevant earlier context\nUser: the invoice total was 42";

async function startChat(t, recall) {
  stubMcpTransport(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aperio-turn-context-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const prepared = [];
  const script = Object.assign([{ text: "ok" }], { prepared });
  const agent = await createAgent({
    root,
    version: "1.0.0-harness",
    providerConfig: { name: "mock", script },
    hostTools: [{ name: "recall", description: "Recall stored memories", inputSchema: genericSchema, handler: recall }],
  });
  const messages = [];
  const turn = async (text, opts = {}) => {
    messages.push({ role: "user", content: text });
    const sink = makeSinkEmitter();
    await runWithPaths([root], [root], root, () => agent.runAgentLoop(messages, sink.emitter, opts, () => null, () => {}));
    return prepared.at(-1);
  };
  return { turn, messages, agent };
}

const preferenceRecall = async (args) =>
  args?.type === "preference" && /invoice/i.test(args.query ?? "") ? SCOPE_PREFERENCE : "No memories found.";

test("a scope preference and earlier context go into the user turn, so the system prompt keeps its bytes", async (t) => {
  const { turn, messages } = await startChat(t, preferenceRecall);
  const first = await turn("hello");
  const second = await turn("find my invoices", { turnContext: [RAG_BLOCK] });
  const third = await turn("thanks");

  assert.equal(second.systemPrompt, first.systemPrompt, "turn 2 must not edit the system prompt");
  assert.equal(third.systemPrompt, first.systemPrompt);
  assert.doesNotMatch(second.systemPrompt, /SEARCH SCOPE PREFERENCES|Relevant earlier context/);

  const sent = second.messages.find(m => typeof m.content === "string" && m.content.endsWith("find my invoices"));
  assert.ok(sent, "the user turn carries the context before the user's words");
  assert.match(sent.content, /^## Relevant earlier context/);
  assert.match(sent.content, /SEARCH SCOPE PREFERENCES[\s\S]*"invoices": search \/data\/finance/);

  const resent = third.messages.find(m => typeof m.content === "string" && m.content.endsWith("find my invoices"));
  assert.equal(resent.content, sent.content, "turn 3 resends turn 2 byte for byte");
  assert.equal(messages.find(m => m.role === "user" && String(m.content).endsWith("find my invoices")).content, "find my invoices",
    "the stored history keeps only the user's own words");
});

const COFFEE = "[FACT] Maya's coffee [similarity: 71.0%] (importance: 3)\nMaya drinks oat flat whites.\nTags: none\nID: 22222222-2222-4222-8222-222222222222";
const PAGER = "[FACT] Pager rota [similarity: 55.0%] (importance: 3)\nSam has the pager this week.\nTags: none\nID: 33333333-3333-4333-8333-333333333333";

function memoryRecall(calls) {
  return async (args) => {
    calls.push(args);
    return args?.search_mode === "semantic" ? [COFFEE, PAGER].join("\n---\n") : "No memories found.";
  };
}

const sentText = (prepared, words) => prepared.messages.find(m => typeof m.content === "string" && m.content.endsWith(words))?.content;

test("code recall adds the best memories to the user turn once, and the system prompt keeps its bytes", async (t) => {
  const calls = [];
  const { turn, messages } = await startChat(t, memoryRecall(calls));
  const first = await turn("what coffee should I get for Maya?");
  const second = await turn("and for the team?");

  const semantic = calls.filter(a => a.search_mode === "semantic" && a.type !== "workflow");
  assert.equal(semantic.length, 2, "code recall runs on every turn");
  assert.equal(semantic[0].query, "what coffee should I get for Maya?");
  assert.equal(semantic[0].min_score, 0.5);
  assert.equal(semantic[0].limit, 5);

  const sent = sentText(first, "what coffee should I get for Maya?");
  assert.match(sent, /^Memories that may help \(a preview, not everything stored\):/);
  assert.match(sent, /oat flat whites[\s\S]*Sam has the pager[\s\S]*what coffee should I get for Maya\?$/);
  assert.doesNotMatch(first.systemPrompt, /oat flat whites/);

  assert.equal(second.systemPrompt, first.systemPrompt);
  assert.equal(sentText(second, "what coffee should I get for Maya?"), sent, "turn 2 resends turn 1 byte for byte");
  assert.equal(sentText(second, "and for the team?"), "and for the team?", "a memory already sent is not sent again");
  assert.equal(semantic[1].limit, 7, "the search asks for more rows when some were already sent");
  assert.equal(messages[0].content, "what coffee should I get for Maya?", "the stored history keeps only the user's words");
});

test("APERIO_AUTO_RECALL=off turns code recall off; the model keeps the recall tool", async (t) => {
  const previous = process.env.APERIO_AUTO_RECALL;
  process.env.APERIO_AUTO_RECALL = "off";
  t.after(() => { if (previous === undefined) delete process.env.APERIO_AUTO_RECALL; else process.env.APERIO_AUTO_RECALL = previous; });
  const calls = [];
  const { turn } = await startChat(t, memoryRecall(calls));
  const first = await turn("what coffee should I get for Maya?");
  assert.equal(calls.filter(a => a.search_mode === "semantic").length, 0);
  assert.equal(sentText(first, "what coffee should I get for Maya?"), "what coffee should I get for Maya?");
});

test("an internal call with noTools gets no code recall", async (t) => {
  const calls = [];
  const { turn } = await startChat(t, memoryRecall(calls));
  await turn("summarize this", { noTools: true });
  assert.equal(calls.filter(a => a.search_mode === "semantic").length, 0);
});

test("an internal call with noTools cannot run a tool, also when the model asks for one", async (t) => {
  stubMcpTransport(t);
  const run = async (opts) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aperio-no-tools-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const queries = [];
    const agent = await createAgent({
      root,
      version: "1.0.0-harness",
      providerConfig: { name: "mock", script: [{ tool: "recall", args: { query: "from the model" } }, { text: "done" }] },
      hostTools: [{ name: "recall", description: "Recall stored memories", inputSchema: genericSchema, handler: async (args) => { queries.push(args?.query); return "No memories found."; } }],
    });
    await runWithPaths([root], [root], root, () => agent.runAgentLoop([{ role: "user", content: "summarize this" }], makeSinkEmitter().emitter, opts, () => null, () => {}));
    return queries.filter((query) => query === "from the model").length;
  };
  assert.equal(await run({ noTools: true }), 0);
  assert.equal(await run({}), 1);
});

test("a turn with no context sends the user's words unchanged", async (t) => {
  const { turn } = await startChat(t, async () => "No memories found.");
  const first = await turn("hello");
  assert.ok(first.messages.some(m => m.content === "hello"));
});

test("a memory that a trim removed comes back when it matches the new question (F-R4-A07-1)", async (t) => {
  const { turn, messages, agent } = await startChat(t, memoryRecall([]));
  const count = (prepared) => JSON.stringify(prepared.messages).split("oat flat whites").length - 1;
  const first = await turn("what coffee should I get for Maya?");
  assert.equal(count(first), 1);

  for (let i = 0; i < 20; i++) messages.push({ role: "user", content: `question ${i} ${"q ".repeat(900)}` }, { role: "assistant", content: `answer ${i} ${"a ".repeat(900)}` });
  agent.provider.contextWindow = 24_000;
  const second = await turn("remind me, what does Maya drink?");
  assert.ok(second.dropped > 0, "the old turn was trimmed");
  assert.equal(count(second), 1);
  assert.match(sentText(second, "remind me, what does Maya drink?"), /oat flat whites/);

  agent.provider.contextWindow = 128_000;
  assert.equal(count(await turn("and again?")), 1, "it is not sent twice");
});
