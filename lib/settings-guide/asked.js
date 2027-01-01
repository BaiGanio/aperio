import { toEnglish, wordsOf } from "./search.js";

const ACTIONS = new Set(("change switch set turn make use enable disable activate deactivate start stop show hide increase decrease pick select choose " +
  "смени промени включи изключи направи сложи използвай покажи скрий увеличи намали " +
  "ändere wechsle wechsel schalte schalt stelle stell mach mache setze setz nutze verwende zeige zeig verstecke aktiviere deaktiviere").split(" "));

const THINKING = [["thinking"], ["reasoning"], ["think"]];
const MODEL = [["model"]];
const LANGUAGE = [["language"], ["german"], ["deutsch"], ["bulgarian"], ["english"], ["немски"], ["български"], ["английски"]];
const NAMES = {
  AI_PROVIDER: [["provider"], ["deepseek"], ["anthropic"], ["claude"], ["gemini"], ["llamacpp"], ["codex"]],
  model: MODEL, ANTHROPIC_MODEL: MODEL, DEEPSEEK_MODEL: MODEL, GEMINI_MODEL: MODEL, CODEX_MODEL: MODEL, LLAMACPP_MODEL: MODEL,
  language: LANGUAGE, DEFAULT_LOCALE: LANGUAGE,
  "text-size": [["text", "size"], ["text", "bigger"], ["text", "larger"], ["text", "smaller"], ["font"]],
  voice: [["voice"]],
  "show-thinking": [...THINKING, ["bubble"]],
  LLAMACPP_THINKING: THINKING,
  APERIO_CODEGRAPH: [["codegraph"], ["code", "graph"]],
  APERIO_DOCGRAPH: [["docgraph"], ["document", "graph"]],
  APERIO_AUTO_RECALL: [["auto", "recall"]],
};

export function userAskedFor(userText, setting) {
  const raw = wordsOf(userText);
  const words = new Set([...raw, ...raw.map(toEnglish)]);
  if (![...words].some((word) => ACTIONS.has(word))) return false;
  const names = Object.hasOwn(NAMES, setting) ? NAMES[setting] : [];
  return names.some((group) => group.every((word) => words.has(word)));
}
