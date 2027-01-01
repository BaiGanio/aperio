import { SCREEN_PLACES } from "./places.js";

export const CHAT_KEYS = Object.freeze([
  "AI_PROVIDER",
  "ANTHROPIC_MODEL", "DEEPSEEK_MODEL", "GEMINI_MODEL", "CODEX_MODEL", "LLAMACPP_MODEL",
  "DEFAULT_LOCALE",
  "APERIO_CODEGRAPH", "APERIO_DOCGRAPH", "APERIO_AUTO_RECALL", "LLAMACPP_THINKING",
]);
export const CHAT_PLACES = Object.freeze(["model", "language", "text-size", "voice", "show-thinking"]);

const BROWSER_ONLY_PLACES = new Set(["text-size", "voice", "show-thinking"]);
const OPEN_SECTIONS = new Set(["essentials", "llamacpp", "embeddings", "graph", "server"]);
const SAFETY_SECTIONS = new Set(["paths", "shell", "toolsafety", "privacy", "network", "dbtools"]);
const LISTED = new Set(CHAT_KEYS);

export const REFUSALS = Object.freeze({
  secret: "The chat never changes a key or a password. The user enters it in the place below.",
  bootstrap: "Aperio reads this setting at the start, before the database opens. Only the .env file can change it.",
  safety: "This is a safety setting. Only the user changes it, in the place below.",
  "not-listed": "The chat cannot change this setting. The user changes it in the place below.",
  "browser-only": "This setting is only in the browser app.",
  unknown: "There is no setting with this name. Use aperio_settings to find the right one.",
});

const ALLOWED = Object.freeze({ allowed: true });
export const refuse = (reason) => ({ allowed: false, reason });

export function judgeEntry(entry, listed = LISTED) {
  if (entry.type === "secret") return refuse("secret");
  if (entry.tier === 0) return refuse("bootstrap");
  if (SAFETY_SECTIONS.has(entry.section)) return refuse("safety");
  return OPEN_SECTIONS.has(entry.section) && listed.has(entry.key) ? ALLOWED : refuse("not-listed");
}

export function judgePlace(place, terminal = false) {
  if (!CHAT_PLACES.includes(place.id)) return refuse("not-listed");
  return terminal && BROWSER_ONLY_PLACES.has(place.id) ? refuse("browser-only") : ALLOWED;
}

export const findPlace = (id) => SCREEN_PLACES.find((place) => place.id === id);
