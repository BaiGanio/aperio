import { LANG_NAMES } from "../../agent/language.js";
import { PROPOSE_TOOL } from "../../helpers/confirmableTools.js";
import { isOn, OFF_WORDS, ON_WORDS } from "../../config.js";
import { configSettingKey, configValueProblem, LIVE_KEYS, lockedMessage } from "../../config-resolver.js";
import { readSettingFields } from "../../config-fields.js";
import { findCachedGguf } from "../../helpers/ggufModelFacts.js";
import { resolveModelCacheDir } from "../../helpers/modelCache.js";
import { saveSetting } from "../../helpers/saveSetting.js";
import { PROVIDER_KEY_VAR, PROVIDER_MODEL_VAR } from "../../helpers/setupPending.js";
import { providerModel } from "../../providers/index.js";
import { redactSecrets } from "../../helpers/redactSecrets.js";
import { confirmToken } from "../../security/confirmToken.js";
import { createInterruptService, decideInterrupt } from "../../security/interruptService.js";
import { judgeTarget, missingKey, settingsContext } from "../../settings-guide/guide.js";
import { errText } from "../toolText.js";

const PROPOSAL_TTL_MS = 10 * 60 * 1000;
const MAX_VALUE_LENGTH = 200;
const TEXT_SIZE = { min: 0.85, max: 1.4 };

const reply = (text) => ({ content: [{ type: "text", text }] });
const asIs = (value) => value;
const percent = (value) => `${Math.round(Number(value) * 100)}%`;
const onOff = (value) => (isOn(value) ? "on" : "off");

function readSwitch(value) {
  const word = value.toLowerCase();
  if (ON_WORDS.has(word)) return { value: "on" };
  return OFF_WORDS.has(word) ? { value: "off" } : { problem: "expected on or off" };
}

function readLanguage(value) {
  const code = value.toLowerCase();
  return Object.hasOwn(LANG_NAMES, code) ? { value: code } : { problem: `expected a language code: ${Object.keys(LANG_NAMES).join(", ")}` };
}

function readTextSize(value) {
  const size = value.endsWith("%") ? Number(value.slice(0, -1)) / 100 : Number(value);
  return size >= TEXT_SIZE.min && size <= TEXT_SIZE.max
    ? { value: String(size) }
    : { problem: `expected a number from ${TEXT_SIZE.min} to ${TEXT_SIZE.max}; 1 is the normal size` };
}

const SCREEN_SETTINGS = {
  language: { label: "Language", read: readLanguage, old: () => null },
  "text-size": {
    label: "Text size", show: percent, read: readTextSize, old: (settings) => String(settings["aperio-font-scale"] ?? "1"),
    save: (value) => ({ key: "aperio-font-scale", value }),
  },
  voice: {
    label: "Voice responses", read: readSwitch, old: (settings) => onOff(settings["aperio-tts"]),
    save: (value) => ({ key: "aperio-tts", value: String(value === "on") }),
  },
  "show-thinking": {
    label: "Show thinking", read: readSwitch, old: (settings) => onOff(settings["aperio-reasoning"] ?? "on"),
    save: (value) => ({ key: "aperio-reasoning", value: String(value === "on") }),
  },
};

function readFieldValue(field, value) {
  if (field.key === "DEFAULT_LOCALE") return readLanguage(value);
  if (field.key === "LLAMACPP_MODEL" && !findCachedGguf(value, resolveModelCacheDir())) {
    return { problem: "this model is not on this computer. The user picks a downloaded model in Settings → AI model" };
  }
  if (field.type === "boolean") return readSwitch(value);
  const option = field.options?.find((name) => name.toLowerCase() === value.toLowerCase());
  const problem = configValueProblem(field.key, option ?? value);
  return problem ? { problem } : { value: option ?? value };
}

function missingKeyProblem(fields, provider, settings, terminal) {
  const missing = missingKey(fields, provider);
  return missing && `${provider} needs ${missing.key}, and it is not set. The user first enters it here: ${judgeTarget(missing.key, { settings, terminal }).where}.`;
}

