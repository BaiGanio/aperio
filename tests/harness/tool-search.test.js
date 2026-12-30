import "#require-box";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createAgent } from "../../lib/agent.js";
import { makeSinkEmitter } from "../../lib/emitters/sinkEmitter.js";
import { runWithPaths } from "../../lib/routes/paths.js";
import { createHarnessHostTools } from "./host-tools.js";
import { stubMcpTransport } from "./run-scenario.js";

function withEnv(t, vars) {
  const saved = Object.fromEntries(Object.keys(vars).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

async function setupMock(t, { toolAllowlist = null } = {}) {
  stubMcpTransport(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aperio-harness-toolsearch-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scratchDir = path.join(root, "scratch");
  fs.mkdirSync(scratchDir, { recursive: true });
  const script = [];
  const prepared = [];
  script.prepared = prepared;
  const agent = await createAgent({
    root,
    version: "1.0.0-harness",
    spec: { id: "tool-search-test-agent", toolAllowlist },
    providerConfig: { name: "mock", script },
    hostTools: createHarnessHostTools({ scratchDir }),
  });

  async function runTurn(messages, userText, steps) {
    messages.push({ role: "user", content: userText });
    script.length = 0;
    script.push(...steps);
    script.prepared = prepared;
    const sink = makeSinkEmitter();
    await runWithPaths([root], [root], scratchDir, () =>
      agent.runAgentLoop(messages, sink.emitter, {}, () => null, () => {}));
    return sink.events;
  }

  return { agent, runTurn, scratchDir, prepared };
}

const started = events => events.filter(e => e.type === "tool_start").map(e => e.name);
const refusals = events => events.filter(e => e.type === "tool_failure" && e.kind === "unofferedTool").length;
const toolResultText = (messages, toolUseId) => String(messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
  .find(b => b.type === "tool_result" && b.tool_use_id === toolUseId)?.content ?? "");

describe("tool_search — the model loads a tool it was not given", () => {
  test("a refused tool works after tool_search loads it, and stays loaded on the next turn", async (t) => {
    const { runTurn, scratchDir } = await setupMock(t);
    const messages = [];
    const first = await runTurn(messages, "Fetch the data for me.", [
      { tool: "hidden_tool", args: {} },
      { tool: "tool_search", args: { query: "hidden_tool" } },
      { tool: "hidden_tool", args: {} },
      { text: "Done." },
    ]);
    assert.deepEqual(started(first), ["tool_search", "hidden_tool"]);
    assert.equal(refusals(first), 1);
    assert.match(toolResultText(messages, "mock_tool_2"), /Loaded 1 tool\(s\)[\s\S]*- hidden_tool:/);
    assert.ok(fs.existsSync(path.join(scratchDir, "hidden.txt")));

    const second = await runTurn(messages, "thanks", [
      { tool: "hidden_tool", args: { again: true } },
      { text: "Again." },
    ]);
    assert.deepEqual(started(second), ["hidden_tool"]);
    assert.equal(refusals(second), 0);
  });

  test("the system prompt lists deferred tools by name, but not the always-on ones", async (t) => {
    const { agent } = await setupMock(t);
    const prompt = agent.getSystemPrompt("hi", "en", "", []);
    assert.match(prompt, /MORE TOOLS:[\s\S]*- other \(other tools\): hidden_tool/);
    assert.doesNotMatch(prompt, /- other[^\n]*fetch_data/);
  });

  test("the agent allowlist still wins: tool_search cannot find or load a tool outside it", async (t) => {
    const { agent, runTurn } = await setupMock(t, { toolAllowlist: ["recall", "tool_search", "fetch_data"] });
    const messages = [];
    const events = await runTurn(messages, "Fetch the data for me.", [
      { tool: "tool_search", args: { query: "hidden_tool" } },
      { tool: "hidden_tool", args: {} },
      { text: "Tried." },
    ]);
    assert.deepEqual(started(events), ["tool_search"]);
    assert.match(toolResultText(messages, "mock_tool_1"), /No tool matches "hidden_tool"/);
    assert.equal(refusals(events), 1);
    assert.doesNotMatch(agent.getSystemPrompt("hi", "en", "", []), /hidden_tool/);
  });

  test("the tool list keeps one order: the same on every turn, and a load only adds at the end", async (t) => {
    const { runTurn, prepared } = await setupMock(t);
    const messages = [];
    await runTurn(messages, "what are your thoughts on the design of docs/index.html?", [{ text: "ok" }]);
    await runTurn(messages, "search the web and query the database and check github", [{ text: "ok" }]);
    const names = p => p.tools.map(tool => tool.name);
    assert.deepEqual(names(prepared[1]), names(prepared[0]), "the words of a message never change the tool list");
    await runTurn(messages, "load it", [
      { tool: "tool_search", args: { query: "hidden_tool" } },
      { text: "ok" },
    ]);
    const before = names(prepared[2]);
    const after = names(prepared[3]);
    assert.deepEqual(after.slice(0, before.length), before, "every tool keeps its place");
    assert.deepEqual(after.slice(before.length), ["hidden_tool"], "the loaded tool goes at the end");
  });

});

describe("tool_search — provider rules", () => {
  function stubWithTools(t) {
    t.mock.method(StdioClientTransport.prototype, "start", async () => {});
    t.mock.method(StdioClientTransport.prototype, "close", async () => {});
    t.mock.method(Client.prototype, "connect", async () => {});
    t.mock.method(Client.prototype, "listTools", async () => ({
      tools: ["self_recall", "run_shell", "db_query", "read_file"].map(name => ({ name, description: `${name} tool`, inputSchema: z.object({}) })),
    }));
    t.mock.method(Client.prototype, "callTool", async () => ({ content: [{ type: "text", text: "ok" }] }));
    t.mock.method(Client.prototype, "request", async () => ({}));
  }

  test("a cloud provider never sees self-memory tools, and run_shell is hidden while shell is off", async (t) => {
    withEnv(t, { AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "test-key", APERIO_ENABLE_SHELL: undefined });
    stubWithTools(t);
    const agent = await createAgent({ root: "/fake/project", version: "1.0.0" });
    const prompt = agent.getSystemPrompt("hi", "en", "", []);
    assert.match(prompt, /db_query/);
    assert.doesNotMatch(prompt, /self_recall/);
    assert.doesNotMatch(prompt, /run_shell/);
  });

  test("a local provider sees self-memory tools as always-on, not deferred", async (t) => {
    withEnv(t, { AI_PROVIDER: "llamacpp", LLAMACPP_MODEL: "tool-search-test-model" });
    stubWithTools(t);
    const agent = await createAgent({ root: "/fake/project", version: "1.0.0" });
    const prompt = agent.getSystemPrompt("hi", "en", "", []);
    assert.match(prompt, /- database \(SQL over saved connections\): db_query/);
    assert.doesNotMatch(prompt, /MORE TOOLS:[\s\S]*self_recall/);
    const names = agent.getAnthropicTools("hi", []).map(tool => tool.name);
    assert.ok(names.includes("self_recall"));
    assert.ok(names.includes("tool_search"));
  });
});
