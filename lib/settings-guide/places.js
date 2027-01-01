export const TOP_BAR = "Top bar";

export const SCREEN_WORDS = Object.freeze({
  config: "Config",
  advancedView: "Advanced",
  save: "Save",
  restart: "Restart now",
  liteSwitch: "Advanced mode",
});

export const SCREEN_PLACES = Object.freeze([
  {
    id: "model", path: ["Settings", "AI model"], words: "change switch model quick",
    about: "Switch the AI model of this chat.",
    terminal: "Type /model <provider> <name>.",
  },
  {
    id: "allowed-folders", path: ["Config", "Allowed folders"], words: "allowed folder path directory access read write", lite: false,
    about: "The folders that Aperio can read and change.",
    terminal: "The terminal has no command for this. Start the Aperio server and change the allowed folders in the browser. APERIO_ALLOWED_PATHS in .env only fills the list on the first start.",
  },
  {
    id: "database-connections", path: ["Config", "Database connections"], replaces: ["DB_CONNECTIONS"], words: "database connection sql postgres mysql sqlite", lite: false,
    about: "The databases that Aperio can query.",
    terminal: "The terminal has no command for this. Start the Aperio server and add the connection in the browser.",
  },
  {
    id: "github-triage", path: ["Config", "GitHub triage"], words: "github triage token webhook repo issue", lite: false,
    about: "The GitHub token, the webhook secret and the repos for issue triage.",
    terminal: "Write GITHUB_TOKEN=... in the .env file in the Aperio folder, then restart Aperio.",
  },
  {
    id: "text-size", path: ["Settings", "Text size"], words: "text font letter size bigger smaller",
    about: "Make the text bigger or smaller.",
    terminal: "Change the text size in your terminal program.",
  },
  {
    id: "voice", path: ["Settings", "Voice responses"], words: "voice sound speech speak audio read aloud",
    saved: { key: "aperio-tts", normal: "off" },
    about: "Aperio reads its answers aloud.",
    terminal: "The terminal has no voice.",
  },
  {
    id: "show-thinking", path: [TOP_BAR, "thinking", "Show thinking"], words: "show hide thinking reasoning bubble text",
    saved: { key: "aperio-reasoning", normal: "on" }, goesWith: ["LLAMACPP_THINKING"],
    about: "Shows or hides the thinking text (the reasoning bubble). The model still thinks when this is off.",
    terminal: "Type /reasoning.",
  },
  {
    id: "busy-words", path: ["Settings", "Busy words"], words: "busy word",
    about: "The words that Aperio shows while it works.",
    terminal: "The terminal has no command for this.",
  },
  {
    id: "extras", path: ["Settings", "Extras"], words: "extra optional dependency install",
    about: "Optional programs for more document features.",
    terminal: "The terminal has no command for this.",
  },
  {
    id: "skills", path: ["Skills"], words: "skill", lite: false,
    about: "See, edit, create and turn off skills.",
    terminal: "The terminal has no command for this. The skills are in skills/<name>/SKILL.md.",
  },
  {
    id: "wiki", path: ["Wiki"], words: "wiki article",
    about: "Read the wiki articles.",
    terminal: "The terminal has no command for this. Ask Aperio to show a wiki article.",
  },
  {
    id: "language", path: [TOP_BAR, "Language — pick on the map"], words: "language translate english german bulgarian",
    about: "The language of the app and of the answers.",
    terminal: "Type /lang <code>, for example /lang de.",
  },
  {
    id: "theme", path: [TOP_BAR, "Theme"], words: "theme dark light color look",
    about: "Light, dark, aurora or system colors.",
    terminal: "Change the colors in your terminal program.",
  },
].map(Object.freeze));

export const SECTION_PLACES = Object.freeze({ paths: "allowed-folders", github: "github-triage" });
export const LITE_HIDDEN_CATEGORIES = Object.freeze(["network", "advanced"]);
