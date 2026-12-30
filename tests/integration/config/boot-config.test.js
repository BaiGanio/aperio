import "#require-box";
import { describe, test, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const saved = { ...process.env };
let store;
let dir;
let envPath;
let applyConfigToEnv;
let configSettingKey;
const errors = [];

before(async () => {
  process.env.SQLITE_PATH = ":memory:";
  process.env.EMBEDDING_DIMS = "1024";
  delete process.env.APERIO_CONFIG_PRECEDENCE;
  dir = mkdtempSync(join(tmpdir(), "aperio-boot-"));
  envPath = join(dir, ".env");
  writeFileSync(envPath, "LLAMACPP_MODEL=env-model\nLLAMACPP_CTX=8192\n");
  process.env.LLAMACPP_MODEL = "env-model";
  process.env.LLAMACPP_CTX = "8192";
  const logger = (await import("../../../lib/helpers/logger.js")).default;
  mock.method(logger, "info", () => {});
  mock.method(logger, "warn", () => {});
  mock.method(logger, "error", (...a) => { errors.push(a.join(" ")); });
  ({ applyConfigToEnv, configSettingKey } = await import("../../../lib/config-resolver.js"));
  const { SqliteStore } = await import("../../../db/sqlite.js");
  store = await SqliteStore.init();
});

after(async () => {
  mock.restoreAll();
  await store?.close?.();
  rmSync(dir, { recursive: true, force: true });
  process.env = saved;
});

describe("boot path: config from a real Settings store (#613, L-C31)", () => {
  test("a value saved in Settings reaches process.env through the real store", async () => {
    await store.setSetting(configSettingKey("LLAMACPP_MODEL"), "db-model");
    await applyConfigToEnv(store, { envPath });
    assert.equal(process.env.LLAMACPP_MODEL, "db-model");
  });

  test("a bad value saved in Settings is skipped with an error; boot goes on with the .env value", async () => {
    await store.setSetting(configSettingKey("LLAMACPP_CTX"), "lots");
    await applyConfigToEnv(store, { envPath });
    assert.equal(process.env.LLAMACPP_CTX, "8192");
    assert.ok(errors.some((l) => /LLAMACPP_CTX/.test(l)), errors.join("\n"));
  });
});
