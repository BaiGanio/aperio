import "#require-box";
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const savedSqlitePath = process.env.SQLITE_PATH;
const root = realpathSync(mkdtempSync(join(tmpdir(), "aperio-approvals-")));
process.env.SQLITE_PATH = join(root, "aperio.db");

const { SqliteStore } = await import("../../../db/sqlite.js");
const { startServer } = await import("../../../mcp/index.js");
const { createInterruptService } = await import("../../../lib/security/interruptService.js");
const { decideAndMaybeExecute } = await import("../../../lib/routes/api-interrupts.js");
const { CONFIRMABLE_TOOLS } = await import("../../../lib/helpers/confirmableTools.js");
const { runWithPaths } = await import("../../../lib/routes/paths.js");

const TOKEN_NAMES = ["confirmation_token", "token", "confirm", "auth_token", "confirmationToken"];
const REFUSED = /cannot approve/i;

describe("a tool call cannot approve its own action", () => {
  let store, client, target;

  before(async () => {
    store = await SqliteStore.init();
    await store.setSetting("allowed-paths", { paths: [root] });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await startServer({ transport: serverSide, store, vectorEnabled: false });
    client = new Client({ name: "approvals-test", version: "0.0.0" });
    await client.connect(clientSide);
  });

  after(async () => {
    await client?.close();
    await store?.close?.();
    rmSync(root, { recursive: true, force: true });
    if (savedSqlitePath === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = savedSqlitePath;
  });

  beforeEach(() => {
    target = join(root, "notes.md");
    writeFileSync(target, "keep me");
  });

  const call = async (name, args) => (await client.callTool({ name, arguments: args })).content[0].text;
  const tokenIn = (text) => text.match(/^Token:\s*(\S+)$/m)?.[1];
  const approveAsUser = (id) => runWithPaths([root], [root], null, () =>
    decideAndMaybeExecute({ store, id, body: { decision: "approve" } }));

  async function proposeDelete() {
    const text = await call("delete_file", { path: target });
    const id = tokenIn(text);
    assert.ok(id, text);
    return { id, text };
  }

  for (const tokenName of TOKEN_NAMES) {
    test(`delete_file refuses ${tokenName} and the file stays`, async () => {
      const { id } = await proposeDelete();
      assert.match(await call("delete_file", { path: target, [tokenName]: id }), REFUSED);
      assert.equal(existsSync(target), true);
      assert.equal((await store.getAgentInterrupt(id)).status, "pending");
    });
  }

  test("the user can still approve the same request in Aperio", async () => {
    const { id } = await proposeDelete();
    await call("delete_file", { path: target, confirmation_token: id });
    const { status } = await approveAsUser(id);
    assert.equal(status, 200);
    assert.equal(existsSync(target), false);
    assert.equal((await store.getAgentInterrupt(id)).status, "executed");
  });

  test("the proposal tells the caller that the user approves it", async () => {
    const { text } = await proposeDelete();
    assert.doesNotMatch(text, /confirm with token/i);
    assert.match(text, /user/i);
  });

  test("an empty token still counts as a proposal", async () => {
    assert.ok(tokenIn(await call("delete_file", { path: target, confirmation_token: "" })));
  });

  test("a tainted write is proposed, and the caller cannot approve it", async () => {
    const id = tokenIn(await call("write_file", { path: target, content: "changed", __tainted: true }));
    assert.ok(id);
    assert.match(await call("write_file", { path: target, content: "changed", confirmation_token: id }), REFUSED);
    assert.equal(readFileSync(target, "utf8"), "keep me");
  });

  test("no confirmable tool runs a waiting request, and none offers a token field", async () => {
    const { tools } = await client.listTools();
    const confirmable = tools.filter(({ name }) => CONFIRMABLE_TOOLS.has(name));
    assert.ok(confirmable.length >= 7, confirmable.map(({ name }) => name).join(", "));
    const service = createInterruptService({ store });
    for (const { name, inputSchema } of confirmable) {
      const offered = TOKEN_NAMES.filter((tokenName) => tokenName in inputSchema.properties);
      assert.deepEqual(offered, [], name);
      const id = `wr_${name.replace(/_/g, "")}`;
      await service.create({ id, sessionId: "s", toolName: name, canonicalArguments: { path: target }, allowedDecisions: ["approve"], expiresAt: new Date(Date.now() + 60_000).toISOString() });
      await client.callTool({ name, arguments: { path: target, old_string: "keep", new_string: "lose", content: "x", confirmation_token: id } });
      assert.equal((await store.getAgentInterrupt(id)).status, "pending", name);
    }
    assert.equal(readFileSync(target, "utf8"), "keep me");
  });
});
