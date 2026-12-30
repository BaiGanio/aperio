import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { createAgent } from "../../lib/agent.js";
import { makeSinkEmitter } from "../../lib/emitters/sinkEmitter.js";
import { stubMcpTransport } from "./run-scenario.js";

test("Stop ends a tool that already runs (F-R4-A17-2)", { timeout: 10_000 }, async (t) => {
  stubMcpTransport(t);
  const root = mkdtempSync(join(tmpdir(), "aperio-stop-tool-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const controller = new AbortController();
  const calls = [];
  t.mock.method(Client.prototype, "listTools", async () => ({
    tools: [{ name: "fetch_url", description: "Fetch a page", inputSchema: { type: "object", properties: { url: { type: "string" } } } }],
  }));
  t.mock.method(Client.prototype, "callTool", async ({ name }, _schema, options) => {
    if (name !== "fetch_url") return { content: [{ type: "text", text: "" }] };
    calls.push(options);
    return new Promise((_, reject) => {
      options.signal.addEventListener("abort", () => reject(options.signal.reason));
      setImmediate(() => controller.abort());
    });
  });
  const agent = await createAgent({
    root,
    version: "1.0.0-harness",
    providerConfig: { name: "mock", script: [{ tool: "fetch_url", args: { url: "https://example.com" } }, { text: "ANSWER AFTER STOP" }] },
  });
  const sink = makeSinkEmitter();
  const messages = [{ role: "user", content: "Fetch https://example.com" }];
  agent.loadTools(messages, ["fetch_url"]);
  const answer = await agent.runAgentLoop(messages, sink.emitter, {}, () => controller, () => {});
  assert.equal(calls.length, 1);
  assert.equal(answer, "");
  assert.match(messages.at(-1).content[0].content, /Stopped \(fetch_url\)/);
});
