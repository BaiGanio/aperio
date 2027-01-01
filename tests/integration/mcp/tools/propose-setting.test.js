import "#require-box";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
const { changeIn, confirmTokenIn } = await import("../../../../lib/security/confirmToken.js");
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
    process.env.DEEPSEEK_API_KEY = "fake";
    const text = await call({ setting: "AI_PROVIDER", value: "DeepSeek" });
    const row = await store.getAgentInterrupt(confirmTokenIn(text));
    assert.equal(row.status, "pending");
    assert.deepEqual(row.canonical_arguments, {
      setting: "AI_PROVIDER", label: "Ai Provider", old: null, value: "deepseek", from: null, to: "deepseek", needsRestart: false, cloud: "deepseek", outside: null,
    });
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

  test("a locked setting is refused", async () => {
    process.env.APERIO_CONFIG_PRECEDENCE = "env";
    process.env.AI_PROVIDER = "llamacpp";
    assert.match(await call({ setting: "AI_PROVIDER", value: "deepseek" }), /locked by the environment/);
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

  const decide = async (id, decision = "approve") => (await decideAndMaybeExecute({ store, id, body: { decision } })).body;
  const propose = async (setting, value) => {
    const text = await call({ setting, value });
    const id = confirmTokenIn(text);
    assert.ok(id, text);
    return id;
  };
  const statusOf = async (id) => (await store.getAgentInterrupt(id)).status;

  test("T-B3 the card gets exactly the saved request, and its note is true", async () => {
    process.env.DEEPSEEK_API_KEY = "fake";
    for (const [setting, value, expected] of [
      ["text-size", "120%", { from: "100%", to: "120%", needsRestart: false, cloud: null }],
      ["APERIO_DOCGRAPH", "on", { from: "off", to: "on", needsRestart: true, cloud: null }],
      ["AI_PROVIDER", "deepseek", { from: null, to: "deepseek", needsRestart: false, cloud: "deepseek" }],
    ]) {
      const text = await call({ setting, value });
      const change = changeIn(text);
      const row = await store.getAgentInterrupt(confirmTokenIn(text));
      assert.deepEqual(change, row.canonical_arguments);
      for (const [name, wanted] of Object.entries(expected)) assert.equal(change[name], wanted, `${setting}.${name}`);
    }
  });

  test("a change after outside text keeps its warning in the saved request", async () => {
    const text = await call({ setting: "language", value: "de", __outside: "notes.md" });
    assert.match(text, /Check this: Aperio read notes\.md just before/);
    assert.equal((await store.getAgentInterrupt(confirmTokenIn(text))).canonical_arguments.outside, "notes.md");
    const asked = confirmTokenIn(await call({ setting: "language", value: "de" }));
    assert.equal((await pending()).length, 1);
    assert.equal((await store.getAgentInterrupt(asked)).canonical_arguments.outside, null);
  });

  test("No closes the request and saves nothing", async () => {
    const id = await propose("voice", "on");
    await decide(id, "reject");
    assert.equal(await statusOf(id), "rejected");
    await unchanged();
  });

  describe("T-B4 saving", () => {
    afterEach(async () => {
      for (const key of Object.keys(await store.getSettings())) if (/^(config\.|aperio-)/.test(key)) await store.deleteSetting(key);
    });

    test("Yes saves the value that the card showed", async () => {
      const id = await propose("text-size", "120%");
      const { result, applied } = await decide(id);
      assert.match(result, /Text size is now 120%/);
      assert.deepEqual(applied, { setting: "text-size", value: "1.2", screen: { key: "aperio-font-scale", value: "1.2" } });
      assert.equal(await store.getSetting("aperio-font-scale"), "1.2");
      assert.equal(await statusOf(id), "executed");
      await decide(await propose("voice", "on"));
      assert.equal(await store.getSetting("aperio-tts"), "true");
    });

    test("show thinking is its own switch, not the thinking of the model", async () => {
      await store.setSetting("aperio-reasoning", "false");
      const { applied } = await decide(await propose("show-thinking", "on"));
      assert.deepEqual(applied.screen, { key: "aperio-reasoning", value: "true" });
      assert.equal(await store.getSetting("config.LLAMACPP_THINKING"), null);
    });

    test("a live switch works at once, another one needs a restart", async () => {
      const thinking = await decide(await propose("LLAMACPP_THINKING", "off"));
      assert.equal(thinking.applied.needsRestart, false);
      assert.doesNotMatch(thinking.result, /restart/i);
      assert.equal(await store.getSetting("config.LLAMACPP_THINKING"), "off");
      const graph = await decide(await propose("APERIO_DOCGRAPH", "on"));
      assert.equal(graph.applied.needsRestart, true);
      assert.match(graph.result, /^💾 Saved: Docgraph will be on after you restart Aperio\. Until then it stays off\.$/);
    });

    test("the language is for the window, nothing goes to the database", async () => {
      const { applied } = await decide(await propose("language", "de"));
      assert.deepEqual(applied, { setting: "language", value: "de" });
      await unchanged();
    });

    test("a value that changed while the card was open is not overwritten", async () => {
      const id = await propose("text-size", "1.2");
      await store.setSetting("aperio-font-scale", "0.9");
      const { result, applied } = await decide(id);
      assert.match(result, /changed in the meantime: it is now 90%/);
      assert.equal(applied, undefined);
      assert.equal(await store.getSetting("aperio-font-scale"), "0.9");
      assert.equal(await statusOf(id), "failed");
    });

    test("a setting that got locked while the card was open is refused with the message of the Config page", async () => {
      const id = await propose("APERIO_DOCGRAPH", "on");
      process.env.APERIO_CONFIG_PRECEDENCE = "env";
      process.env.APERIO_DOCGRAPH = "off";
      const { result } = await decide(id);
      assert.match(result, /locked by the environment/);
      assert.equal(await store.getSetting("config.APERIO_DOCGRAPH"), null);
    });

    test("a provider without its key is refused, with the place for the key", async () => {
      const text = await call({ setting: "AI_PROVIDER", value: "gemini" });
      assert.match(text, /GEMINI_API_KEY, and it is not set.*Config → Provider & Models → Gemini Api Key/);
      process.env.GEMINI_API_KEY = "fake";
      const id = await propose("AI_PROVIDER", "gemini");
      delete process.env.GEMINI_API_KEY;
      assert.match((await decide(id)).result, /it is not set.*Nothing changed/);
    });

    test("a cloud provider works at once, a local one needs a restart", async () => {
      process.env.AI_PROVIDER = "llamacpp";
      process.env.DEEPSEEK_API_KEY = "fake";
      const cloud = await decide(await propose("AI_PROVIDER", "deepseek"));
      assert.deepEqual(cloud.applied.switchTo, { name: "deepseek", model: "deepseek-v4-flash" });
      assert.equal(cloud.applied.needsRestart, false);
      const local = await decide(await propose("AI_PROVIDER", "llamacpp"));
      assert.equal(local.applied.switchTo, undefined);
      assert.equal(local.applied.needsRestart, true);
    });

    test("a key that is saved but not loaded yet needs a restart first", async () => {
      process.env.AI_PROVIDER = "llamacpp";
      await store.setSetting("config.DEEPSEEK_API_KEY", "fake");
      const { applied } = await decide(await propose("AI_PROVIDER", "deepseek"));
      assert.equal(applied.switchTo, undefined);
      assert.equal(applied.needsRestart, true);
    });

    test("a local model must be on this computer", async () => {
      assert.match(await call({ setting: "LLAMACPP_MODEL", value: "nobody/not-here-GGUF:Q4" }), /not on this computer/);
      const model = join(root, "small.gguf");
      writeFileSync(model, "x");
      assert.equal((await decide(await propose("LLAMACPP_MODEL", model))).applied.needsRestart, true);
    });
  });
});
