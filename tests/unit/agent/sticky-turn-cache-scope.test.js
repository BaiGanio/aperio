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

// The skill-block pin (#250, 2026-08-13) stores each conversation's resolved
// block and feeds it back on the next turn so llama.cpp sees a byte-identical
// system prompt. It is per-conversation state on the SAME shared agent, so it
// needs the same scoping guarantee as the turn cache above — and this is the
// only test that exercises the store/feed-back wiring end to end (the unit
// suite in turn-planner.test.js passes `pinnedSkillNames` in by hand).
describe("the skill-block pin is per-conversation and holds the block byte-stable", () => {
  function skillRoot() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aperio-skill-pin-"));
    for (const [name, body] of [["widget-helper", "WIDGET BODY"], ["planner-helper", "PLANNER BODY"]]) {
      fs.mkdirSync(path.join(root, "skills", name), { recursive: true });
      fs.writeFileSync(
        path.join(root, "skills", name, "SKILL.md"),
        ["---", `name: ${name}`, `description: ${name} skill`, "metadata:", "  load: on-demand", "---", "", body].join("\n"),
        "utf8",
      );
    }
    return root;
  }

  test("a live flow re-sends the same block, and another conversation is unaffected", async (t) => {
    stubMcpTransport(t);
    process.env.AI_PROVIDER = "llamacpp";
    process.env.LLAMACPP_MODEL = "skill-pin-scope-test-model";
    const root = skillRoot();
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const agent = await createAgent({ root, version: "1.0.0" });

    // Conversation A, mutated in place exactly like wsHandler's own array.
    const openText = "please use the widget helper on this";
    const convoA = [{ role: "user", content: openText }];
    const turn0 = agent.getSystemPrompt(openText, "en", "", convoA);
    assert.match(turn0, /WIDGET BODY/, "the opening turn resolves its own skill normally");

    // The flow calls a tool (arming the pin window), then a follow-up turn
    // whose text matches a DIFFERENT skill — the round-6 turn 1→2 shape.
    const pivotText = "now use the planner helper for the breakdown";
    convoA.push(
      { role: "assistant", content: [{ type: "tool_use", name: "doc_search", input: {}, id: "a1" }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "a1", content: "ok" }] },
      { role: "assistant", content: "Found some documents." },
      { role: "user", content: pivotText },
    );
    const turn1 = agent.getSystemPrompt(pivotText, "en", "", convoA);
    // The whole system prompt, not just the block: a byte-identical system
    // prompt across the boundary IS the property llama.cpp's KV cache reads
    // (the run's `sysHash` holding constant).
    assert.equal(turn1, turn0, "the system prompt must be byte-identical across the turn boundary");

    // Conversation B: same current text, its own array, no flow behind it.
    const convoB = [{ role: "user", content: pivotText }];
    const blockB = agent.getSystemPrompt(pivotText, "en", "", convoB);
    assert.match(blockB, /PLANNER BODY/, "an unrelated conversation resolves its own match");
    assert.doesNotMatch(blockB, /WIDGET BODY/, "and never inherits another conversation's pinned block");
  });
});
