import "#require-box";
import { describe, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { configSettingKey, liveConfigValue, refreshLiveConfig } from "../../../lib/config-resolver.js";

const KEY = "APERIO_ENABLE_SHELL";
const saved = { shell: process.env[KEY], prec: process.env.APERIO_CONFIG_PRECEDENCE };
const storeWith = (value, { fail = false } = {}) => ({
  async getSetting(key) {
    if (fail) throw new Error("db down");
    return key === configSettingKey(KEY) ? value : null;
  },
});

afterEach(async () => {
  await refreshLiveConfig(storeWith(null));
  for (const [key, value] of [[KEY, saved.shell], ["APERIO_CONFIG_PRECEDENCE", saved.prec]]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("live thinking switch", () => {
  const THINK = "LLAMACPP_THINKING";
  const thinkStore = (value) => ({ getSetting: async (key) => (key === configSettingKey(THINK) ? value : null) });
  const before = process.env[THINK];
  afterEach(() => { if (before === undefined) delete process.env[THINK]; else process.env[THINK] = before; });

  test("a saved value applies without a restart, and the default comes back", async () => {
    delete process.env[THINK];
    await refreshLiveConfig(thinkStore("off"));
    assert.equal(process.env[THINK], "off");
    await refreshLiveConfig(thinkStore(null));
    assert.equal(process.env[THINK], undefined);
  });

  test("saving another live key keeps an old saved thinking value", async () => {
    delete process.env[THINK];
    const both = { getSetting: async (key) => ({ [configSettingKey(THINK)]: "off", [configSettingKey(KEY)]: "off" })[key] ?? null };
    await refreshLiveConfig(both);
    assert.equal(process.env[THINK], "off");
    await refreshLiveConfig(thinkStore(null));
  });
});

describe("live shell switch (#647)", () => {
  test("a Settings value wins over the environment at run time", async () => {
    process.env[KEY] = "on";
    assert.equal(await liveConfigValue(storeWith("off"), KEY), "off");
    await refreshLiveConfig(storeWith("off"));
    assert.equal(process.env[KEY], "off");
  });

  test("with no Settings value, the environment value comes back", async () => {
    process.env[KEY] = "on";
    await refreshLiveConfig(storeWith("off"));
    await refreshLiveConfig(storeWith(null));
    assert.equal(process.env[KEY], "on");
  });

  test("a bad Settings value is ignored", async () => {
    process.env[KEY] = "on";
    assert.equal(await liveConfigValue(storeWith("maybe"), KEY), "on");
  });

  test("APERIO_CONFIG_PRECEDENCE=env locks the key to the environment", async () => {
    process.env[KEY] = "on";
    process.env.APERIO_CONFIG_PRECEDENCE = "env";
    assert.equal(await liveConfigValue(storeWith("off"), KEY), "on");
  });

  test("a failed Settings read turns the shell off", async () => {
    process.env[KEY] = "on";
    await refreshLiveConfig(storeWith(null, { fail: true }));
    assert.equal(process.env[KEY], "off");
  });

  test("no store: nothing changes", async () => {
    process.env[KEY] = "on";
    await refreshLiveConfig(null);
    assert.equal(process.env[KEY], "on");
  });
});
