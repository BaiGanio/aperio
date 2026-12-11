import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { startServer } from "../../../mcp/index.js";

function makeStore() {
  const settings = new Map();
  return {
    settings,
    failReads: false,
    counts: async () => ({ total: 0, embedded: 0 }),
    table: async () => ({ add: async () => {}, countRows: async () => 0 }),
    search: async () => [],
    async getSetting(key) {
      if (this.failReads) throw new Error("db down");
      return settings.get(key) ?? null;
    },
    async setSetting(key, value) { settings.set(key, value); },
  };
}

describe("MCP file tools use the allowed folders saved in Settings", () => {
  let folder, store, client;

  before(async () => {
    folder = realpathSync(mkdtempSync(join(tmpdir(), "aperio-allowed-")));
    writeFileSync(join(folder, "notes.md"), "hello from the folder");
    store = makeStore();
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await startServer({ transport: serverSide, store, vectorEnabled: false });
    client = new Client({ name: "allowed-folders-test", version: "0.0.0" });
    await client.connect(clientSide);
  });

  after(async () => {
    await client?.close();
    rmSync(folder, { recursive: true, force: true });
  });

  async function scan() {
    const result = await client.callTool({ name: "scan_project", arguments: { path: folder } });
    return { isError: !!result.isError, text: result.content[0].text };
  }

  test("a folder that is not saved is refused, and the check saves nothing", async () => {
    assert.match((await scan()).text, /Read not allowed/);
    assert.equal(store.settings.has("allowed-paths"), false);
  });

  test("a folder added after the start works on the next call", async () => {
    store.settings.set("allowed-paths", { paths: [folder] });
    assert.match((await scan()).text, /notes\.md/);
    const read = await client.callTool({ name: "read_file", arguments: { path: join(folder, "notes.md") } });
    assert.match(read.content[0].text, /hello from the folder/);
  });

  test("a failed read of the saved list is an error, not access", async () => {
    store.failReads = true;
    const result = await scan();
    store.failReads = false;
    assert.equal(result.isError, true);
    assert.doesNotMatch(result.text, /notes\.md/);
  });

  test("a removed folder is refused on the next call", async () => {
    store.settings.set("allowed-paths", { paths: [] });
    assert.match((await scan()).text, /Read not allowed/);
  });
});
