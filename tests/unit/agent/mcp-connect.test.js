import "#require-box";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { setImmediate as nextTick } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createToolCatalog } from "../../../lib/agent/mcp-connect.js";

function startCatalog(t, connect) {
  const stderr = new PassThrough();
  t.mock.getter(StdioClientTransport.prototype, "stderr", () => stderr);
  t.mock.method(Client.prototype, "connect", () => connect(stderr));
  t.mock.method(Client.prototype, "listTools", async () => ({ tools: [] }));
  const catalog = createToolCatalog({
    root: "/fake/project", clientName: "test", version: "1.0.0", provider: { name: "llamacpp" }, hostTools: [],
  });
  return { stderr, catalog };
}

describe("MCP log text (F-R4-A05-5)", () => {
  test("after the start, log text is read but not kept", async (t) => {
    const { stderr, catalog } = startCatalog(t, async (log) => { log.write("starting\n"); });
    await catalog;
    assert.equal(stderr.listenerCount("data"), 0);
    for (let i = 0; i < 20; i++) stderr.write("x".repeat(64 * 1024));
    await nextTick();
    assert.equal(stderr.readableLength + stderr.writableLength, 0, "a full pipe would block the MCP process");
  });

  test("a failed start shows the newest log text, with a size limit", async (t) => {
    const { catalog } = startCatalog(t, async (log) => {
      log.write("OLDEST LINE\n");
      for (let i = 0; i < 20; i++) log.write("x".repeat(64 * 1024) + "\n");
      log.end("cannot open the database\n");
      throw new Error("Connection closed");
    });
    await assert.rejects(catalog, (err) => {
      assert.match(err.message, /^Connection closed/);
      assert.match(err.message, /cannot open the database$/);
      assert.doesNotMatch(err.message, /OLDEST LINE/);
      assert.ok(err.message.length < 20_000, `message has ${err.message.length} characters`);
      return true;
    });
  });
});
