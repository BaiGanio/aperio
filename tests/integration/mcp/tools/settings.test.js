import "#require-box";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { trackCalls } from "../../../../mcp/call-context.js";
import { register } from "../../../../mcp/tools/settings.js";
import { TERMINAL_CALL } from "../../../../lib/helpers/terminalCall.js";
import { TOOL_PROFILES } from "../../../../lib/agent/tool-profiles.js";
import { matchTools } from "../../../../lib/agent/host-tools/tool-search.js";

describe("aperio_settings over MCP", () => {
  let client;
  const settings = { "config.AI_PROVIDER": "deepseek", "config.DEEPSEEK_API_KEY": "FAKE-SECRET-VALUE" };

  before(async () => {
    const server = new McpServer({ name: "test", version: "0.0.0" });
    trackCalls(server);
    register(server, { store: { getSettings: async () => settings } });
    client = new Client({ name: "test", version: "0.0.0" });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  });
  after(() => client.close());

  const call = async (query, meta) =>
    (await client.callTool({ name: "aperio_settings", arguments: { query }, ...(meta ? { _meta: meta } : {}) })).content[0].text;

  test("the browser gets page steps and no secret", async () => {
    const text = await call("API key");
    assert.match(text, /1\. Deepseek Api Key \(DEEPSEEK_API_KEY\)\n {3}Where: Config → Provider & Models/);
    assert.doesNotMatch(text, /FAKE-SECRET/);
  });

  test("the terminal gets terminal steps for the same question", async () => {
    const text = await call("API key", { [TERMINAL_CALL]: true });
    assert.match(text, /\.env file in the Aperio folder/);
    assert.doesNotMatch(text, /click/i);
  });

  test("tool_search finds it with the words of a user", async () => {
    const { tools } = await client.listTools();
    const describeTool = (name) => tools.find((tool) => tool.name === name)?.description ?? "";
    for (const query of ["settings", "API key", "configuration", "aperio_settings"]) {
      assert.deepEqual(matchTools(query, { names: ["aperio_settings"], groups: TOOL_PROFILES, describe: describeTool }), ["aperio_settings"], query);
    }
  });
});
