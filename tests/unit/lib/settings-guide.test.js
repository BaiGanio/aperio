import "#require-box";
import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { CONFIG, UI_CATEGORIES } from "../../../lib/config.js";
import { LIVE_KEYS, configSettingKey } from "../../../lib/config-resolver.js";
import { readSettingFields } from "../../../lib/config-fields.js";
import { guideSettings } from "../../../lib/settings-guide/guide.js";
import { findSettings, MAX_RESULTS } from "../../../lib/settings-guide/search.js";
import { SCREEN_PLACES, SCREEN_WORDS, SECTION_PLACES, TOP_BAR } from "../../../lib/settings-guide/places.js";

const readText = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const SECRETS = CONFIG.filter(({ type }) => type === "secret").map(({ key }) => key);

let savedEnv;
beforeEach(() => {
  savedEnv = { ...process.env };
  for (const { key } of CONFIG) delete process.env[key];
});
afterEach(() => { process.env = savedEnv; });

const ask = (query, settings = {}, terminal = false) => guideSettings({ query, settings, terminal });
const first = (query, provider = "") => {
  const [top] = findSettings(query, readSettingFields({}), { provider });
  return top?.place?.id ?? top?.field?.key;
};

describe("T-A3 finding a setting", () => {
  test("the right setting is first", () => {
    assert.match(first("API key"), /_API_KEY$/);
    assert.equal(first("where do I put my API key?", "deepseek"), "DEEPSEEK_API_KEY");
    assert.equal(first("deepseek"), "DEEPSEEK_API_KEY");
    assert.equal(first("change model"), "model");
    assert.equal(first("allowed folders"), "allowed-folders");
  });

  test("a place on the page hides the raw setting behind it", () => {
    for (const [query, id, hidden] of [
      ["database connection", "database-connections", ["DB_CONNECTIONS", "DATABASE_URL"]],
      ["allowed folders", "allowed-folders", ["APERIO_ALLOWED_PATHS"]],
    ]) {
      const found = findSettings(query, readSettingFields({}));
      assert.equal(found[0].place?.id, id);
      for (const { field } of found) assert.ok(!hidden.includes(field?.key), `${query}: ${field?.key}`);
    }
    assert.equal(first("DB_CONNECTIONS"), "DB_CONNECTIONS");
  });

  test("a hidden reasoning bubble is explained with its switch", () => {
    for (const query of ["reasoning bubble", "show thinking"]) assert.equal(first(query, "llamacpp"), "show-thinking", query);
    assert.match(ask("reasoning bubble"), /Top bar → thinking → Show thinking\n {3}Now: on/);
    assert.match(ask("reasoning bubble", { "aperio-reasoning": "false" }), /Now: off/);
    assert.match(ask("voice", { "aperio-tts": "true" }), /Now: on/);
    assert.match(ask("reasoning bubble", {}, true), /Type \/reasoning/);
  });

  test("the path text is exact", () => {
    const text = ask("DEEPSEEK_API_KEY", { [configSettingKey("AI_PROVIDER")]: "deepseek" });
    assert.match(text, /Where: Config → Provider & Models → Deepseek Api Key\n/);
    assert.match(ask("allowed folders"), /Where: Config → Allowed folders\n/);
    assert.match(ask("change model"), /Where: Settings → AI model\n/);
  });

  test("typing errors and other languages still find it", () => {
    assert.equal(first("deepsek"), "DEEPSEEK_API_KEY");
    assert.equal(first("alowed foldrs"), "allowed-folders");
    assert.match(first("Къде да сложа API ключ?"), /_API_KEY$/);
    assert.match(first("Wo kommt mein API-Schlüssel hin?"), /_API_KEY$/);
    assert.equal(first("разрешени папки"), "allowed-folders");
    assert.equal(first("Sprache"), "language");
  });

  test("an exact key gives one result", () => {
    for (const { key } of CONFIG) {
      const found = findSettings(key, readSettingFields({}));
      assert.deepEqual(found.filter(({ field }) => field).map(({ field }) => field.key), [key]);
      assert.deepEqual(found.filter(({ place }) => place).map(({ place }) => place.id), key === "LLAMACPP_THINKING" ? ["show-thinking"] : []);
    }
  });

  test("an unknown key is not guessed", () => {
    assert.match(ask("DEEPSEEK_SUPER_KEY"), /No setting matches/);
    assert.match(ask("zzzzqqqq"), /No setting matches/);
  });

  test("the answer stays small", () => {
    assert.equal(findSettings("timeout model key number", readSettingFields({})).length, MAX_RESULTS);
    for (const { key } of CONFIG) assert.ok(ask(key).length < 1500, key);
    assert.ok(ask("timeout model key number").length < 5000);
  });

  test("a row that the page hides says how to show it", () => {
    const text = ask("DEEPSEEK_API_KEY", { [configSettingKey("AI_PROVIDER")]: "llamacpp" });
    assert.match(text, /First set Ai Provider to deepseek/);
    assert.match(ask("TAVILY_API_KEY"), /Click Advanced/);
  });

  test("a locked provider is not changed on the Config page", () => {
    process.env.APERIO_CONFIG_PRECEDENCE = "env";
    process.env.AI_PROVIDER = "llamacpp";
    for (const value of [undefined, "fake-value"]) {
      if (value) process.env.DEEPSEEK_API_KEY = value;
      const text = ask("DEEPSEEK_API_KEY");
      assert.match(text, /set AI_PROVIDER=deepseek where it is set/);
      assert.doesNotMatch(text, /First set Ai Provider/);
    }
  });

  test("the lite profile says how to show a hidden place", () => {
    assert.doesNotMatch(ask("allowed folders"), /Advanced mode/);
    process.env.APERIO_LITE = "on";
    assert.match(ask("allowed folders"), /turn on Settings → Advanced mode/);
  });

  test("a setting that only .env can change says so", () => {
    assert.match(ask("PORT"), /Write PORT=<value> in the \.env file/);
  });
});

