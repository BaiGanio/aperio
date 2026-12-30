import "#require-box";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CLOUD_CALL } from "../../../lib/helpers/cloudCall.js";

const KEYS = ["SQLITE_PATH", "APERIO_PROVIDER_LOCAL", "APERIO_CLOUD_SENSITIVE_MODE"];
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
const root = realpathSync(mkdtempSync(join(tmpdir(), "aperio-cloud-calls-")));
process.env.SQLITE_PATH = join(root, "aperio.db");
process.env.APERIO_PROVIDER_LOCAL = "1";
delete process.env.APERIO_CLOUD_SENSITIVE_MODE;

const { SqliteStore } = await import("../../../db/sqlite.js");
const { startServer } = await import("../../../mcp/index.js");

describe("a tools process that was started for a local model", () => {
  let store, client;

  before(async () => {
    store = await SqliteStore.init();
    const add = store.db.prepare("INSERT INTO memories (id, type, title, content, tier, importance) VALUES (?, 'fact', ?, ?, ?, 5)");
    for (const [title, content, tier] of [["Open fact", "OPEN-TEXT", 1], ["Sensitive fact", "SENSITIVE-TEXT", 2], ["Private fact", "PRIVATE-TEXT", 3]]) add.run(randomUUID(), title, content, tier);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await startServer({ transport: serverSide, store, vectorEnabled: false });
    client = new Client({ name: "cloud-calls-test", version: "0.0.0" });
    await client.connect(clientSide);
  });

  after(async () => {
    await client?.close();
    await store?.close?.();
    rmSync(root, { recursive: true, force: true });
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  const call = async (name, args, cloud) =>
    (await client.callTool({ name, arguments: args, ...(cloud ? { _meta: { [CLOUD_CALL]: true } } : {}) })).content[0].text;
  const recall = (cloud) => call("recall", { limit: 50 }, cloud);

  test("gives a local model every memory", async () => {
    const text = await recall(false);
    for (const word of ["OPEN-TEXT", "SENSITIVE-TEXT", "PRIVATE-TEXT"]) assert.match(text, new RegExp(word));
  });

  test("keeps sensitive and private memories from a cloud model", async () => {
    const text = await recall(true);
    assert.match(text, /OPEN-TEXT/);
    assert.doesNotMatch(text, /SENSITIVE-TEXT|PRIVATE-TEXT/);
  });

  test("keeps the memory table and the agent's own notes from a cloud model", async () => {
    const sql = { connection: "aperio", sql: "SELECT content FROM memories" };
    assert.match(await call("db_query", sql, false), /PRIVATE-TEXT/);
    assert.doesNotMatch(await call("db_query", sql, true), /PRIVATE-TEXT/);
    assert.doesNotMatch(await call("self_recall", { limit: 5 }, false), /🔒/);
    assert.match(await call("self_recall", { limit: 5 }, true), /🔒/);
  });

  test("a cloud call does not change a local call that runs at the same time", async () => {
    const texts = await Promise.all([recall(false), recall(true), recall(false), recall(true)]);
    assert.deepEqual(texts.map((text) => text.includes("PRIVATE-TEXT")), [true, false, true, false]);
  });
});
