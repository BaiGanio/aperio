// tests/e2e/settings-roundtrip.test.js
// Phase 6a + 6b: Settings round-trip and precedence switch (issue #203).
// Tests the full settings lifecycle through the actual Express routes with
// mock req/res — no HTTP server, no SQLite, no filesystem, no child processes.

import "#require-box";
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Router } from "express";
import { mountSettingsRoutes } from "../../../lib/routes/api-settings.js";
import { mountConfigRoutes } from "../../../lib/routes/api-config.js";
import { applyConfigToEnv, configSettingKey, configSourceLabel } from "../../../lib/config-resolver.js";
import { CONFIG } from "../../../lib/config.js";

// ─── Well-known vars ──────────────────────────────────────────────────────
const T1 = "LLAMACPP_MODEL";
const SK = configSettingKey(T1);        // "config.LLAMACPP_MODEL"

// ─── Helpers ──────────────────────────────────────────────────────────────

// Mock store — in-memory, no I/O, no SQL.
function createMockStore(initial = {}) {
  const data = { ...initial };
  return {
    async getSettings()  { return { ...data }; },
    async getSetting(k)  { return data[k] ?? null; },
    async setSetting(k, v) { data[k] = v; return v; },
    async deleteSetting(k) { const had = k in data; delete data[k]; return had; },
  };
}

// Invoke with body support. Set _body = true so express.json skips its
// stream parsing and uses our pre-set req.body directly.
function invoke(router, method, url, body) {
  return new Promise((resolve) => {
    const req = {
      method: method.toUpperCase(),
      url, path: url,
      headers: { ...(body ? { "content-type": "application/json" } : {}) },
      baseUrl: "", originalUrl: url,
      ip: "127.0.0.1", socket: { remoteAddress: "127.0.0.1" },
      _body: true,
      body,
    };
    const res = {
      _status: 200, headersSent: false, _headers: {},
      status(code) { this._status = code; return this; },
      json(data)   { resolve({ status: this._status, body: data }); },
      setHeader(k, v) { this._headers[String(k).toLowerCase()] = v; },
      getHeader(k)    { return this._headers[String(k).toLowerCase()]; },
      sendStatus(c)   { this._status = c; resolve({ status: c, body: null }); },
      set()           { return this; },
      on()            { return this; },
    };
    router(req, res, () => resolve({ status: 404, body: null }));
  });
}

function getSchema(router) {
  return invoke(router, "GET", "/config/schema").then((r) => r.body);
}

// Build a fresh router with settings + config routes.
function buildRouter(store) {
  const r = Router();
  mountConfigRoutes(r,   { store, envPath: "" });
  mountSettingsRoutes(r, { store });
  return r;
}

