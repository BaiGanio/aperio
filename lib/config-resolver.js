import { createHash, randomBytes } from "node:crypto";
import { CONFIG, RETIRED_KEYS } from "./config.js";
import { parseEnvFile, shadowedEnvKeys, inferType, isSet, isProtectedEnvName, OS_EXCLUDED, BOOLY } from "./config-sync.js";
import logger from "./helpers/logger.js";

const PREFIX = "config.";
const PRECEDENCE_KEY = "APERIO_CONFIG_PRECEDENCE";
export const ENV_SEEN_SETTING = "config-env-seen";

export const configSettingKey = (key) => PREFIX + key;

export const EDITABLE_KEYS = CONFIG.filter((e) => e.tier === 1).map((e) => e.key);

const TIER0 = new Set(CONFIG.filter((e) => e.tier === 0).map((e) => e.key));

const _sources = new Map();
const _injected = new Map();
const SOURCE_LABELS = { db: "from UI", env: "from .env", default: "default", locked: "locked by env" };

export function configSourceOf(key) {
  return _sources.get(key) || null;
}

export function configSourceLabel(key) {
  const s = _sources.get(key);
  return s ? SOURCE_LABELS[s] : null;
}

export function sourceFor({ envPresent, dbSet, tier0, locked }) {
  if (tier0) return envPresent ? "env" : "default";
  if (locked && envPresent) return "locked";
  return dbSet ? "db" : envPresent ? "env" : "default";
}

export const configLocked = () => String(process.env[PRECEDENCE_KEY] ?? "").trim().toLowerCase() === "env";

export function envLayerValue(key) {
  const current = process.env[key];
  const injected = _injected.get(key);
  return injected && current === injected.value ? injected.original : current;
}

const SETTINGS_KEYS_VAR = "APERIO_KEYS_FROM_SETTINGS";

function adoptInjectedKeys() {
  for (const key of (process.env[SETTINGS_KEYS_VAR] ?? "").split(",").filter(Boolean)) {
    if (process.env[key] !== undefined) _injected.set(key, { value: process.env[key], original: undefined });
  }
  delete process.env[SETTINGS_KEYS_VAR];
}
adoptInjectedKeys();

const activeInjections = () => [..._injected].filter(([key, { value }]) => process.env[key] === value);

export function envForToolProcess() {
  const keys = activeInjections().filter(([, { original }]) => original === undefined).map(([key]) => key);
  return { ...process.env, [SETTINGS_KEYS_VAR]: keys.join(",") };
}

function restoreInjected() {
  for (const [key, { value, original }] of _injected) {
    if (process.env[key] !== value) continue;
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  }
  _injected.clear();
}

export const isConfigLocked = (key) => configLocked() && !TIER0.has(key) && isSet(envLayerValue(key));

export const lockedMessage = (key) => `Setting "${key}" is locked by the environment (APERIO_CONFIG_PRECEDENCE=env)`;

const KEEP_VALUE = null;
export const LIVE_KEYS = Object.freeze({
  APERIO_ENABLE_SHELL: "off", LLAMACPP_THINKING: "on", GITHUB_TOKEN: KEEP_VALUE, GITHUB_WEBHOOK_SECRET: KEEP_VALUE,
});

export async function liveConfigValue(store, key) {
  if (TIER0.has(key) || isConfigLocked(key)) return envLayerValue(key);
  const saved = await store.getSetting(configSettingKey(key));
  const value = isSet(saved) ? String(saved) : null;
  return value !== null && !configValueProblem(key, value) ? value : envLayerValue(key);
}

export function setLiveValue(key, value) {
  const original = envLayerValue(key);
  _injected.delete(key);
  if (value === original) {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
    return;
  }
  _injected.set(key, { value, original });
  process.env[key] = value;
}

export async function refreshLiveConfig(store) {
  if (typeof store?.getSetting !== "function") return;
  for (const [key, failValue] of Object.entries(LIVE_KEYS)) {
    let value;
    try {
      value = await liveConfigValue(store, key);
    } catch (err) {
      if (failValue === KEEP_VALUE) {
        logger.warn(`[config] could not read ${key} from Settings, so it keeps its value: ${err.message}`);
        continue;
      }
      logger.warn(`[config] could not read ${key} from Settings, so it counts as "${failValue}": ${err.message}`);
      value = failValue;
    }
    setLiveValue(key, value);
  }
}

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

