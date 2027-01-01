import "#require-box";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const savedSqlitePath = process.env.SQLITE_PATH;
const root = realpathSync(mkdtempSync(join(tmpdir(), "aperio-propose-")));
process.env.SQLITE_PATH = join(root, "aperio.db");

const { CONFIG } = await import("../../../../lib/config.js");
const { SqliteStore } = await import("../../../../db/sqlite.js");
const { startServer } = await import("../../../../mcp/index.js");
const { decideAndMaybeExecute } = await import("../../../../lib/routes/api-interrupts.js");
const { confirmTokenIn } = await import("../../../../lib/security/confirmToken.js");
const { TERMINAL_CALL } = await import("../../../../lib/helpers/terminalCall.js");

describe("T-B2 propose_setting", () => {
  let store, client, savedEnv, savedSettings;

  before(async () => {
    store = await SqliteStore.init();
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await startServer({ transport: serverSide, store, vectorEnabled: false });
    client = new Client({ name: "propose-test", version: "0.0.0" });
    await client.connect(clientSide);
  });
  after(async () => {
    await client?.close();
    await store?.close?.();
    rmSync(root, { recursive: true, force: true });
    if (savedSqlitePath === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = savedSqlitePath;
  });
  beforeEach(async () => {
    savedEnv = { ...process.env };
    for (const { key } of CONFIG) if (key !== "SQLITE_PATH") delete process.env[key];
    for (const row of await store.listAgentInterrupts({ limit: 200 })) await store.updateAgentInterruptStatus(row.id, "expired");
    savedSettings = await store.getSettings();
  });
  afterEach(() => { process.env = savedEnv; });

  const call = async (args, meta) =>
    (await client.callTool({ name: "propose_setting", arguments: args, ...(meta ? { _meta: meta } : {}) })).content[0].text;
  const pending = () => store.listAgentInterrupts({ limit: 200 });
  const unchanged = async () => assert.deepEqual(await store.getSettings(), savedSettings);

  test("nothing is saved before the click, and the request waits", async () => {
    const text = await call({ setting: "AI_PROVIDER", value: "DeepSeek" });
    const row = await store.getAgentInterrupt(confirmTokenIn(text));
    assert.equal(row.status, "pending");
    assert.deepEqual(row.canonical_arguments, { setting: "AI_PROVIDER", label: "Ai Provider", old: null, value: "deepseek" });
    assert.deepEqual(row.allowed_decisions, ["approve", "reject"]);
    await unchanged();
  });

  test("the same call twice gives one request, and a new value replaces the old one", async () => {
    const first = confirmTokenIn(await call({ setting: "voice", value: "on" }));
    assert.equal(confirmTokenIn(await call({ setting: "voice", value: "true" })), first);
    assert.equal((await pending()).length, 1);
    await call({ setting: "text-size", value: "1.2" });
    const newer = confirmTokenIn(await call({ setting: "text-size", value: "130%" }));
    const rows = await pending();
    assert.equal(rows.length, 2);
    assert.equal(rows.find(({ id }) => id === newer).canonical_arguments.value, "1.3");
  });

  test("the model cannot approve its own request", async () => {
    const id = confirmTokenIn(await call({ setting: "voice", value: "on" }));
    for (const field of ["confirmation_token", "confirmationToken", "token", "confirm", "auth_token"]) {
      assert.match(await call({ setting: "voice", value: "on", [field]: id }), /cannot approve/);
    }
    assert.equal((await store.getAgentInterrupt(id)).status, "pending");
    await unchanged();
  });

  test("a setting that is not on the list is refused with its place", async () => {
    for (const [setting, value, expected] of [
      ["APERIO_SANDBOX", "off", /safety setting.*Config → Features → Sandbox/],
      ["APERIO_ENABLE_SHELL", "on", /safety setting/],
      ["DEEPSEEK_API_KEY", "abc", /never changes a key/],
      ["allowed-folders", "/", /Config → Allowed folders/],
      ["PORT", "1", /Only the \.env file/],
      ["NOT_A_SETTING", "1", /no setting with this name/],
    ]) assert.match(await call({ setting, value }), expected, setting);
    assert.deepEqual(await pending(), []);
    await unchanged();
  });

  test("every key outside the list is refused", async () => {
    const { CHAT_KEYS } = await import("../../../../lib/settings-guide/chat-changes.js");
    for (const { key } of CONFIG) if (!CHAT_KEYS.includes(key)) assert.match(await call({ setting: key, value: "on" }), /^❌/, key);
    assert.deepEqual(await pending(), []);
  });

  test("a wrong value is refused, and a key in the value is not repeated", async () => {
    for (const [setting, value] of [
      ["AI_PROVIDER", "openai"], ["LLAMACPP_THINKING", "maybe"], ["text-size", "9"], ["text-size", "big"], ["voice", "loud"],
      ["language", "xx"], ["language", "constructor"], ["DEFAULT_LOCALE", "klingon"], ["DEEPSEEK_MODEL", "a\nb"],
    ]) assert.match(await call({ setting, value }), /^❌/, `${setting}=${value}`);
    const secret = "sk-ant-abcdefghijklmnopqrstuvwxyz123456";
    const text = await call({ setting: "DEEPSEEK_MODEL", value: secret });
    assert.match(text, /looks like a key/);
    assert.doesNotMatch(text, /abcdefghij/);
    assert.deepEqual(await pending(), []);
  });

  test("a value that is already there makes no request", async () => {
    assert.match(await call({ setting: "voice", value: "off" }), /already off/);
    assert.match(await call({ setting: "APERIO_AUTO_RECALL", value: "true" }), /already on/);
    assert.deepEqual(await pending(), []);
  });

  test("a locked setting is refused, and one that is only saved in Config is not", async () => {
    process.env.APERIO_CONFIG_PRECEDENCE = "env";
    process.env.AI_PROVIDER = "llamacpp";
    assert.match(await call({ setting: "AI_PROVIDER", value: "deepseek" }), /locked by the environment/);
    process.env.GEMINI_MODEL = "saved-model";
    await store.setSetting("config.GEMINI_MODEL", "saved-model");
    assert.match(await call({ setting: "GEMINI_MODEL", value: "other-model" }), /Setting change proposed/);
    await store.deleteSetting("config.GEMINI_MODEL");
  });

  test("model means the model of the provider in use", async () => {
    process.env.AI_PROVIDER = "deepseek";
    const id = confirmTokenIn(await call({ setting: "model", value: "deepseek-v4-pro" }));
    assert.equal((await store.getAgentInterrupt(id)).canonical_arguments.setting, "DEEPSEEK_MODEL");
    process.env.AI_PROVIDER = "claude-code";
    assert.match(await call({ setting: "model", value: "opus" }), /no model setting/);
  });

  test("the terminal cannot change browser settings, but it can change the language", async () => {
    const terminal = { [TERMINAL_CALL]: true };
    assert.match(await call({ setting: "text-size", value: "1.2" }, terminal), /only in the browser/);
    assert.match(await call({ setting: "language", value: "de" }, terminal), /Setting change proposed/);
  });

  test("No closes the request, and Yes cannot save yet", async () => {
    const decide = (id, decision) => decideAndMaybeExecute({ store, id, body: { decision } });
    const refused = confirmTokenIn(await call({ setting: "voice", value: "on" }));
    await decide(refused, "reject");
    assert.equal((await store.getAgentInterrupt(refused)).status, "rejected");
    const approved = confirmTokenIn(await call({ setting: "voice", value: "on" }));
    const { body } = await decide(approved, "approve");
    assert.match(body.result, /Nothing changed/);
    assert.equal((await store.getAgentInterrupt(approved)).status, "failed");
    await unchanged();
  });
});
