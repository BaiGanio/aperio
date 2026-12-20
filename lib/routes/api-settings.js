// lib/routes/api-settings.js
// Settings key/value CRUD endpoints.
import express from "express";
import logger from "../helpers/logger.js";
import { CONFIG } from "../config.js";
import { configSettingKey, configValueProblem, isConfigLocked, ENV_SEEN_SETTING, LIVE_KEYS, refreshLiveConfig } from "../config-resolver.js";
import { inferType, isSet } from "../config-sync.js";

// Secret settings are write-only over the API: a GET never returns their value,
// only whether one is set ({ configured: bool }), so a token/webhook secret can
// be entered in the UI but is never echoed back to any client. The set covers
// the legacy github.* keys plus every secret-typed registry var the config UI
// writes under config.<KEY> (provider API keys, etc.).
const SECRET_SETTING_KEYS = new Set([
  "github.token", "github.webhook_secret",
  ...CONFIG.filter((e) => e.type === "secret").map((e) => configSettingKey(e.key)),
]);

// Known setting keys — any PUT to a key outside this set is rejected.
// Covers every config.* registry var plus the handful of built-in keys the
// app manages internally (paths, embeddings, DB connections, GitHub secrets).
const KNOWN_SETTING_KEYS = new Set([
  "github.token", "github.webhook_secret",
  "allowed-paths",
  "embedding_provider",
  "db.connections",
  "triage.repos",
  "aperio-theme",
  "aperio-font-scale",
  "aperio-tts",
  "aperio-voice-continuous",
  "aperio-reasoning",
  "aperio-busy-words",
  "aperio-ambient",
  ...CONFIG.map((e) => configSettingKey(e.key)),
]);
// Unmanaged .env vars adopted by the config panel (Phase 2b) live under
// config.<KEY> with no registry entry, so they can't be enumerated in the
// allowlist. Accept the namespace for env-var-shaped names only; secret-looking
// ones stay masked on GET via inferType below.
const UNMANAGED_CONFIG_KEY = /^config\.[A-Z][A-Z0-9_]*$/;
const isKnownSettingKey = (k) => KNOWN_SETTING_KEYS.has(k) || UNMANAGED_CONFIG_KEY.test(k);

// Tier-0 registry vars (DB creds, session keys, encryption flags, ...) are
// env-only — AGENTS.md and config.js both say so. A var is effectively
// editable when tier===1, OR when it opts in with `editable: true` despite
// being Tier-0 (e.g. APERIO_CONFIG_PRECEDENCE — same formula api-config.js:88
// uses to expose the schema's `editable` field, so the PUT gate and the UI
// agree on what's writable). A key outside the registry namespace entirely
// (built-ins like "aperio-theme", or an unmanaged config.<KEY> adopted from
// .env with no registry entry) isn't gated here at all.
const EDITABLE_CONFIG_SETTING_KEYS = new Set(
  CONFIG.filter((e) => e.editable ?? (e.tier === 1)).map((e) => configSettingKey(e.key)),
);
const REGISTRY_CONFIG_SETTING_KEYS = new Set(CONFIG.map((e) => configSettingKey(e.key)));
const isEditableSettingKey = (k) =>
  !REGISTRY_CONFIG_SETTING_KEYS.has(k) || EDITABLE_CONFIG_SETTING_KEYS.has(k);
// Also mask any config.<KEY> whose name infers a secret — this covers unmanaged
// vars adopted from .env (Phase 2b), which have no registry entry but may hold a
// token/key/password and must not leak via /api/settings.
const isSecretSetting = (k) =>
  SECRET_SETTING_KEYS.has(k) || k === ENV_SEEN_SETTING ||
  (k.startsWith("config.") && inferType(k.slice("config.".length)) === "secret");
const maskSecret  = (v) => ({ configured: isSet(v) });
const isLiveSetting = (k) => Object.keys(LIVE_KEYS).some((key) => configSettingKey(key) === k);

export function mountSettingsRoutes(router, { store }) {

  router.get("/settings", async (_, res) => {
    try {
      const all = await store.getSettings();
      for (const k of Object.keys(all)) if (isSecretSetting(k)) all[k] = maskSecret(all[k]);
      res.json(all);
    } catch (err) {
      logger.error("GET /api/settings error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  router.get("/settings/:key", async (req, res) => {
    try {
      const value = await store.getSetting(req.params.key);
      res.json({
        key:   req.params.key,
        value: isSecretSetting(req.params.key) ? maskSecret(value) : value,
      });
    } catch (err) {
      logger.error("GET /api/settings/:key error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  router.put("/settings/:key", express.json({ limit: "64kb" }), async (req, res) => {
    try {
      if (!isKnownSettingKey(req.params.key)) {
        return res.status(400).json({ error: `Unknown setting: "${req.params.key}"` });
      }
      if (!isEditableSettingKey(req.params.key)) {
        return res.status(400).json({ error: `Setting "${req.params.key}" is env-only and cannot be written via the API` });
      }
      if (!req.body || !("value" in req.body)) {
        return res.status(400).json({ error: "Body must include a \"value\" field" });
      }
      const bare = req.params.key.startsWith("config.") ? req.params.key.slice("config.".length) : null;
      if (bare && isConfigLocked(bare)) {
        return res.status(400).json({ error: `Setting "${req.params.key}" is locked by the environment (APERIO_CONFIG_PRECEDENCE=env)` });
      }
      const problem = bare && configValueProblem(bare, req.body.value);
      if (problem) return res.status(400).json({ error: `${bare}: ${problem}` });
      const value = await store.setSetting(req.params.key, req.body.value);
      if (isLiveSetting(req.params.key)) await refreshLiveConfig(store);
      res.json({ ok: true, key: req.params.key, value });
    } catch (err) {
      logger.error("PUT /api/settings/:key error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  router.delete("/settings/:key", async (req, res) => {
    try {
      const ok = await store.deleteSetting(req.params.key);
      if (!ok) return res.status(404).json({ error: "Setting not found" });
      if (isLiveSetting(req.params.key)) await refreshLiveConfig(store);
      res.json({ ok: true });
    } catch (err) {
      logger.error("DELETE /api/settings/:key error:", err);
      res.status(500).json({ error: err.message });
    }
  });
}
