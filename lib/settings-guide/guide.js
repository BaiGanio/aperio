import { CONFIG, isLite, isOn } from "../config.js";
import { configValueProblem } from "../config-resolver.js";
import { readSettingFields } from "../config-fields.js";
import { PROVIDER_KEY_VAR } from "../helpers/setupPending.js";
import { findPlace, judgeEntry, judgePlace, refuse, REFUSALS } from "./chat-changes.js";
import { LITE_HIDDEN_CATEGORIES, SCREEN_WORDS, SECTION_PLACES } from "./places.js";
import { findSettings } from "./search.js";

const HELP_LENGTH = 200;
const VISIBLE_TYPES = new Set(["select", "boolean", "number"]);
const KEY_IS_OPTIONAL = new Set(["codex"]);
const LOGIN_IN_URL = /:\/\/[^/]*@/;
const SOURCE_WORDS = { db: "saved in Config", env: "from .env", locked: "locked by the environment", default: "default" };

const arrow = (parts) => parts.join(" → ");
const cut = (text) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > HELP_LENGTH ? `${line.slice(0, HELP_LENGTH - 1)}…` : line;
};

const runningValue = (field) => String(process.env[field.key] ?? "").trim();

function waitsForRestart(field) {
  if (!field.needsRestart || field.source !== "db") return false;
  return field.secret ? runningValue(field) === "" : (runningValue(field) || field.default) !== field.value.trim();
}

function valueWord(field, value, isDefault) {
  if (!value) return field.type === "boolean" ? "off" : "not set";
  const shows = isDefault || (VISIBLE_TYPES.has(field.type) && !configValueProblem(field.key, value));
  return shows && !LOGIN_IN_URL.test(value) ? value : "set";
}

export function settingState(field) {
  if (waitsForRestart(field)) {
    if (field.secret) return "saved, but not in use yet: it works only after a restart of Aperio";
    const running = runningValue(field);
    return `${valueWord(field, running || field.default, !running)} (still in use). The saved new value is ${valueWord(field, field.value, false)}: it works only after a restart of Aperio`;
  }
  if (field.secret) return field.configured ? "set" : "not set";
  const word = valueWord(field, field.value, field.source === "default");
  return field.value ? `${word} (${SOURCE_WORDS[field.source]})` : word;
}

const liteStep = (hidden) => (hidden && isLite() ? [`If you do not see it, turn on ${arrow(["Settings", SCREEN_WORDS.liteSwitch])}.`] : []);

function envSteps(field) {
  return [`Write ${field.key}=<value> in the .env file in the Aperio folder.`, "Restart Aperio."];
}

function lockedSteps(field) {
  return [`${field.key} is locked by the environment. Change it where it is set (.env, shell, Docker or k8s).`, "Restart Aperio."];
}

function providerSteps(field, { provider, providerLocked }) {
  if (!field.provider || !provider || field.provider === provider) return [];
  return [providerLocked
    ? `This row shows only when the provider is ${field.provider}. The provider is locked by the environment too: set AI_PROVIDER=${field.provider} where it is set (.env, shell, Docker or k8s), not on the Config page.`
    : `First set Ai Provider to ${field.provider} on the same page. Then this row shows.`];
}

function webField(field, context) {
  const special = findPlace(SECTION_PLACES[field.section]);
  if (special) return { where: arrow(special.path), steps: liteStep(special.lite === false) };
  const where = arrow([SCREEN_WORDS.config, field.categoryTitle, field.label]);
  if (field.source === "locked") return { where, steps: [...providerSteps(field, context), ...lockedSteps(field)] };
  if (!field.editable) return { where: `.env file (${where} only shows it)`, steps: envSteps(field) };
  return {
    where,
    steps: [
      ...liteStep(LITE_HIDDEN_CATEGORIES.includes(field.category)),
      ...providerSteps(field, context),
      ...(field.advanced ? [`Click ${SCREEN_WORDS.advancedView} at the top of the page.`] : []),
      field.secret ? "Paste the key in this row." : "Change the value in this row.",
      `Click ${SCREEN_WORDS.save}.`,
      ...(field.needsRestart ? [`Click ${SCREEN_WORDS.restart}.`] : []),
    ],
  };
}

