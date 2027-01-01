import { MEMORY_SEED } from "./memory-seed.js";
import { MEMORY_SEED_LITE } from "./memory-seed-lite.js";
import { WIKI_SEED } from "./wiki-seed.js";

const MEMORY_FIXES = [
  {
    title: "Where Aperio stores things on disk",
    now: "API keys and almost every other setting are on the Config page (Config in the left sidebar). The .env file at the repo root can hold them too; for each setting, the newest change wins.",
    was: "The .env file at the repo root holds provider keys; everything else is configurable from the Settings panel.",
    older: [[".sqlite/aperio.db (see SQLITE_PATH)", "var/aperio.db (or sqlite/aperio.db, see SQLITE_PATH)"]],
  },
  {
    title: "Getting started with Aperio",
    now: "Config (left sidebar) holds the provider, the API keys and all other settings. Settings (left sidebar) is for the quick model switch, text size and voice. Theme and language are in the top bar.",
    was: "The Settings panel (gear icon) lets you switch models, themes, and language without touching .env.",
  },
  {
    title: "Aperio is your private AI — everything stays on your computer",
    now: "You can change the AI model in Settings (left sidebar), and the language and the look in the top bar, at any time.",
    was: "You can change the AI model, the language, and the look from the Settings panel (gear icon) at any time.",
  },
  {
    title: "Getting started — three easy first steps",
    now: "(3) open Settings (left sidebar) and try a different AI model, or pick another language or theme in the top bar.",
    was: "(3) open Settings (gear icon) and try a different AI model, language, or theme.",
    older: [["https://www.aperio.live", "https://baiganio.github.io/aperio"]],
  },
  {
    title: "AI models are different — try them like you would try people for a job",
    now: "Switch models in Settings → AI model and compare how they answer the same question. The model guide (linked below the list)",
    was: "Switch models from the model menu in the top bar and compare how they answer the same question. The model guide (linked next to the menu)",
  },
];

const WIKI_FIX = {
  now: "Pick the provider on the Config page (Provider & Models), or set `AI_PROVIDER` in `.env`. The agent orchestrator",
  was: "Set `AI_PROVIDER` in `.env` to switch providers. The agent orchestrator",
};

const swap = (text, from, to) => text.split(from).join(to);

export const MEMORY_CORRECTIONS = MEMORY_FIXES.map(({ title, now, was, older = [] }) => {
  const { content } = [...MEMORY_SEED, ...MEMORY_SEED_LITE].find((seed) => seed.title === title);
  const retired = swap(content, now, was);
  return { title, content, retired: [retired, ...older.map(([current, earlier]) => swap(retired, current, earlier))] };
});

export const WIKI_CORRECTIONS = WIKI_SEED
  .filter(({ body_md }) => body_md.includes(WIKI_FIX.now))
  .map(({ slug }) => ({ slug, ...WIKI_FIX }));