describe("T-A4 the screen map", () => {
  const english = JSON.parse(readText("public/locales/en.json"));
  const page = readText("public/index.html")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/data-i18n="([^"]+)"([^>]*)>[^<]*</g, (match, key, rest) => (english[key] ? `${rest}>${english[key]}<` : match))
    .replace(/data-i18n-attr-title="([^"]+)"([^>]*?)title="[^"]*"/g, (match, key, rest) => (english[key] ? `${rest}title="${english[key]}"` : match));
  const overlay = readText("public/scripts/settings-overlay.js");
  const shown = new Set([...page.matchAll(/>([^<>]+)</g), ...page.matchAll(/\btitle="([^"]+)"/g)].map(([, text]) => text.trim()));
  const sidebar = new Set([...page.matchAll(/class="sidebar-nav-label"[^>]*>([^<]+)</g)].map(([, text]) => text.trim()));

  test("every name in the map is on the page", () => {
    for (const { id, path } of SCREEN_PLACES) {
      if (path[0] !== TOP_BAR) assert.ok(sidebar.has(path[0]), `${id}: no sidebar button "${path[0]}"`);
      for (const name of path.slice(1)) assert.ok(shown.has(name), `${id}: "${name}" is not on the page`);
    }
  });

  test("the words for buttons are on the page", () => {
    assert.equal(SCREEN_WORDS.config, english.stov_nav_label);
    assert.equal(SCREEN_WORDS.advancedView, english.stov_mode_advanced);
    assert.equal(SCREEN_WORDS.save, english.stov_save);
    assert.equal(SCREEN_WORDS.restart, english.stov_restart_now);
    assert.ok(shown.has(SCREEN_WORDS.liteSwitch));
    for (const { id, title } of UI_CATEGORIES) assert.equal(title, english[`stov_cat_${id}`]);
  });

  test("the sections with their own panel are the ones that Config hides", () => {
    const hidden = overlay.match(/HIDDEN_SECTIONS = new Set\(\[([^\]]+)\]/)[1].match(/\w+/g);
    assert.deepEqual(Object.keys(SECTION_PLACES).sort(), hidden.sort());
    for (const id of Object.values(SECTION_PLACES)) assert.ok(SCREEN_PLACES.some((place) => place.id === id));
  });

  test("the lite profile hides the places that the map marks", () => {
    for (const { id, path, lite } of SCREEN_PLACES.filter(({ path }) => path.length === 1)) {
      const button = page.match(new RegExp(`<button id="\\w+" class="([^"]*)"(?:(?!</button>)[\\s\\S])*?sidebar-nav-label"[^>]*>${path[0]}<`));
      assert.equal(button[1].includes("lite-hide"), lite === false, id);
    }
  });
});

