import { describe, test, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import logger from "../../../lib/helpers/logger.js";

const EMPTY_CACHE = mkdtempSync(join(tmpdir(), "aperio-prefix-test-"));
let runLlamaCppLoop, requestPrefixHash;
let prevCache;

before(async () => {
  prevCache = process.env.LLAMA_CACHE;
  process.env.LLAMA_CACHE = EMPTY_CACHE;
  for (const level of ["info", "warn", "error", "debug"]) mock.method(logger, level, () => {});
  ({ runLlamaCppLoop, requestPrefixHash } = await import("../../../lib/agent/providers/llamacpp.js"));
});

after(() => {
  mock.restoreAll();
  if (prevCache === undefined) delete process.env.LLAMA_CACHE; else process.env.LLAMA_CACHE = prevCache;
  rmSync(EMPTY_CACHE, { recursive: true, force: true });
});

const SYSTEM = "You are Aperio, a small local assistant that remembers. Be brief and honest.";
const TOOLS = [
  { type: "function", function: { name: "recall", description: "Search memories.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } },
  { type: "function", function: { name: "remember", description: "Save a memory.", parameters: { type: "object", properties: { content: { type: "string" } }, required: ["content"] } } },
];

const sse = (json) => `data: ${JSON.stringify(json)}\n\n`;
const DONE = "data: [DONE]\n\n";
const usage = { input_tokens: 10, output_tokens: 2 };
const reply = (text) => [
  sse({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }),
  sse({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage }),
  DONE,
];
const empty = () => [sse({ choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: "stop" }], usage }), DONE];
const leak = () => [
  sse({ choices: [{ index: 0, delta: { content: '<execute_tool>\ncall(recall, query="pixel")\n</execute_tool>' }, finish_reason: null }] }),
  sse({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage }),
  DONE,
];

function stream(chunks) {
  const enc = new TextEncoder();
  return new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(enc.encode(x)); c.close(); } });
}

function mockServer(t, replies) {
  const bodies = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const u = String(url);
    if (u.endsWith("/health")) return { ok: true, status: 200, text: async () => "" };
    if (u.endsWith("/chat/completions")) {
      bodies.push(JSON.parse(init.body));
      const next = replies.shift();
      if (!next) throw new Error("prefix test: the loop sent more requests than the script has replies");
      return { ok: true, status: 200, text: async () => "", body: stream(next) };
    }
    return { ok: false, status: 404, text: async () => "Not found" };
  });
  return bodies;
}

function makeCtx() {
  return {
    provider: { name: "llamacpp", model: "gemma4:e4b", llamacppBaseURL: "http://127.0.0.1:18432", baseURL: "http://127.0.0.1:18432/v1", contextWindow: 32768, vision: false },
    callTool: async () => "ok",
    getSystemPrompt: () => SYSTEM,
    getOpenAiTools: () => TOOLS,
    reasoningAdapter: {
      createState: () => ({}),
      processDelta: (delta) => ({ contentToken: delta?.content ?? "" }),
      thinks: false,
      stripReasoning: (s) => s,
    },
    state: { noTools: false, thinks: false },
  };
}

async function chat(userTexts) {
  const ctx = makeCtx();
  const messages = [];
  const answers = [];
  for (const text of userTexts) {
    messages.push({ role: "user", content: text });
    const before = messages.length;
    const answer = await runLlamaCppLoop(messages, { send() {} }, {}, undefined, () => {}, ctx);
    if (messages.length === before) messages.push({ role: "assistant", content: [{ type: "text", text: answer }] });
    answers.push(answer);
  }
  return answers;
}

function assertOnePrefix(bodies) {
  const hashes = bodies.map(requestPrefixHash);
  const changed = hashes.findIndex((h) => h !== hashes[0]);
  assert.equal(changed, -1, `request ${changed + 1} of ${hashes.length} changed the system + tools bytes:\n${
    changed < 0 ? "" : bodies[changed].messages[0].content.slice(SYSTEM.length)}`);
}

describe("prefix stability over a 3-turn chat (#616)", () => {
  test("a plain 3-turn chat sends the same system + tools bytes on every request", async (t) => {
    const bodies = mockServer(t, [reply("Hi."), reply("Noted."), reply("Bye.")]);
    const answers = await chat(["hello", "my cat is Pixel", "thanks"]);
    assert.deepEqual(answers, ["Hi.", "Noted.", "Bye."]);
    assert.equal(bodies.length, 3);
    assert.ok(bodies.every((b) => b.tools?.length === TOOLS.length), "every request carries the tools");
    assert.equal(bodies[2].messages.length, 6, "the history grows: system + 5 turns");
    assertOnePrefix(bodies);
  });

  test("an empty-completion retry keeps the system + tools bytes", { todo: "red on v1: the retry nudge is appended to the system prompt; #608 fixes it" }, async (t) => {
    const bodies = mockServer(t, [reply("Hi."), empty(), reply("Noted."), reply("Bye.")]);
    const answers = await chat(["hello", "my cat is Pixel", "thanks"]);
    assert.deepEqual(answers, ["Hi.", "Noted.", "Bye."]);
    assert.equal(bodies.length, 4, "turn 2 retried once");
    assertOnePrefix(bodies);
  });

  test("a tool-call-leak retry keeps the system + tools bytes", { todo: "red on v1: the retry nudge is appended to the system prompt; #608 fixes it" }, async (t) => {
    const bodies = mockServer(t, [reply("Hi."), leak(), reply("Pixel."), reply("Bye.")]);
    const answers = await chat(["hello", "what is my cat called?", "thanks"]);
    assert.deepEqual(answers, ["Hi.", "Pixel.", "Bye."]);
    assert.equal(bodies.length, 4, "turn 2 retried once");
    assertOnePrefix(bodies);
  });
});

describe("requestPrefixHash", () => {
  const body = { messages: [{ role: "system", content: SYSTEM }, { role: "user", content: "hi" }], tools: TOOLS };

  test("ignores the history after the system message", () => {
    const longer = { ...body, messages: [...body.messages, { role: "assistant", content: "Hi." }, { role: "user", content: "more" }] };
    assert.equal(requestPrefixHash(longer), requestPrefixHash(body));
  });

  test("teeth: one more character in the system prompt changes the hash", () => {
    const changed = { ...body, messages: [{ role: "system", content: SYSTEM + " " }, body.messages[1]] };
    assert.notEqual(requestPrefixHash(changed), requestPrefixHash(body));
  });

  test("teeth: a dropped or reordered tool changes the hash", () => {
    assert.notEqual(requestPrefixHash({ ...body, tools: TOOLS.slice(0, 1) }), requestPrefixHash(body));
    assert.notEqual(requestPrefixHash({ ...body, tools: [...TOOLS].reverse() }), requestPrefixHash(body));
  });

  test("a request with no tools block differs from one with tools", () => {
    assert.notEqual(requestPrefixHash({ messages: body.messages }), requestPrefixHash(body));
  });
});
