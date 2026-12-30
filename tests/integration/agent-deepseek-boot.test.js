import "#require-box";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "aperio-deepseek-boot-"));
const saved = {};
for (const [key, value] of Object.entries({
  AI_PROVIDER: "deepseek",
  DEEPSEEK_MODEL: undefined,
  DEEPSEEK_API_KEY: "test-key",
  DB_BACKEND: "sqlite",
  SQLITE_PATH: path.join(scratch, "aperio.db"),
})) {
  saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
const { createAgent } = await import("../../lib/agent.js");
const { CONFIG } = await import("../../lib/config.js");
const { ConfigError } = await import("../../lib/config-resolver.js");

const stubMcpTransport = (t) => {
  t.mock.method(StdioClientTransport.prototype, "start", async () => {});
  t.mock.method(StdioClientTransport.prototype, "close", async () => {});
  t.mock.method(Client.prototype, "connect", async () => {});
  t.mock.method(Client.prototype, "listTools", async () => ({ tools: [] }));
  t.mock.method(Client.prototype, "callTool", async () => ({ content: [{ type: "text", text: "No memories found." }] }));
};

let root;
before(() => {
  root = path.join(scratch, "root");
  fs.mkdirSync(path.join(root, "skills"), { recursive: true });
});

after(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(scratch, { recursive: true, force: true });
});

describe("boot with AI_PROVIDER=deepseek and no DEEPSEEK_MODEL", () => {
  test("the agent boots on the registry default model", async (t) => {
    stubMcpTransport(t);
    const agent = await createAgent({ root, version: "1.0.0" });
    assert.equal(agent.provider.model, CONFIG.find((e) => e.key === "DEEPSEEK_MODEL").default);
  });

  test("with no registry default either, boot fails with a named ConfigError", async (t) => {
    stubMcpTransport(t);
    const entry = CONFIG.find((e) => e.key === "DEEPSEEK_MODEL");
    const original = entry.default;
    entry.default = "";
    try {
      await assert.rejects(createAgent({ root, version: "1.0.0" }), (err) => err instanceof ConfigError && /DEEPSEEK_MODEL/.test(err.message));
    } finally {
      entry.default = original;
    }
  });
});
