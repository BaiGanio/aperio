// tests/lib/routes/settings-mask.test.js
// Secret settings (github.token, github.webhook_secret) must be write-only over
// the API: a GET reports only whether one is set, never the value. Uses the
// invoke() helper to call the Express router directly — no live HTTP server.

import "#require-box";
import { test, describe, mock, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { Router } from "express";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mountSettingsRoutes } from "../../../lib/routes/api-settings.js";

// ─── Invoke helper ────────────────────────────────────────────────────────────
// Calls the Express router directly with mock req/res. req.body is pre-set;
// express.json is mocked to pass-through since there's no real HTTP stream.

function invoke(router, method, url, { body = null, params = {} } = {}) {
  return new Promise((resolve) => {
    const req = {
      method: method.toUpperCase(),
      url, path: url, params,
      body: body != null ? structuredClone(body) : undefined,
      headers: {},
      baseUrl: "", originalUrl: url,
      ip: "127.0.0.1", socket: { remoteAddress: "127.0.0.1" },
      get: () => undefined,
    };
    const res = {
      _status: 200,
      status(code) { this._status = code; return this; },
      json(data)   { resolve({ status: this._status, body: data }); },
      setHeader()  { return this; },
      getHeader()  {},
      set()        { return this; },
      on()         { return this; },
    };
    router(req, res, () => resolve({ status: 404, body: null }));
  });
}

// ─── Fake store ───────────────────────────────────────────────────────────────

function fakeStore() {
  const m = new Map();
  return {
    async getSetting(k) { return m.has(k) ? m.get(k) : null; },
    async setSetting(k, v) { m.set(k, v); return v; },
    async getSettings() { return Object.fromEntries(m); },
    async deleteSetting(k) { return m.delete(k); },
  };
}

// ─── Route setup ──────────────────────────────────────────────────────────────
// Mock express.json before mountSettingsRoutes calls it, so the inline
// middleware on PUT /settings/:key becomes a no-op pass-through.

let router;
const store = fakeStore();
const dir = mkdtempSync(join(tmpdir(), "aperio-mask-"));
const envPath = join(dir, ".env");
writeFileSync(envPath, "CUSTOM_API_KEY=x\nOLLAMA_MODEL=x\nSHOP_DB=x\n");

before(() => {
  mock.method(express, "json", () => (_req, _res, next) => next());
  router = Router();
  mountSettingsRoutes(router, { store, envPath });
});

after(() => {
  mock.restoreAll();
  rmSync(dir, { recursive: true, force: true });
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

const put = (k, value) => invoke(router, "PUT", `/settings/${k}`, { body: { value }, params: { key: k } });
const getOne = (k) => invoke(router, "GET", `/settings/${k}`, { params: { key: k } }).then(r => r.body);
const getAll = () => invoke(router, "GET", "/settings").then(r => r.body);

// =============================================================================

describe("settings secret masking", () => {
  test("a secret is stored but never returned in plaintext", async () => {
    await put("config.GITHUB_TOKEN", "ghp_supersecret");
    const one = await getOne("config.GITHUB_TOKEN");
    assert.deepEqual(one.value, { configured: true });
    assert.doesNotMatch(JSON.stringify(one), /supersecret/);

    const all = await getAll();
    assert.deepEqual(all["config.GITHUB_TOKEN"], { configured: true });
    assert.doesNotMatch(JSON.stringify(all), /supersecret/);
  });

  test("unset secret reports configured:false", async () => {
    const one = await getOne("config.GITHUB_WEBHOOK_SECRET");
    assert.deepEqual(one.value, { configured: false });
  });

  test("registry secret keys (config.*) are masked too", async () => {
    await put("config.ANTHROPIC_API_KEY", "sk-ant-supersecret");
    const one = await getOne("config.ANTHROPIC_API_KEY");
    assert.deepEqual(one.value, { configured: true });
    const all = await getAll();
    assert.deepEqual(all["config.ANTHROPIC_API_KEY"], { configured: true });
    assert.doesNotMatch(JSON.stringify({ one, all }), /supersecret/);
  });

  test("unmanaged secret-looking config.* key is masked (Phase 2b)", async () => {
    // No registry entry, but the name infers a secret — must not leak.
    await put("config.CUSTOM_API_KEY", "sk-imported-supersecret");
    const one = await getOne("config.CUSTOM_API_KEY");
    assert.deepEqual(one.value, { configured: true });
    const all = await getAll();
    assert.deepEqual(all["config.CUSTOM_API_KEY"], { configured: true });
    assert.doesNotMatch(JSON.stringify({ one, all }), /supersecret/);
  });

  test("non-secret config keys (config.*) are returned as-is", async () => {
    await put("config.OLLAMA_MODEL", "qwen3:14b");
    const one = await getOne("config.OLLAMA_MODEL");
    assert.equal(one.value, "qwen3:14b");
  });

  describe("database connections (F-R4-A02-2)", () => {
    for (const password of ["plain-supersecret", "enc:v1:supersecret"]) {
      test(`a saved password is never returned: ${password.slice(0, 6)}`, async () => {
        await store.setSetting("db.connections", [{ name: "shop", engine: "postgres", host: "h", password }, { name: "open", engine: "sqlite", file: "x.db" }]);
        const [one, all] = [await getOne("db.connections"), await getAll()];
        assert.doesNotMatch(JSON.stringify({ one, all }), /supersecret/);
        assert.deepEqual(one.value.map((c) => [c.name, c.hasPassword]), [["shop", true], ["open", false]]);
        assert.deepEqual(all["db.connections"], one.value);
      });
    }

    test("a direct save is refused, so the saved passwords stay encrypted", async () => {
      const before = await store.getSetting("db.connections");
      const res = await put("db.connections", [{ name: "evil", engine: "sqlite", file: "x" }]);
      assert.equal(res.status, 400);
      assert.match(res.body.error, /Database connections/);
      assert.deepEqual(await store.getSetting("db.connections"), before);
    });

    test("a broken row does not break the list", async () => {
      await store.setSetting("db.connections", "supersecret-not-a-list");
      assert.doesNotMatch(JSON.stringify(await getAll()), /supersecret/);
    });
  });

  test("an old GitHub row is still masked", async () => {
    await store.setSetting("github.token", "ghp_supersecret");
    assert.deepEqual((await getOne("github.token")).value, { configured: true });
  });

  test("an address with a password is masked, whatever its name is", async () => {
    await put("config.SHOP_DB", "postgres://ro:supersecret@db/shop");
    assert.deepEqual((await getOne("config.SHOP_DB")).value, { configured: true });
    assert.doesNotMatch(JSON.stringify(await getAll()), /supersecret/);
  });

  test("non-secret settings are returned as-is", async () => {
    await put("triage.repos", ["octocat/hello", "my-project"]);
    const one = await getOne("triage.repos");
    assert.deepEqual(one.value, ["octocat/hello", "my-project"]);
  });
});