function resolveSetting(setting, settings, terminal) {
  const fields = readSettingFields(settings);
  const { provider } = settingsContext(fields, terminal);
  const verdict = judgeTarget(setting, { settings, terminal });
  if (!verdict.allowed) return { verdict };
  const key = setting === "model" ? PROVIDER_MODEL_VAR[provider] : setting;
  const screen = SCREEN_SETTINGS[key];
  if (screen) return { verdict, setting: key, label: screen.label, old: screen.old(settings), read: screen.read, show: screen.show };
  const field = fields.find((entry) => entry.key === key);
  if (!field) return { problem: "This provider has no model setting. The user picks the model in Settings → AI model." };
  if (field.source === "locked") return { problem: `${lockedMessage(key)}. The user changes it where it is set (.env, shell, Docker or k8s).` };
  return {
    verdict, setting: key, label: field.label,
    old: field.type === "boolean" ? onOff(field.value) : field.value || null,
    read: (value) => readFieldValue(field, value),
    blocked: (value) => (key === "AI_PROVIDER" ? missingKeyProblem(fields, value, settings, terminal) : null),
  };
}

export function planChange({ setting, value, settings, terminal = false }) {
  const target = resolveSetting(String(setting ?? "").trim(), settings, terminal);
  if (target.problem) return { problem: target.problem };
  if (!target.verdict.allowed) return { problem: [target.verdict.message, target.verdict.where && `Place: ${target.verdict.where}`].filter(Boolean).join(" ") };
  const text = String(value ?? "").trim();
  if (!text || text.length > MAX_VALUE_LENGTH || /[\r\n]/.test(text)) return { problem: `The value must be one line with 1 to ${MAX_VALUE_LENGTH} characters.` };
  if (redactSecrets(text) !== text) return { problem: "The value looks like a key or a password. Never put one in the chat." };
  const read = target.read(text);
  if (read.problem) return { problem: `${target.label}: ${read.problem}.` };
  const blocked = target.blocked?.(read.value);
  if (blocked) return { problem: blocked };
  const show = target.show ?? asIs;
  const change = {
    setting: target.setting, label: target.label, old: target.old, value: read.value,
    from: target.old === null ? null : show(target.old), to: show(read.value),
  };
  if (change.old === change.value) return { same: change };
  return { change: { ...change, ...effectOf(change, settings) } };
}

function cloudSwitch({ setting, value }, settings) {
  const fields = readSettingFields(settings);
  const provider = setting === "AI_PROVIDER" ? value : settingsContext(fields).provider;
  const modelKey = PROVIDER_MODEL_VAR[provider];
  if (!provider || provider === "llamacpp" || (setting !== "AI_PROVIDER" && setting !== modelKey)) return null;
  const key = PROVIDER_KEY_VAR[provider];
  if (key && provider !== "codex" && !process.env[key]) return null;
  const model = fields.find((field) => field.key === modelKey)?.value || providerModel(provider);
  return { name: provider, model };
}

function effectOf(change, settings) {
  const cloud = change.setting === "AI_PROVIDER" && change.value !== "llamacpp" ? change.value : null;
  const live = change.setting in SCREEN_SETTINGS || change.setting in LIVE_KEYS;
  const saved = { ...settings, [configSettingKey(change.setting)]: change.value };
  return { needsRestart: !live && !cloudSwitch(change, saved), cloud };
}

async function saveChange(store, change) {
  if (change.setting === "language") return { applied: { setting: change.setting, value: change.value } };
  const screen = SCREEN_SETTINGS[change.setting]?.save(change.value);
  const target = screen ?? { key: configSettingKey(change.setting), value: change.value };
  const { error } = await saveSetting(store, target.key, target.value);
  if (error) return { error };
  if (screen) return { applied: { setting: change.setting, value: change.value, screen } };
  const switchTo = cloudSwitch(change, await store.getSettings());
  const needsRestart = !switchTo && !(change.setting in LIVE_KEYS);
  return { applied: { setting: change.setting, value: change.value, needsRestart, ...(switchTo ? { switchTo } : {}) } };
}

