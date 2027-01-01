import { CONFIG } from "../config.js";
import { readSettingFields } from "../config-fields.js";
import { arrow, settingsContext, whereToChange } from "./guide.js";
import { SCREEN_PLACES } from "./places.js";

export const CHAT_KEYS = Object.freeze([
  "AI_PROVIDER",
  "ANTHROPIC_MODEL", "DEEPSEEK_MODEL", "GEMINI_MODEL", "CODEX_MODEL", "LLAMACPP_MODEL",
  "DEFAULT_LOCALE",
  "APERIO_CODEGRAPH", "APERIO_DOCGRAPH", "APERIO_AUTO_RECALL", "LLAMACPP_THINKING",
]);
export const CHAT_PLACES = Object.freeze(["model", "language", "text-size", "voice"]);

const BROWSER_ONLY_PLACES = new Set(["text-size", "voice"]);
const OPEN_SECTIONS = new Set(["essentials", "llamacpp", "embeddings", "graph", "server"]);
const SAFETY_SECTIONS = new Set(["paths", "shell", "toolsafety", "privacy", "network", "dbtools"]);
const LISTED = new Set(CHAT_KEYS);

const MESSAGES = {
  secret: "The chat never changes a key or a password. The user enters it in the place below.",
  bootstrap: "Aperio reads this setting at the start, before the database opens. Only the .env file can change it.",
  safety: "This is a safety setting. Only the user changes it, in the place below.",
  "not-listed": "The chat cannot change this setting. The user changes it in the place below.",
  "browser-only": "This setting is only in the browser app.",
  unknown: "There is no setting with this name. Use aperio_settings to find the right one.",
};

const ALLOWED = Object.freeze({ allowed: true });
const refuse = (reason) => ({ allowed: false, reason });

export function judgeEntry(entry, listed = LISTED) {
  if (entry.type === "secret") return refuse("secret");
  if (entry.tier === 0) return refuse("bootstrap");
  if (SAFETY_SECTIONS.has(entry.section)) return refuse("safety");
  return OPEN_SECTIONS.has(entry.section) && listed.has(entry.key) ? ALLOWED : refuse("not-listed");
}

function judgePlace(place, terminal) {
  if (!CHAT_PLACES.includes(place.id)) return refuse("not-listed");
  return terminal && BROWSER_ONLY_PLACES.has(place.id) ? refuse("browser-only") : ALLOWED;
}

const explain = (verdict, where) => (verdict.allowed ? verdict : { ...verdict, message: MESSAGES[verdict.reason], where });

export function judgeTarget(target, { settings, terminal = false }) {
  const entry = CONFIG.find(({ key }) => key === target);
  if (entry) {
    const fields = readSettingFields(settings);
    const field = fields.find(({ key }) => key === target);
    return explain(judgeEntry(entry), whereToChange(field, settingsContext(fields, terminal)).where);
  }
  const place = SCREEN_PLACES.find(({ id }) => id === target);
  if (place) return explain(judgePlace(place, terminal), terminal ? place.terminal : arrow(place.path));
  return explain(refuse("unknown"), null);
}
