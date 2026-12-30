import "#require-box";
import { describe, test, before, beforeEach, afterEach, after, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { contractBackends, postgresSkipNotice } from "../db/contract/backends.js";

const T1 = "LLAMACPP_MODEL";
const SECRET = "ANTHROPIC_API_KEY";
const PREC = "APERIO_CONFIG_PRECEDENCE";
const SHELL = "APERIO_ENABLE_SHELL";
const TOUCHED = [T1, SECRET, PREC, SHELL, "APERIO_SANDBOX", "APERIO_PROC_ROLE", "APERIO_LITE"];
const saved = { ...process.env };
const lines = { info: [], warn: [], error: [] };
let dir, envPath, store, configSettingKey, server, baseUrl;
const BACKENDS = await contractBackends();
let bootNo = 0;

const logged = (re) => [...lines.info, ...lines.warn].filter((l) => re.test(l));

async function boot({ file = {}, shell = {} } = {}) {
  for (const k of TOUCHED) delete process.env[k];
  writeFileSync(envPath, Object.entries(file).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");
  Object.assign(process.env, shell);
  for (const [k, v] of Object.entries(file)) if (!(k in process.env)) process.env[k] = v;
  const resolver = await import(`../../../lib/config-resolver.js?boot=${++bootNo}`);
  await resolver.applyConfigToEnv(store, { envPath });
  return resolver;
}

const ui = (key, value) => store.setSetting(configSettingKey(key), value);
const uiValue = (key) => store.getSetting(configSettingKey(key));

before(async () => {
  process.env.SQLITE_PATH = ":memory:";
  process.env.EMBEDDING_DIMS = "1024";
  dir = mkdtempSync(join(tmpdir(), "aperio-precedence-"));
  envPath = join(dir, ".env");
  const logger = (await import("../../../lib/helpers/logger.js")).default;
  for (const level of Object.keys(lines)) mock.method(logger, level, (...a) => { lines[level].push(a.join(" ")); });
  ({ configSettingKey } = await import("../../../lib/config-resolver.js"));
  const { mountSettingsRoutes } = await import("../../../lib/routes/api-settings.js");
  const { mountConfigRoutes } = await import("../../../lib/routes/api-config.js");
  const app = express();
  const router = express.Router();
  mountSettingsRoutes(router, { store: { getSettings: () => store.getSettings(), getSetting: (k) => store.getSetting(k), setSetting: (k, v) => store.setSetting(k, v), deleteSetting: (k) => store.deleteSetting(k) } });
  mountConfigRoutes(router, { store: { getSettings: () => store.getSettings() }, envPath });
  app.use("/api", router);
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
});


after(async () => {
  mock.restoreAll();
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
  rmSync(dir, { recursive: true, force: true });
  process.env = saved;
});

postgresSkipNotice(test);

for (const backend of BACKENDS) describe(`${backend.name}`, () => {
  beforeEach(async () => {
    for (const level of Object.keys(lines)) lines[level].length = 0;
    store = await backend.getStore();
    for (const key of ["config-env-seen", ...[T1, SECRET, PREC, SHELL].map(configSettingKey)]) await store.deleteSetting(key);
  });

  afterEach(async () => {
    await backend.teardown(store);
  });

  describe("the shell switch applies at once when saved in Settings (#647)", () => {
    test("off saved in Settings takes run_shell out of the tool list, and removing it brings the env value back", async () => {
      const { isShellAllowedFor } = await import("../../../lib/agent/tool-profiles.js");
      delete process.env[PREC];
      process.env[SHELL] = "on";
      process.env.APERIO_SANDBOX = "off";
      assert.equal(isShellAllowedFor(), true);
      const put = await fetch(`${baseUrl}/settings/${configSettingKey(SHELL)}`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value: "off" }),
      });
      assert.equal(put.status, 200);
      assert.equal(process.env[SHELL], "off");
      assert.equal(isShellAllowedFor(), false);
      const del = await fetch(`${baseUrl}/settings/${configSettingKey(SHELL)}`, { method: "DELETE" });
      assert.equal(del.status, 200);
      assert.equal(process.env[SHELL], "on");
      assert.equal(isShellAllowedFor(), true);
    });
  });

  describe("config precedence: per key, the newest change wins (#632)", () => {
    test("first boot after the update keeps today's view: a Settings value beats an unchanged .env line", async () => {
      await ui(T1, "from-ui");
      await boot({ file: { [T1]: "env-a" } });
      assert.equal(process.env[T1], "from-ui");
      await boot({ file: { [T1]: "env-a" } });
      assert.equal(process.env[T1], "from-ui");
    });

    test("a .env line changed since the last boot wins, and keeps winning", async () => {
      await ui(T1, "from-ui");
      await boot({ file: { [T1]: "env-a" } });
      const resolver = await boot({ file: { [T1]: "env-b" } });
      assert.equal(process.env[T1], "env-b");
      assert.equal(resolver.configSourceOf(T1), "env");
      assert.equal(await uiValue(T1), null);
      await boot({ file: { [T1]: "env-b" } });
      assert.equal(process.env[T1], "env-b");
    });

    test("a UI save after a .env edit wins on the next boot", async () => {
      await boot({ file: { [T1]: "env-a" } });
      await boot({ file: { [T1]: "env-b" } });
      await ui(T1, "from-ui");
      const resolver = await boot({ file: { [T1]: "env-b" } });
      assert.equal(process.env[T1], "from-ui");
      assert.equal(resolver.configSourceOf(T1), "db");
    });

    test("a new .env line wins over an older Settings value", async () => {
      await boot({});
      await ui(T1, "from-ui");
      await boot({ file: { [T1]: "env-a" } });
      assert.equal(process.env[T1], "env-a");
    });

    test("a shell, Docker or k8s value is not locked: it follows the same newest-change rule", async () => {
      await ui(T1, "from-ui");
      await boot({ shell: { [T1]: "shell-1" } });
      assert.equal(process.env[T1], "from-ui");
      await boot({ shell: { [T1]: "shell-2" } });
      assert.equal(process.env[T1], "shell-2");
      await ui(T1, "from-ui-again");
      await boot({ shell: { [T1]: "shell-2" } });
      assert.equal(process.env[T1], "from-ui-again");
    });

    test("both changed since the last boot: .env wins and the boot log says so in one line", async () => {
      await boot({ file: { [T1]: "env-a" } });
      await ui(T1, "from-ui");
      await boot({ file: { [T1]: "env-b" } });
      assert.equal(process.env[T1], "env-b");
      assert.equal(logged(new RegExp(T1)).length, 1, [...lines.info, ...lines.warn].join("\n"));
    });

    test("a secret: the DB holds only a hash of the .env line, never the value", async () => {
      const value = "sk-ant-the-real-secret-value";
      await boot({ file: { [SECRET]: value } });
      await boot({ file: { [SECRET]: value + "-rotated" } });
      const all = JSON.stringify(await store.getSettings());
      assert.ok(!all.includes("the-real-secret"), all);
      assert.ok(all.includes(SECRET), "the key name is tracked");
      const listed = await (await fetch(`${baseUrl}/settings`)).json();
      assert.ok(!JSON.stringify(listed).includes(SECRET + '":"'), "no hash leaks through GET /api/settings");
    });

    test("a second resolve in the same process does not mistake its own injected value for an env change", async () => {
      await ui(T1, "from-ui");
      const resolver = await boot({ file: { [T1]: "env-a" } });
      await resolver.applyConfigToEnv(store, { envPath });
      assert.equal(process.env[T1], "from-ui");
      assert.equal(await uiValue(T1), "from-ui");
    });

    test("a child process (MCP) applies the result but never rewrites fingerprints or Settings", async () => {
      await ui(T1, "from-ui");
      await boot({ file: { [T1]: "env-a" } });
      const before = JSON.stringify(await store.getSettings());
      await boot({ file: { [T1]: "env-b" }, shell: { APERIO_PROC_ROLE: "mcp" } });
      assert.equal(process.env[T1], "from-ui");
      assert.equal(JSON.stringify(await store.getSettings()), before);
    });

    test("server, then a process that does not compare, then server: the Settings value survives", async () => {
      await boot({ shell: { [T1]: "shell-1" } });
      await ui(T1, "from-ui");
      const { applyConfigToEnv } = await boot({ shell: { APERIO_PROC_ROLE: "mcp" } });
      delete process.env.APERIO_PROC_ROLE;
      await applyConfigToEnv(store, { envPath, reconcile: false });
      await boot({ shell: { [T1]: "shell-1" } });
      assert.equal(process.env[T1], "from-ui");
      assert.equal(await uiValue(T1), "from-ui");
    });

    test("a precedence value saved in the DB is ignored, with a boot warning that names it", async () => {
      await boot({ file: { [T1]: "env-a" } });
      await ui(PREC, "env");
      await ui(T1, "from-ui");
      await boot({ file: { [T1]: "env-a" } });
      assert.equal(process.env[T1], "from-ui");
      assert.ok(lines.warn.some((l) => l.includes(PREC)), lines.warn.join("\n"));
    });

    test("legacy UI-saved precedence=env: the first boot after the update keeps .env winning", async () => {
      await ui(PREC, "env");
      await ui(T1, "from-ui");
      await boot({ file: { [T1]: "env-a" } });
      assert.equal(process.env[T1], "env-a");
    });
  });

  describe("opt-in lock: APERIO_CONFIG_PRECEDENCE=env locks every value set in the environment", () => {
    test("a locked key keeps its env value, reports 'locked', and the Settings API refuses a write with 400", async () => {
      await ui(T1, "from-ui");
      const resolver = await boot({ file: { [T1]: "env-a" }, shell: { [PREC]: "env" } });
      assert.equal(process.env[T1], "env-a");
      assert.equal(resolver.configSourceOf(T1), "locked");

      const put = await fetch(`${baseUrl}/settings/${configSettingKey(T1)}`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value: "x" }),
      });
      assert.equal(put.status, 400);
      assert.match((await put.json()).error, /locked/i);

      const schema = await (await fetch(`${baseUrl}/config/schema`)).json();
      const field = schema.fields.find((f) => f.key === T1);
      assert.equal(field.editable, false);
      assert.equal(field.source, "locked");
      assert.equal(field.value, "env-a");
      assert.equal(schema.precedence, "env");
    });

    test("a key not set in the environment stays editable under the lock", async () => {
      await boot({ shell: { [PREC]: "env" } });
      const put = await fetch(`${baseUrl}/settings/${configSettingKey(T1)}`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value: "x" }),
      });
      assert.equal(put.status, 200);
    });
  });
});