// ─── Suite ────────────────────────────────────────────────────────────────
describe("Settings round-trip (mocked — no filesystem, no SQLite, no ports)", () => {
  let store, router, savedEnv;

  const CLEAR_KEYS = new Set(CONFIG.map((e) => e.key));

  beforeEach(async () => {
    savedEnv = { ...process.env };
    for (const k of CLEAR_KEYS) delete process.env[k];
    store  = createMockStore();
    router = buildRouter(store);
    await applyConfigToEnv(store);
  });

  afterEach(() => {
    for (const k of CLEAR_KEYS) delete process.env[k];
    for (const [k, v] of Object.entries(savedEnv)) process.env[k] = v;
  });

  // ── 1. PUT + GET a setting ──────────────────────────────────────────
  test("PUT a setting then GET /api/settings/:key returns it", async () => {
    let res = await invoke(router, "PUT", `/settings/${SK}`, { value: "llama3.1" });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);

    res = await invoke(router, "GET", `/settings/${SK}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.key, SK);
    assert.equal(res.body.value, "llama3.1");
  });

  test("accepts every browser preference synchronized by settings.js", async () => {
    const preferences = {
      "aperio-theme": "aurora",
      "aperio-font-scale": "1.2",
      "aperio-tts": "false",
      "aperio-voice-continuous": "false",
      "aperio-reasoning": "true",
      "aperio-busy-words": "true",
      "aperio-ambient": "auto",
    };

    for (const [key, value] of Object.entries(preferences)) {
      const res = await invoke(router, "PUT", `/settings/${key}`, { value });
      assert.equal(res.status, 200, key);
      assert.equal(res.body.value, value, key);
    }
  });

  // ── 2. PUT then GET /api/settings (list) ───────────────────────────
  test("listing settings includes a saved value", async () => {
    await invoke(router, "PUT", `/settings/${SK}`, { value: "qwen2.5:3b" });

    const res = await invoke(router, "GET", "/settings");
    assert.equal(res.status, 200);
    assert.equal(res.body[SK], "qwen2.5:3b");
  });

  // ── 3. PUT invalid body → 400 ──────────────────────────────────────
  test("PUT without value field returns 400", async () => {
    const res = await invoke(router, "PUT", `/settings/${SK}`, {});
    assert.equal(res.status, 400);
    assert.match(res.body.error || "", /value/);
  });

  // ── 4. DELETE a setting ───────────────────────────────────────────
  test("DELETE setting → it disappears from listing", async () => {
    // Set
    await invoke(router, "PUT", `/settings/${SK}`, { value: "to-delete" });
    let list = (await invoke(router, "GET", "/settings")).body;
    assert.ok(SK in list, "setting should exist after PUT");

    // Delete
    const del = await invoke(router, "DELETE", `/settings/${SK}`);
    assert.equal(del.status, 200);

    // Verify gone
    list = (await invoke(router, "GET", "/settings")).body;
    assert.ok(!(SK in list), "setting should be gone after DELETE");
  });

  // ── 5. DELETE non-existent → 404 ──────────────────────────────────
  test("DELETE non-existent setting returns 404", async () => {
    const res = await invoke(router, "DELETE", `/settings/${SK}`);
    assert.equal(res.status, 404);
  });

  // ── 6. Secret masking ─────────────────────────────────────────────
  test("secret setting is masked in listing, shows only {configured}", async () => {
    // Find a secret in CONFIG
    const secKey = CONFIG.find((e) => e.type === "secret" && e.tier === 1).key;
    const secSk  = configSettingKey(secKey);

    await invoke(router, "PUT", `/settings/${secSk}`, { value: "sk-s3cr3t" });

    // GET /api/settings list should mask the value
    const list = (await invoke(router, "GET", "/settings")).body;
    assert.deepEqual(list[secSk], { configured: true });

    // GET /api/settings/:key should also mask
    const one = (await invoke(router, "GET", `/settings/${secSk}`)).body;
    assert.deepEqual(one.value, { configured: true });
  });
});

// ── Phase 6b: Precedence switch ──────────────────────────────────────────
describe("Config precedence switch (mocked)", () => {
  let store, router, savedEnv;

  const CLEAR_KEYS = new Set(CONFIG.map((e) => e.key));

  beforeEach(async () => {
    savedEnv = { ...process.env };
    for (const k of CLEAR_KEYS) delete process.env[k];
    store  = createMockStore();
    router = buildRouter(store);
    await applyConfigToEnv(store);
  });

  afterEach(() => {
    for (const k of CLEAR_KEYS) delete process.env[k];
    for (const [k, v] of Object.entries(savedEnv)) process.env[k] = v;
  });

  // ── 1. Default precedence is "db" (#252) ───────────────────────────
  test("schema reports precedence='db' by default", async () => {
    const schema = await getSchema(router);
    assert.equal(schema.precedence, "db");
  });

  test("a precedence value cannot be saved in Settings: it is env-only", async () => {
    const res = await invoke(router, "PUT", `/settings/${configSettingKey("APERIO_CONFIG_PRECEDENCE")}`, { value: "env" });
    assert.equal(res.status, 400);
    const schema = await getSchema(router);
    assert.equal(schema.precedence, "db");
  });

  test("a DB value beats an env value that has not changed since the last boot", async () => {
    process.env[T1] = "env-val";
    await applyConfigToEnv(store);
    await invoke(router, "PUT", `/settings/${SK}`, { value: "db-val" });
    await applyConfigToEnv(store);

    const f = (await getSchema(router)).fields.find((x) => x.key === T1);
    assert.equal(f.source, "db");
    assert.equal(f.value, "db-val");
  });

  test("an env value that is new since the last boot beats an older DB value", async () => {
    await invoke(router, "PUT", `/settings/${SK}`, { value: "db-val" });
    process.env[T1] = "env-val";
    await applyConfigToEnv(store);

    const f = (await getSchema(router)).fields.find((x) => x.key === T1);
    assert.equal(f.source, "env");
    assert.equal(f.value, "env-val");
    assert.equal(await store.getSetting(SK), null);
  });

  test("APERIO_CONFIG_PRECEDENCE=env locks an env value: the resolver labels it 'locked by env'", async () => {
    await invoke(router, "PUT", `/settings/${SK}`, { value: "db-val" });
    process.env.APERIO_CONFIG_PRECEDENCE = "env";
    process.env[T1] = "env-val";
    await applyConfigToEnv(store);

    assert.equal(configSourceLabel(T1), "locked by env");
    assert.equal(process.env[T1], "env-val");
  });
});