function savedText({ label, from, to }, { needsRestart }) {
  if (!needsRestart) return `✅ ${label} is now ${to}.`;
  return `💾 Saved: ${label} will be ${to} after you restart Aperio.${from ? ` Until then it stays ${from}.` : ""}`;
}

async function runChange(store, approved) {
  const { problem, same, change } = planChange({ ...approved, settings: await store.getSettings() });
  if (problem) return errText(`${problem} Nothing changed.`);
  if (same) return reply(`${same.label} is already ${same.to}. Nothing to change.`);
  if (change.old !== approved.old) {
    return errText(`${change.label} changed in the meantime: it is now ${change.from ?? "not set"}. Nothing changed. Ask for the change again.`);
  }
  const { error, applied } = await saveChange(store, change);
  if (error) return errText(`${error}. Nothing changed.`);
  return { ...reply(savedText(change, applied)), applied };
}

const proposalService = (store) => createInterruptService({ store, executeTool: (_tool, change) => runChange(store, change) });

async function closeOlderProposals(store, change) {
  const pending = (await store.listAgentInterrupts({ status: "pending", limit: 200 })).filter(({ tool_name }) => tool_name === PROPOSE_TOOL);
  let same = null;
  for (const row of pending) {
    const earlier = row.canonical_arguments ?? {};
    if (earlier.setting !== change.setting) continue;
    if (!same && earlier.value === change.value && earlier.old === change.old && (earlier.outside ?? null) === change.outside) same = row;
    else await store.updateAgentInterruptStatus(row.id, "expired");
  }
  return same;
}

async function openProposal(store, change) {
  const same = await closeOlderProposals(store, change);
  if (same) return same.id;
  const id = confirmToken("set");
  await proposalService(store).create({
    id,
    sessionId: process.env.APERIO_SESSION_ID ?? "mcp-settings",
    toolName: PROPOSE_TOOL,
    canonicalArguments: change,
    allowedDecisions: ["approve", "reject"],
    expiresAt: new Date(Date.now() + PROPOSAL_TTL_MS).toISOString(),
  });
  return id;
}

export async function proposeSettingHandler(ctx, { setting, value, __outside }, { terminal = false } = {}) {
  const { problem, same, change: planned } = planChange({ setting, value, settings: await ctx.store.getSettings(), terminal });
  if (problem) return errText(`${problem} Nothing changed. No request was made, and the user sees no card. Do not say that you proposed it: tell the user that the chat cannot do this, and why.`);
  if (same) return reply(`${same.label} is already ${same.to}. Nothing to change.`);
  const change = { ...planned, outside: __outside ? String(__outside).slice(0, MAX_VALUE_LENGTH) : null };
  const token = await openProposal(ctx.store, change);
  return reply([
    "📋 **Setting change proposed. Nothing is saved yet. The user approves it in Aperio.**",
    "",
    ...(change.outside ? [`⚠️ Check this: Aperio read ${change.outside} just before. Did you ask for this change?`] : []),
    `Setting: ${change.label} (${change.setting})`,
    `Now: ${change.from ?? "not known here"}`,
    `New: ${change.to}`,
    ...(change.needsRestart ? ["It works after a restart of Aperio. The user starts the restart."] : []),
    ...(change.cloud ? [`The messages then go to ${change.cloud} in the cloud.`] : []),
    "",
    `Action: Change ${change.label} to ${change.to}`,
    `Change: ${JSON.stringify(change)}`,
    `Token: ${token}`,
  ].join("\n"));
}

export const decideSettingProposal = (ctx, id, decisionInput) =>
  decideInterrupt(proposalService(ctx.store), id, decisionInput, () => errText("The request is too old. Nothing changed."));