describe("T-A5 the state has no secrets", () => {
  const fake = (key) => createHash("sha256").update(key).digest("hex");
  const noLeak = (text, key) => {
    const value = fake(key);
    for (let at = 0; at + 8 <= value.length; at += 4) assert.ok(!text.includes(value.slice(at, at + 8)), `${key} leaks`);
  };
  const inEnv = (keys) => { for (const key of keys) process.env[key] = fake(key); };
  const inDatabase = (keys) => Object.fromEntries(keys.map((key) => [configSettingKey(key), fake(key)]));

  for (const [name, prepare] of [
    [".env", (keys) => { inEnv(keys); return {}; }],
    ["the database", inDatabase],
    ["both", (keys) => { inEnv(keys); return inDatabase(keys); }],
  ]) {
    test(`a secret from ${name} is only "set"`, () => {
      const tier1 = SECRETS.filter((key) => CONFIG.find((entry) => entry.key === key).tier === 1);
      const settings = prepare(name === ".env" ? SECRETS : tier1);
      for (const key of name === ".env" ? SECRETS : tier1) {
        for (const terminal of [false, true]) {
          const text = ask(key, settings, terminal);
          assert.match(text, name === "the database" && !(key in LIVE_KEYS) ? /Now: saved, but not in use yet: it works only after a restart of Aperio\n/ : /Now: set\n/, key);
          noLeak(text, key);
        }
      }
      const all = ask("key token secret password", settings);
      for (const key of SECRETS) noLeak(all, key);
    });
  }

  test("a saved value that does not run yet says so", () => {
    const saved = { [configSettingKey("APERIO_DOCGRAPH")]: "on" };
    assert.match(ask("APERIO_DOCGRAPH", saved), /Now: off \(still in use\)\. The saved new value is on: it works only after a restart/);
    assert.match(ask("APERIO_AUTO_RECALL", { [configSettingKey("APERIO_AUTO_RECALL")]: "off" }), /Now: on \(still in use\)\. The saved new value is off: it works only after a restart/);
    assert.doesNotMatch(ask("APERIO_AUTO_RECALL", { [configSettingKey("APERIO_AUTO_RECALL")]: "on" }), /Now: .*restart/);
    process.env.APERIO_DOCGRAPH = "on";
    assert.doesNotMatch(ask("APERIO_DOCGRAPH", saved), /Now: .*restart/);
    assert.doesNotMatch(ask("LLAMACPP_THINKING", { [configSettingKey("LLAMACPP_THINKING")]: "off" }), /Now: .*restart/);
  });

  test("free text is never shown, it can hold a password", () => {
    for (const { key, type } of CONFIG) {
      if (type === "secret") continue;
      process.env[key] = "postgres://user:hunter2hunter2@host/db";
      assert.doesNotMatch(ask(key), /hunter2/, key);
      delete process.env[key];
    }
  });

  test("a default address with a password in it is not shown", () => {
    for (const { key } of CONFIG) assert.doesNotMatch(ask(key).split("\n   About:")[0], /:\/\/[^/\s]*@/, key);
  });

  test("a missing key for the chosen provider is named", () => {
    const chosen = { [configSettingKey("AI_PROVIDER")]: "deepseek" };
    assert.match(ask("API key", chosen), /AI provider: deepseek\. Its key is missing: DEEPSEEK_API_KEY is not set/);
    assert.match(ask("API key", { ...chosen, [configSettingKey("DEEPSEEK_API_KEY")]: "x" }), /Its key is set/);
  });

  test("a local provider needs no key", () => {
    assert.match(ask("API key", { [configSettingKey("AI_PROVIDER")]: "llamacpp" }), /llamacpp\. It needs no API key/);
    assert.doesNotMatch(ask("API key", { [configSettingKey("AI_PROVIDER")]: "codex" }), /missing/);
  });

  test("every answer with results says: no keys in the chat", () => {
    for (const query of ["API key", "change model"]) assert.match(ask(query), /Never ask the user for a key in the chat/);
  });
});

describe("T-A6 the terminal", () => {
  test("the steps fit the terminal", () => {
    const text = ask("DEEPSEEK_API_KEY", {}, true);
    assert.match(text, /Write DEEPSEEK_API_KEY=<value> in the \.env file/);
    assert.match(text, /\/config/);
  });

  test("no terminal answer says click or names a page button", () => {
    for (const { key } of CONFIG) assert.doesNotMatch(ask(key, {}, true), /\bclick\b|Config →/i, key);
    for (const { id, path, words } of SCREEN_PLACES) {
      assert.doesNotMatch(ask(`${path.at(-1)} ${words}`, {}, true), /\bclick\b|Config →|Settings →/i, id);
    }
  });
});
