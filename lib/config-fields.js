import { CONFIG, UI_CATEGORIES } from "./config.js";
import { configSettingKey, configValueProblem, sourceFor, configLocked, envLayerValue, isConfigLocked, LIVE_KEYS } from "./config-resolver.js";
import { isSet } from "./config-sync.js";

const PROVIDER_FIELDS = {
  anthropic: ["ANTHROPIC_API_KEY", "ANTHROPIC_MODEL"],
  deepseek: ["DEEPSEEK_API_KEY", "DEEPSEEK_MODEL", "DEEPSEEK_CTX"],
  gemini: ["GEMINI_API_KEY", "GEMINI_MODEL"],
  "claude-code": ["CLAUDE_CODE_OAUTH_TOKEN"],
  codex: ["CODEX_MODEL", "CODEX_API_KEY", "CODEX_SANDBOX", "CODEX_APPROVAL_POLICY"],
};
const FIELD_PROVIDER = new Map(Object.entries(PROVIDER_FIELDS).flatMap(([provider, keys]) => keys.map((key) => [key, provider])));
const CATEGORY_TITLES = new Map(UI_CATEGORIES.map(({ id, title }) => [id, title]));

export const settingLabel = (key) =>
  key.replace(/^APERIO_/, "").replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());

export function describeSetting(entry, { locked = false } = {}) {
  return {
    key: entry.key,
    label: settingLabel(entry.key),
    section: entry.section,
    category: entry.category,
    categoryTitle: CATEGORY_TITLES.get(entry.category),
    advanced: entry.advanced,
    deprecated: entry.deprecated === true,
    type: entry.type,
    tier: entry.tier,
    editable: (entry.editable ?? entry.tier === 1) && !locked,
    secret: entry.type === "secret",
    options: entry.options || null,
    help: entry.help || "",
    example: entry.example ?? "",
    default: entry.default ?? "",
    provider: FIELD_PROVIDER.get(entry.key) ?? null,
    needsRestart: !(entry.key in LIVE_KEYS),
  };
}

function withState(entry, settings, locked) {
  const field = describeSetting(entry, { locked: isConfigLocked(entry.key) });
  const row = settings[configSettingKey(entry.key)];
  const saved = configValueProblem(entry.key, row) ? undefined : row;
  const env = envLayerValue(entry.key);
  const source = sourceFor({ envPresent: isSet(env), dbSet: isSet(saved), tier0: entry.tier === 0, locked });
  if (field.secret) return { ...field, configured: isSet(saved) || isSet(process.env[entry.key]), source };
  const shown = { locked: env, db: saved, env }[source] ?? process.env[entry.key];
  return { ...field, value: isSet(shown) ? String(shown) : String(entry.default ?? ""), source };
}

export function readSettingFields(settings) {
  const locked = configLocked();
  return CONFIG.map((entry) => withState(entry, settings, locked));
}