const ENTRIES = new Map(CONFIG.map((e) => [e.key, e]));
const sameWord = (a, b) => a.toLowerCase() === b.toLowerCase();
const CHECKS = {
  number: { ok: (s) => Number.isFinite(Number(s)), want: () => "a number" },
  boolean: { ok: (s) => BOOLY.has(s.toLowerCase()), want: () => "on/off" },
  select: { ok: (s, e) => [...e.options, ...(e.offValues ?? [])].some((o) => sameWord(o, s)), want: (e) => `one of ${[...e.options, ...(e.offValues ?? [])].join(", ")}` },
};
const shownValue = (key, s) => (ENTRIES.get(key)?.type === "secret" || inferType(key) === "secret" ? "(hidden)" : JSON.stringify(s));

export function configValueProblem(key, raw) {
  const entry = ENTRIES.get(key);
  const check = entry && CHECKS[entry.type];
  const s = String(raw ?? "").trim();
  if (!check || s === "" || check.ok(s, entry)) return null;
  return `expected ${check.want(entry)}, got ${shownValue(key, s)}`;
}

function checkEnvValues(fileEnv) {
  const fileProblems = [];
  for (const [key, value] of Object.entries(fileEnv)) {
    const problem = configValueProblem(key, value);
    if (problem) fileProblems.push(`${key} in .env: ${problem}`);
  }
  if (fileProblems.length) {
    throw new ConfigError(`config: bad value(s) in .env. Fix these lines and start again:\n  ${fileProblems.join("\n  ")}`);
  }
  for (const key of ENTRIES.keys()) {
    const value = process.env[key];
    if (value == null || fileEnv[key] === value) continue;
    const problem = configValueProblem(key, value);
    if (problem) logger.warn(`[config] ${key} set outside .env: ${problem}. Each module falls back to its own default.`);
  }
}

function trackedKeys(settings, fileEnv) {
  const keys = new Set(EDITABLE_KEYS);
  for (const sk of Object.keys(settings)) if (sk.startsWith(PREFIX)) keys.add(sk.slice(PREFIX.length));
  for (const k of Object.keys(fileEnv)) if (!OS_EXCLUDED.has(k)) keys.add(k);
  for (const k of TIER0) keys.delete(k);
  return keys;
}

const fingerprint = (salt, key, value) =>
  createHash("sha256").update(salt).update("\0").update(key).update("\0").update(String(value)).digest("hex").slice(0, 32);

function changedEnvKeys(keys, seen, legacyEnvWins) {
  const salt = seen?.salt ?? randomBytes(16).toString("hex");
  const next = { salt, keys: {} };
  const changed = [];
  for (const key of keys) {
    const value = envLayerValue(key);
    if (!isSet(value)) continue;
    const print = fingerprint(salt, key, value);
    next.keys[key] = print;
    const isNew = seen ? seen.keys?.[key] !== print : legacyEnvWins;
    if (isNew) changed.push(key);
  }
  return { changed, next };
}

async function reconcileEnvChanges(store, settings, keys) {
  const seen = settings[ENV_SEEN_SETTING];
  const legacyEnvWins = String(settings[configSettingKey(PRECEDENCE_KEY)] ?? "").trim().toLowerCase() === "env";
  const { changed, next } = changedEnvKeys(keys, seen?.salt ? seen : null, legacyEnvWins);
  const overridden = [];
  for (const key of changed) {
    const sk = configSettingKey(key);
    if (!isSet(settings[sk])) continue;
    await store.deleteSetting(sk);
    delete settings[sk];
    overridden.push(key);
  }
  if (JSON.stringify(seen) !== JSON.stringify(next)) await store.setSetting(ENV_SEEN_SETTING, next);
  if (overridden.length) {
    logger.info(`[config] the environment changed since the last boot, so it now wins over the Settings value for: ${overridden.join(", ")}`);
  }
}

async function dropRetiredKeys(store, settings, { remove }) {
  for (const key of RETIRED_KEYS) {
    const sk = configSettingKey(key);
    if (!(sk in settings)) continue;
    delete settings[sk];
    if (!remove) continue;
    try {
      await store.deleteSetting(sk);
      logger.info(`[config] removed the saved Settings value for ${key}: Aperio does not have this setting any more`);
    } catch (err) {
      logger.warn(`[config] could not remove the saved Settings value for the old setting ${key}: ${err.message}`);
    }
  }
}

