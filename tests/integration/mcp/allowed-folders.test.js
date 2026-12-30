import "#require-box";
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

describe("the shell switch saved in Settings works without a restart (#647)", () => {
  let store, client, scratch;
  const saved = { shell: process.env.APERIO_ENABLE_SHELL, sandbox: process.env.APERIO_SANDBOX, prec: process.env.APERIO_CONFIG_PRECEDENCE };

  before(async () => {
    scratch = realpathSync(mkdtempSync(join(tmpdir(), "aperio-shell-switch-")));
    process.env.APERIO_ENABLE_SHELL = "on";
    process.env.APERIO_SANDBOX = "off";
    delete process.env.APERIO_CONFIG_PRECEDENCE;
    store = makeStore();
    store.settings.set("allowed-paths", { paths: [scratch] });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await startServer({ transport: serverSide, store, vectorEnabled: false });
    client = new Client({ name: "shell-switch-test", version: "0.0.0" });
    await client.connect(clientSide);
  });

  after(async () => {
    await client?.close();
    rmSync(scratch, { recursive: true, force: true });
    for (const [key, value] of [["APERIO_ENABLE_SHELL", saved.shell], ["APERIO_SANDBOX", saved.sandbox], ["APERIO_CONFIG_PRECEDENCE", saved.prec]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const ls = async () => (await client.callTool({ name: "run_shell", arguments: { command: "ls", cwd: scratch } })).content[0].text;

  test("on from the environment runs", async () => {
    assert.doesNotMatch(await ls(), /run_shell is disabled/);
  });

  test("off saved in Settings after the start refuses on the next call", async () => {
    store.settings.set("config.APERIO_ENABLE_SHELL", "off");
    assert.match(await ls(), /run_shell is disabled/);
  });

  test("on saved in Settings runs again on the next call", async () => {
    store.settings.set("config.APERIO_ENABLE_SHELL", "on");
    assert.doesNotMatch(await ls(), /run_shell is disabled/);
  });

  test("a failed Settings read counts as off", async () => {
    store.failReads = true;
    const result = await client.callTool({ name: "run_shell", arguments: { command: "ls", cwd: scratch } });
    store.failReads = false;
    assert.ok(result.isError || /run_shell is disabled/.test(result.content[0].text), result.content[0].text);
    store.settings.set("config.APERIO_ENABLE_SHELL", "on");
  });

  test("APERIO_CONFIG_PRECEDENCE=env: the environment value wins over Settings", async () => {
    process.env.APERIO_CONFIG_PRECEDENCE = "env";
    store.settings.set("config.APERIO_ENABLE_SHELL", "off");
    try {
      assert.doesNotMatch(await ls(), /run_shell is disabled/);
    } finally {
      delete process.env.APERIO_CONFIG_PRECEDENCE;
    }
  });

  test("removing the Settings value falls back to the environment", async () => {
    store.settings.delete("config.APERIO_ENABLE_SHELL");
    assert.doesNotMatch(await ls(), /run_shell is disabled/);
    assert.equal(process.env.APERIO_ENABLE_SHELL, "on");
  });
});
