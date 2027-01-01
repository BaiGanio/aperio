import "#require-box";
import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readSettingFields } from "../../../lib/config-fields.js";

const KEYS = ["APERIO_AUTO_RECALL", "GEMINI_MODEL", "DEEPSEEK_MODEL", "APERIO_CONFIG_PRECEDENCE", "APERIO_KEYS_FROM_SETTINGS"];
const SAVED = { "config.APERIO_AUTO_RECALL": "off", "config.DEEPSEEK_MODEL": "from-settings" };
const store = { getSettings: async () => ({ ...SAVED }) };
const NO_FILE = { envPath: "/does/not/exist", reconcile: false };

let savedEnv, copy = 0;
const freshResolver = () => import(`../../../lib/config-resolver.js?child=${++copy}`);

beforeEach(() => { savedEnv = { ...process.env }; for (const key of KEYS) delete process.env[key]; });
afterEach(() => { process.env = savedEnv; });

async function parent(env) {
  Object.assign(process.env, env);
  const resolver = await freshResolver();
  await resolver.applyConfigToEnv(store, NO_FILE);
  return resolver;
}

async function startChildWith(env) {
  for (const key of KEYS) delete process.env[key];
  for (const key of KEYS) if (env[key] !== undefined) process.env[key] = env[key];
  const resolver = await freshResolver();
  await resolver.applyConfigToEnv(store, NO_FILE);
  return resolver;
}

describe("what another Aperio process learns about saved settings", () => {
  test("a tool process does not take a saved value for a locked one", async () => {
    const env = (await parent({ APERIO_CONFIG_PRECEDENCE: "env", GEMINI_MODEL: "from-env" })).envForToolProcess();
    assert.equal(env.APERIO_AUTO_RECALL, "off");
    const child = await startChildWith(env);
    assert.equal(process.env.APERIO_AUTO_RECALL, "off");
    assert.equal(child.isConfigLocked("APERIO_AUTO_RECALL"), false);
    assert.equal(child.isConfigLocked("GEMINI_MODEL"), true);
    assert.equal(process.env.APERIO_KEYS_FROM_SETTINGS, undefined);
  });

  test("the list has names only, never a value", async () => {
    const env = (await parent({})).envForToolProcess();
    assert.deepEqual(env.APERIO_KEYS_FROM_SETTINGS.split(",").sort(), ["APERIO_AUTO_RECALL", "DEEPSEEK_MODEL"]);
  });

  test("a restart from the terminal starts with the environment of the first start", async () => {
    const env = (await parent({ DEEPSEEK_MODEL: "from-env" })).envForRestart();
    assert.equal(env.APERIO_AUTO_RECALL, undefined);
    assert.equal(env.DEEPSEEK_MODEL, "from-env");
  });
});

test("without the list, a value in the environment stays locked", async () => {
  process.env.APERIO_CONFIG_PRECEDENCE = "env";
  process.env.APERIO_AUTO_RECALL = "off";
  const field = readSettingFields(SAVED).find(({ key }) => key === "APERIO_AUTO_RECALL");
  assert.equal(field.source, "locked");
});