const MOVED_SETTINGS = { "github.token": "GITHUB_TOKEN", "github.webhook_secret": "GITHUB_WEBHOOK_SECRET" };

async function moveOldRows(store, settings) {
  for (const [oldRow, key] of Object.entries(MOVED_SETTINGS)) {
    if (!(oldRow in settings)) continue;
    const row = configSettingKey(key);
    const value = String(settings[oldRow] ?? "").trim();
    if (value) settings[row] = value;
    try {
      if (value) await store.setSetting(row, value);
      await store.deleteSetting(oldRow);
    } catch (err) {
      logger.warn(`[config] could not move the old setting ${oldRow} to ${row}: ${err.message}`);
    }
  }
}

export async function applyConfigToEnv(store, { envPath, reconcile = !process.env.APERIO_PROC_ROLE } = {}) {
  const fileEnv = parseEnvFile(envPath);
  checkEnvValues(fileEnv);
  if (!store?.getSettings) return [];

  let settings;
  try {
    settings = await store.getSettings();
  } catch (err) {
    logger.warn(`[config] could not load settings, using .env/defaults: ${err.message}`);
    return [];
  }

  if (isSet(settings[configSettingKey(PRECEDENCE_KEY)])) {
    logger.warn(`[config] ignoring ${PRECEDENCE_KEY}=${settings[configSettingKey(PRECEDENCE_KEY)]} saved in Settings: it can only be set in the environment. Each value now follows the newest change.`);
  }

  await moveOldRows(store, settings);
  await dropRetiredKeys(store, settings, { remove: reconcile });
  const keys = trackedKeys(settings, fileEnv);
  if (reconcile) {
    try {
      await reconcileEnvChanges(store, settings, keys);
    } catch (err) {
      logger.warn(`[config] could not compare the environment with the last boot: ${err.message}`);
    }
  }

  restoreInjected();
  const locked = configLocked();
  const applied = [];
  const ignored = new Set();
  const unknown = [];
  const refused = [];
  for (const [settingKey, raw] of Object.entries(settings)) {
    if (!settingKey.startsWith(PREFIX)) continue;
    const key = settingKey.slice(PREFIX.length);
    if (TIER0.has(key) || !isSet(raw)) continue;
    if (isProtectedEnvName(key)) {
      ignored.add(key);
      refused.push(key);
      continue;
    }
    if (!ENTRIES.has(key) && !(key in fileEnv) && envLayerValue(key) === undefined) {
      ignored.add(key);
      unknown.push(key);
      continue;
    }
    if (locked && isSet(envLayerValue(key))) continue;
    const value = String(raw);
    const problem = configValueProblem(key, value);
    if (problem) {
      ignored.add(key);
      logger.error(`[config] ignoring the Settings value for ${key}: ${problem}. Using the .env or default value; fix it in Settings.`);
      continue;
    }
    _injected.set(key, { value, original: envLayerValue(key) });
    process.env[key] = value;
    applied.push(key);
  }

  if (unknown.length) {
    logger.warn(`[config] not using saved Settings values that Aperio does not know: ${unknown.join(", ")}. To use your own setting, add it to .env too.`);
  }

  if (refused.length) {
    logger.warn(`[config] not using saved Settings values for names that belong to the system or to Aperio itself: ${refused.join(", ")}.`);
  }

  _sources.clear();
  for (const key of new Set([...keys, ...TIER0])) {
    _sources.set(key, sourceFor({
      envPresent: isSet(envLayerValue(key)),
      dbSet: isSet(settings[configSettingKey(key)]) && !ignored.has(key),
      tier0: TIER0.has(key),
      locked,
    }));
  }

  if (applied.length) {
    logger.info(`[config] applied ${applied.length} setting(s) from DB: ${applied.join(", ")}`);
  }

  for (const s of shadowedEnvKeys({ fileEnv, settings, locked }).filter((x) => !ignored.has(x.key))) {
    const values = s.secret ? "(values differ; secret not shown)" : `.env=${s.envValue} → Settings=${s.dbValue}`;
    logger.info(`[config] ${s.key}: the Settings value wins over the .env line ${values}. Change the .env line to make it win again.`);
  }
  return applied;
}
