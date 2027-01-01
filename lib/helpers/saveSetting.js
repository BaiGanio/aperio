import { CONFIG } from "../config.js";
import { isProtectedEnvName, parseEnvFile } from "../config-sync.js";
import { configSettingKey, configValueProblem, isConfigLocked, LIVE_KEYS, lockedMessage, refreshLiveConfig } from "../config-resolver.js";

const PREFIX = configSettingKey("");
const REGISTRY_KEYS = new Map(CONFIG.map((entry) => [configSettingKey(entry.key), entry.editable ?? entry.tier === 1]));
const BUILT_IN_KEYS = new Set([
  "allowed-paths",
  "embedding_provider",
  "triage.repos",
  "aperio-theme",
  "aperio-font-scale",
  "aperio-tts",
  "aperio-voice-continuous",
  "aperio-reasoning",
  "aperio-busy-words",
  "aperio-ambient",
]);
const ADOPTED_ENV_KEY = /^config\.[A-Z][A-Z0-9_]*$/;

function isAdoptedFromEnv(key, envPath) {
  const bare = key.slice(PREFIX.length);
  return ADOPTED_ENV_KEY.test(key) && !isProtectedEnvName(bare) && bare in parseEnvFile(envPath);
}

const isKnown = (key, envPath) => BUILT_IN_KEYS.has(key) || REGISTRY_KEYS.has(key) || isAdoptedFromEnv(key, envPath);

export const isLiveSetting = (key) => key.startsWith(PREFIX) && key.slice(PREFIX.length) in LIVE_KEYS;

function saveProblem(key, value, envPath) {
  if (key === "db.connections") return "Save a connection in Settings → Database connections";
  if (!isKnown(key, envPath)) return `Unknown setting: "${key}"`;
  if (REGISTRY_KEYS.get(key) === false) return `Setting "${key}" is env-only and cannot be written via the API`;
  if (!key.startsWith(PREFIX)) return null;
  const bare = key.slice(PREFIX.length);
  if (isConfigLocked(bare)) return lockedMessage(key);
  const problem = configValueProblem(bare, value);
  return problem ? `${bare}: ${problem}` : null;
}

export async function saveSetting(store, key, value, { envPath } = {}) {
  const error = saveProblem(key, value, envPath);
  if (error) return { error };
  const saved = await store.setSetting(key, value);
  if (isLiveSetting(key)) await refreshLiveConfig(store);
  return { value: saved };
}
