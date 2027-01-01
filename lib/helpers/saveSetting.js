import { CONFIG } from "../config.js";
import { configSettingKey, configValueProblem, isConfigLocked, LIVE_KEYS, lockedMessage, refreshLiveConfig } from "../config-resolver.js";

const PREFIX = configSettingKey("");
const REGISTRY_KEYS = new Map(CONFIG.map((entry) => [configSettingKey(entry.key), entry.editable ?? entry.tier === 1]));
const BUILT_IN_KEYS = new Set([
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
]);
const ADOPTED_ENV_KEY = /^config\.[A-Z][A-Z0-9_]*$/;

const isKnown = (key) => BUILT_IN_KEYS.has(key) || REGISTRY_KEYS.has(key) || ADOPTED_ENV_KEY.test(key);

export const isLiveSetting = (key) => key.startsWith(PREFIX) && key.slice(PREFIX.length) in LIVE_KEYS;

function saveProblem(key, value) {
  if (!isKnown(key)) return `Unknown setting: "${key}"`;
  if (REGISTRY_KEYS.get(key) === false) return `Setting "${key}" is env-only and cannot be written via the API`;
  if (!key.startsWith(PREFIX)) return null;
  const bare = key.slice(PREFIX.length);
  if (isConfigLocked(bare)) return lockedMessage(key);
  const problem = configValueProblem(bare, value);
  return problem ? `${bare}: ${problem}` : null;
}

export async function saveSetting(store, key, value) {
  const error = saveProblem(key, value);
  if (error) return { error };
  const saved = await store.setSetting(key, value);
  if (isLiveSetting(key)) await refreshLiveConfig(store);
  return { value: saved };
}