function terminalField(field) {
  const special = findPlace(SECTION_PLACES[field.section]);
  if (special?.id === "allowed-folders") return { where: "the browser app", steps: [special.terminal] };
  const steps = field.source === "locked" ? lockedSteps(field) : envSteps(field);
  return { where: ".env file in the Aperio folder", steps: [...steps, "Type /config to see the main values that are in use."] };
}

const whereToChange = (field, context) => (context.terminal ? terminalField(field) : webField(field, context));

export function settingsContext(fields, terminal = false) {
  const chosen = fields.find(({ key }) => key === "AI_PROVIDER");
  const provider = chosen.options.find((name) => name === chosen.value.trim().toLowerCase()) ?? "";
  return { provider, terminal, providerLocked: chosen.source === "locked" };
}

const explain = (verdict, where) => (verdict.allowed ? verdict : { ...verdict, message: REFUSALS[verdict.reason], where });

export function judgeTarget(target, { settings, terminal = false }) {
  const entry = CONFIG.find(({ key }) => key === target);
  if (entry) {
    const fields = readSettingFields(settings);
    const field = fields.find(({ key }) => key === target);
    return explain(judgeEntry(entry), whereToChange(field, settingsContext(fields, terminal)).where);
  }
  const place = findPlace(target);
  if (place) return explain(judgePlace(place, terminal), terminal ? place.terminal : arrow(place.path));
  return explain(refuse("unknown"), null);
}

const proposeLine = (verdict, name) => (verdict.allowed
  ? [`   Change it from the chat: only when the user asks for the change, call propose_setting with setting "${name}" (load it with tool_search).`]
  : []);

function renderField(field, context) {
  const { where, steps } = whereToChange(field, context);
  return [
    `${field.label} (${field.key})`,
    `   Where: ${where}`,
    `   Now: ${settingState(field)}`,
    ...(field.source === "locked" ? [] : proposeLine(judgeEntry(field), field.key)),
    ...(steps.length ? [`   Steps: ${steps.join(" ")}`] : []),
    ...(field.options ? [`   Allowed values: ${field.options.join(", ")}`] : []),
    ...(field.help ? [`   About: ${cut(field.help)}`] : []),
  ].join("\n");
}

const switchState = ({ key, normal }, settings) => (isOn(settings[key] ?? normal) ? "on" : "off");

function renderPlace(place, { terminal, settings }) {
  return [
    place.path.at(-1),
    `   Where: ${terminal ? place.terminal : arrow(place.path)}`,
    ...(place.saved && !terminal ? [`   Now: ${switchState(place.saved, settings)}`] : []),
    ...(terminal ? [] : liteStep(place.lite === false).map((step) => `   Steps: ${step}`)),
    ...proposeLine(judgePlace(place, terminal), place.id),
    `   About: ${place.about}`,
  ].join("\n");
}

export function missingKey(fields, provider) {
  if (KEY_IS_OPTIONAL.has(provider)) return null;
  const field = fields.find(({ key }) => key === PROVIDER_KEY_VAR[provider]);
  return field && !field.configured ? field : null;
}

function providerLine(fields, provider) {
  if (!provider) return "No AI provider is chosen.";
  const missing = missingKey(fields, provider);
  return missing
    ? `AI provider: ${provider}. Its key is missing: ${missing.key} is not set.`
    : `AI provider: ${provider}.${PROVIDER_KEY_VAR[provider] && !KEY_IS_OPTIONAL.has(provider) ? " Its key is set." : " It needs no API key here."}`;
}

const NO_KEYS_IN_CHAT = "Never ask the user for a key in the chat. The user enters it in the place above.";
const NO_MATCH = "No setting matches. Do not guess. Try other English words, for example: API key, model, language, allowed folders.";

export function guideSettings({ query, settings, terminal = false }) {
  const fields = readSettingFields(settings);
  const context = settingsContext(fields, terminal);
  const { provider } = context;
  const found = findSettings(query, fields, { provider });
  if (!found.length) return `${NO_MATCH}\n${providerLine(fields, provider)}`;
  const blocks = found.map(({ field, place }, index) =>
    `${index + 1}. ${field ? renderField(field, context) : renderPlace(place, { ...context, settings })}`);
  return [providerLine(fields, provider), ...blocks, NO_KEYS_IN_CHAT].join("\n\n");
}
