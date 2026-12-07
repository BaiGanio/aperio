// tests/lib/config-resolver.test.js
// Phase-1 config resolver — precedence DB > env > default, and the boot-time
// process.env injection that makes it work without touching consumer reads.

import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  applyConfigToEnv,
  configSettingKey,
  configSourceOf,
  configSourceLabel,
  EDITABLE_KEYS,
} from "../../../lib/config-resolver.js";
import { CONFIG } from "../../../lib/config.js";
import { mock } from "node:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import logger from "../../../lib/helpers/logger.js";

const envFile = (text) => {
  const dir = mkdtempSync(join(tmpdir(), "aperio-cfg-"));
  const path = join(dir, ".env");
  writeFileSync(path, text);
  return { path, done: () => rmSync(dir, { recursive: true, force: true }) };
};
const isConfigError = (re) => (err) => err?.name === "ConfigError" && re.test(err.message);

// Minimal store: just the getSettings() the resolver needs.
const storeWith = (settings = {}) => ({ async getSettings() { return { ...settings }; } });

// A Tier-1 key safe to mutate in tests, and a Tier-0 key that must NOT be touched.
const T1 = "LLAMACPP_MODEL";       // tier 1, editable
const T0 = "PORT";               // tier 0, env-only

describe("config-resolver", () => {
  let saved;
  beforeEach(() => { saved = { ...process.env }; });
  afterEach(() => { process.env = saved; });

  test("namespaces settings under config.", () => {
    assert.equal(configSettingKey("LLAMACPP_MODEL"), "config.LLAMACPP_MODEL");
  });

  test("EDITABLE_KEYS = exactly the Tier-1 vars", () => {
    const tier1 = CONFIG.filter((e) => e.tier === 1).map((e) => e.key);
    assert.deepEqual([...EDITABLE_KEYS].sort(), [...tier1].sort());
    assert.ok(!EDITABLE_KEYS.includes(T0), "Tier-0 must not be editable");
  });

  test("default precedence is db: the DB value wins over a real .env value (#252)", async () => {
    delete process.env.APERIO_CONFIG_PRECEDENCE;
    process.env[T1] = "from-env";
    const applied = await applyConfigToEnv(storeWith({ [configSettingKey(T1)]: "from-db" }));
    assert.equal(process.env[T1], "from-db");
    assert.deepEqual(applied, [T1]);
    assert.equal(process.env.APERIO_CONFIG_PRECEDENCE, "db");  // pinned default
  });

  test("default (db) with empty DB value: env value applies (resolver skips empties)", async () => {
    delete process.env.APERIO_CONFIG_PRECEDENCE;
    process.env[T1] = "from-env";
    await applyConfigToEnv(storeWith({ [configSettingKey(T1)]: "" }));
    assert.equal(process.env[T1], "from-env");
  });

  test("env value is kept when DB has none", async () => {
    process.env[T1] = "from-env";
    const applied = await applyConfigToEnv(storeWith({}));
    assert.equal(process.env[T1], "from-env");
    assert.deepEqual(applied, []);
  });

  test("neither set → key stays unset (code default applies downstream)", async () => {
    delete process.env[T1];
    await applyConfigToEnv(storeWith({}));
    assert.equal(process.env[T1], undefined);
  });

  test("records provenance: env value labeled from .env, DB-only value labeled from UI (#182)", async () => {
    delete process.env.APERIO_CONFIG_PRECEDENCE;   // env precedence
    process.env[T1] = "from-env";
    const dbOnly = "LLAMACPP_CTX";               // tier-1, not in process.env here
    delete process.env[dbOnly];
    await applyConfigToEnv(storeWith({ [configSettingKey(dbOnly)]: "98304" }));
    assert.equal(configSourceOf(T1), "env");
    assert.equal(configSourceLabel(T1), "from .env");
    assert.equal(configSourceOf(dbOnly), "db");    // DB-only var, injected
    assert.equal(configSourceLabel(dbOnly), "from UI");
  });

  test("provenance is 'default' when a var is set in neither env nor DB", async () => {
    delete process.env.LLAMACPP_CTX;
    await applyConfigToEnv(storeWith({}));
    assert.equal(configSourceOf("LLAMACPP_CTX"), "default");
  });

  test("blank DB value is treated as unset (does not clobber env)", async () => {
    process.env[T1] = "from-env";
    await applyConfigToEnv(storeWith({ [configSettingKey(T1)]: "" }));
    assert.equal(process.env[T1], "from-env");
  });

  test("Tier-0 keys are never injected, even if present in the settings store", async () => {
    process.env[T0] = "31337";
    await applyConfigToEnv(storeWith({ [configSettingKey(T0)]: "9999" }));
    assert.equal(process.env[T0], "31337");
  });

  test("unmanaged config.<KEY> (no registry entry) is injected too (Phase 2b)", async () => {
    delete process.env.MY_IMPORTED_VAR;
    const applied = await applyConfigToEnv(storeWith({ "config.MY_IMPORTED_VAR": "hello" }));
    assert.equal(process.env.MY_IMPORTED_VAR, "hello");
    assert.ok(applied.includes("MY_IMPORTED_VAR"));
  });

  test("non-config.* settings are ignored", async () => {
    const applied = await applyConfigToEnv(storeWith({ "triage.enabled": "yes", "some.other": "1" }));
    assert.deepEqual(applied, []);
    assert.equal(process.env["triage.enabled"], undefined);
  });

  test("non-string DB values are coerced to strings", async () => {
    const applied = await applyConfigToEnv(storeWith({ [configSettingKey("EMBEDDING_DIMS")]: 768 }));
    assert.equal(process.env.EMBEDDING_DIMS, "768");
    assert.ok(applied.includes("EMBEDDING_DIMS"));
  });

  describe("APERIO_CONFIG_PRECEDENCE=env", () => {
    beforeEach(() => { process.env.APERIO_CONFIG_PRECEDENCE = "env"; });

    test("a real env var wins over the DB value", async () => {
      process.env[T1] = "from-env";
      const applied = await applyConfigToEnv(storeWith({ [configSettingKey(T1)]: "from-db" }));
      assert.equal(process.env[T1], "from-env");
      assert.deepEqual(applied, []);          // not injected — env kept
    });

    test("DB-only var (absent from env) is still applied", async () => {
      delete process.env[T1];
      const applied = await applyConfigToEnv(storeWith({ [configSettingKey(T1)]: "from-db" }));
      assert.equal(process.env[T1], "from-db");
      assert.deepEqual(applied, [T1]);
    });

    test("a blank env var does not block the DB value", async () => {
      process.env[T1] = "   ";               // present but blank → not a real override
      await applyConfigToEnv(storeWith({ [configSettingKey(T1)]: "from-db" }));
      assert.equal(process.env[T1], "from-db");
    });
  });

  test("explicit APERIO_CONFIG_PRECEDENCE=db lets DB win over a real .env value", async () => {
    process.env.APERIO_CONFIG_PRECEDENCE = "db";
    process.env[T1] = "from-env";
    await applyConfigToEnv(storeWith({ [configSettingKey(T1)]: "from-db" }));
    assert.equal(process.env[T1], "from-db");
  });

  test("precedence saved in the DB (UI flip to db) makes DB win without an env var", async () => {
    delete process.env.APERIO_CONFIG_PRECEDENCE;     // not forced from .env
    process.env[T1] = "from-env";
    await applyConfigToEnv(storeWith({
      [configSettingKey("APERIO_CONFIG_PRECEDENCE")]: "db",
      [configSettingKey(T1)]: "from-db",
    }));
    assert.equal(process.env[T1], "from-db");
    assert.equal(process.env.APERIO_CONFIG_PRECEDENCE, "db");  // pinned for other consumers
  });

  test("an env var still overrides DB-saved precedence (.env can force it)", async () => {
    process.env.APERIO_CONFIG_PRECEDENCE = "env";     // .env forces env-wins
    process.env[T1] = "from-env";
    await applyConfigToEnv(storeWith({
      [configSettingKey("APERIO_CONFIG_PRECEDENCE")]: "db",   // UI said db…
      [configSettingKey(T1)]: "from-db",
    }));
    assert.equal(process.env[T1], "from-env");        // …but .env wins
  });

  describe("precedence flip #252 (group B)", () => {
    test("B2 edge: =env mode, var only in DB (no .env line) still applies — override, not ignore", async () => {
      process.env.APERIO_CONFIG_PRECEDENCE = "env";
      delete process.env[T1];
      await applyConfigToEnv(storeWith({ [configSettingKey(T1)]: "from-db" }));
      assert.equal(process.env[T1], "from-db");
    });

    test("B3: tier-0 immunity holds in db mode too", async () => {
      delete process.env.APERIO_CONFIG_PRECEDENCE;   // db default
      process.env[T0] = "31337";
      await applyConfigToEnv(storeWith({ [configSettingKey(T0)]: "9999" }));
      assert.equal(process.env[T0], "31337");
    });

    test("B4: lite forces db even when .env says env (unchanged behavior)", async () => {
      process.env.APERIO_LITE = "on";
      process.env.APERIO_CONFIG_PRECEDENCE = "env";
      process.env[T1] = "from-env";
      await applyConfigToEnv(storeWith({ [configSettingKey(T1)]: "from-db" }));
      assert.equal(process.env[T1], "from-db");
      delete process.env.APERIO_LITE;
    });

    test("B5: no stale env-default fallbacks left in the sources", async () => {
      const { readFileSync } = await import("node:fs");
      for (const f of ["lib/config-resolver.js", "lib/routes/api-config.js", "lib/terminal.js"]) {
        const src = readFileSync(new URL(`../../../${f}`, import.meta.url), "utf8");
        for (const line of src.split("\n")) {
          if (!line.includes("CONFIG_PRECEDENCE")) continue;
          assert.ok(!/(\|\||\?\?)\s*["']env["']/.test(line),
            `${f} still defaults precedence to "env": ${line.trim()}`);
        }
      }
    });
  });

  describe("bad values (#613)", () => {
    let logs;
    let infos;
    beforeEach(() => {
      logs = { error: [], warn: [] };
      infos = [];
      mock.method(logger, "error", (...a) => { logs.error.push(a.join(" ")); });
      mock.method(logger, "warn", (...a) => { logs.warn.push(a.join(" ")); });
      mock.method(logger, "info", (...a) => { infos.push(a.join(" ")); });
    });
    afterEach(() => mock.restoreAll());

    test("a bad number in .env stops boot; the error names the key and the file", async () => {
      const env = envFile("LLAMACPP_CTX=lots\n");
      process.env.LLAMACPP_CTX = "lots";
      await assert.rejects(applyConfigToEnv(storeWith({}), { envPath: env.path }), isConfigError(/LLAMACPP_CTX.*\.env/s));
      env.done();
    });

    test("every bad .env value is named in one error: a bad on/off and a bad choice", async () => {
      const env = envFile("APERIO_CODEGRAPH=maybe\nEMBEDDING_PROVIDER=openai\n");
      process.env.APERIO_CODEGRAPH = "maybe";
      process.env.EMBEDDING_PROVIDER = "openai";
      await assert.rejects(
        applyConfigToEnv(storeWith({}), { envPath: env.path }),
        (err) => isConfigError(/APERIO_CODEGRAPH/)(err) && /EMBEDDING_PROVIDER/.test(err.message) && /transformers/.test(err.message),
      );
      env.done();
    });

    test("a bad .env value stops boot even when there is no store", async () => {
      const env = envFile("LLAMACPP_CTX=lots\n");
      process.env.LLAMACPP_CTX = "lots";
      await assert.rejects(applyConfigToEnv(undefined, { envPath: env.path }), isConfigError(/LLAMACPP_CTX/));
      env.done();
    });

    test("a bad value under a secret-looking key is never printed", async () => {
      const env = envFile("CODEX_TURN_MAX_PROCESSED_TOKENS=sk-not-a-number-12345\n");
      process.env.CODEX_TURN_MAX_PROCESSED_TOKENS = "sk-not-a-number-12345";
      await assert.rejects(
        applyConfigToEnv(storeWith({}), { envPath: env.path }),
        (err) => isConfigError(/CODEX_TURN_MAX_PROCESSED_TOKENS/)(err) && !err.message.includes("sk-not-a-number-12345"),
      );
      env.done();
    });

    test("a bad Settings value is skipped with a loud error naming the key; the .env value stays", async () => {
      const env = envFile("LLAMACPP_CTX=8192\n");
      process.env.LLAMACPP_CTX = "8192";
      const applied = await applyConfigToEnv(storeWith({ [configSettingKey("LLAMACPP_CTX")]: "lots" }), { envPath: env.path });
      assert.equal(process.env.LLAMACPP_CTX, "8192");
      assert.ok(!applied.includes("LLAMACPP_CTX"));
      assert.ok(logs.error.some((l) => /LLAMACPP_CTX/.test(l) && /Settings/.test(l)), logs.error.join("\n"));
      assert.ok(!infos.some((l) => /LLAMACPP_CTX.*shadowed/.test(l)), "an ignored Settings value must not be reported as shadowing .env");
      env.done();
    });

    test("a bad value set only in the shell warns and does not stop boot", async () => {
      const env = envFile("");
      process.env.APERIO_CODEGRAPH = "maybe";
      await applyConfigToEnv(storeWith({}), { envPath: env.path });
      assert.ok(logs.warn.some((l) => /APERIO_CODEGRAPH/.test(l)), logs.warn.join("\n"));
      env.done();
    });

    test("EMBEDDING_PROVIDER=none (embeddings off) is a valid value, not a bad one", async () => {
      const env = envFile("EMBEDDING_PROVIDER=none\n");
      process.env.EMBEDDING_PROVIDER = "none";
      await applyConfigToEnv(storeWith({}), { envPath: env.path });
      env.done();
    });

    test("good values pass: on/off words, true/1, numbers, a choice in any case", async () => {
      const env = envFile("APERIO_CODEGRAPH=on\nAPERIO_DOCGRAPH=true\nAPERIO_ENABLE_SHELL=1\nLLAMACPP_CTX= 16384 \nEMBEDDING_PROVIDER=Transformers\nAPERIO_SKILL_SEMANTIC_FLOOR=\n");
      Object.assign(process.env, { APERIO_CODEGRAPH: "on", APERIO_DOCGRAPH: "true", APERIO_ENABLE_SHELL: "1", LLAMACPP_CTX: " 16384 ", EMBEDDING_PROVIDER: "Transformers", APERIO_SKILL_SEMANTIC_FLOOR: "" });
      await applyConfigToEnv(storeWith({ [configSettingKey("GEMINI_THINKING_BUDGET")]: "0" }), { envPath: env.path });
      assert.equal(logs.error.length, 0, logs.error.join("\n"));
      env.done();
    });
  });

  test("APERIO_ALLOWED_PATHS and its aliases in the Settings DB are never injected (#613)", async () => {
    const env = envFile("");
    for (const key of ["APERIO_ALLOWED_PATHS", "APERIO_ALLOWED_PATHS_TO_READ", "APERIO_ALLOWED_PATHS_TO_WRITE"]) delete process.env[key];
    await applyConfigToEnv(storeWith({
      [configSettingKey("APERIO_ALLOWED_PATHS")]: "/",
      [configSettingKey("APERIO_ALLOWED_PATHS_TO_READ")]: "/etc",
      [configSettingKey("APERIO_ALLOWED_PATHS_TO_WRITE")]: "/usr",
    }), { envPath: env.path });
    assert.equal(process.env.APERIO_ALLOWED_PATHS, undefined);
    assert.equal(process.env.APERIO_ALLOWED_PATHS_TO_READ, undefined);
    assert.equal(process.env.APERIO_ALLOWED_PATHS_TO_WRITE, undefined);
    env.done();
  });

  test("missing / brokenstore is a safe no-op", async () => {
    assert.deepEqual(await applyConfigToEnv(undefined), []);
    assert.deepEqual(await applyConfigToEnv({ async getSettings() { throw new Error("db down"); } }), []);
  });
});
