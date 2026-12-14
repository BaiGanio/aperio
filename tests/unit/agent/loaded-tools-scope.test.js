import { test, describe } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createAgent } from "../../../lib/agent.js";

const FAKE_ROOT = "/fake/project";

function stubMcpTransport(t) {
  t.mock.method(StdioClientTransport.prototype, "start", async () => {});
  t.mock.method(StdioClientTransport.prototype, "close", async () => {});
  t.mock.method(Client.prototype, "connect", async () => {});
  t.mock.method(Client.prototype, "listTools", async () => ({
    tools: [
      { name: "doc_search", description: "search documents", inputSchema: z.object({ query: z.string() }) },
      { name: "db_query", description: "query the database", inputSchema: z.object({ sql: z.string() }) },
    ],
  }));
  t.mock.method(Client.prototype, "callTool", async () => ({
    content: [{ type: "text", text: "ok" }],
  }));
  t.mock.method(Client.prototype, "request", async () => ({}));
}

describe("loaded tools are kept per conversation on one shared agent", () => {
  async function makeAgent(t) {
    stubMcpTransport(t);
    process.env.AI_PROVIDER = "llamacpp";
    process.env.LLAMACPP_MODEL = "loaded-tools-scope-test-model";
    return createAgent({ root: FAKE_ROOT, version: "1.0.0" });
  }

  function turn(agent, messages, text) {
    messages.push({ role: "user", content: text });
    const names = agent.getAnthropicTools(text, messages).map(tool => tool.name);
    messages.push({ role: "assistant", content: "ok" });
    return names;
  }

  test("two conversations at the same turn number and text keep their own loaded tools", async (t) => {
    const agent = await makeAgent(t);
    const a = [];
    const b = [];
    turn(agent, a, "search my documents for the invoice");
    turn(agent, b, "now query the database schema");
    turn(agent, a, "ok continue");
    turn(agent, b, "ok continue");
    const toolsA = turn(agent, a, "yes, do it");
    const toolsB = turn(agent, b, "yes, do it");

    assert.ok(toolsA.includes("doc_search"));
    assert.ok(!toolsA.includes("db_query"));
    assert.ok(toolsB.includes("db_query"));
    assert.ok(!toolsB.includes("doc_search"));
  });

  test("a tool picked by keywords stays offered long after the old 8-turn pin would have dropped it", async (t) => {
    const agent = await makeAgent(t);
    const a = [];
    turn(agent, a, "search my documents for the invoice");
    let names = [];
    for (let i = 0; i < 12; i++) names = turn(agent, a, `thanks ${i}`);
    assert.ok(names.includes("doc_search"));
  });
});
