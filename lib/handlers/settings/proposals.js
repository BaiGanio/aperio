import { LANG_NAMES } from "../../agent/language.js";
import { isOn, OFF_WORDS, ON_WORDS } from "../../config.js";
import { configSettingKey, configValueProblem, lockedMessage } from "../../config-resolver.js";
import { readSettingFields } from "../../config-fields.js";
import { PROVIDER_MODEL_VAR } from "../../helpers/setupPending.js";
import { redactSecrets } from "../../helpers/redactSecrets.js";
import { confirmToken } from "../../security/confirmToken.js";
import { createInterruptService, decideInterrupt } from "../../security/interruptService.js";
import { judgeTarget, settingsContext } from "../../settings-guide/guide.js";
import { errText } from "../toolText.js";

export const PROPOSE_TOOL = "propose_setting";
const PROPOSAL_TTL_MS = 10 * 60 * 1000;
const MAX_VALUE_LENGTH = 200;
const TEXT_SIZE = { min: 0.85, max: 1.4 };

const reply = (text) => ({ content: [{ type: "text", text }] });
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
  "text-size": { label: "Text size", read: readTextSize, old: (settings) => String(settings["aperio-font-scale"] ?? "1") },
  voice: { label: "Voice responses", read: readSwitch, old: (settings) => onOff(settings["aperio-tts"]) },
};

function readFieldValue(field, value) {
  if (field.key === "DEFAULT_LOCALE") return readLanguage(value);
  if (field.type === "boolean") return readSwitch(value);
  const option = field.options?.find((name) => name.toLowerCase() === value.toLowerCase());
  const problem = configValueProblem(field.key, option ?? value);
  return problem ? { problem } : { value: option ?? value };
}

function resolveSetting(setting, settings, terminal) {
  const fields = readSettingFields(settings);
  const { provider } = settingsContext(fields, terminal);
  const verdict = judgeTarget(setting, { settings, terminal });
  if (!verdict.allowed) return { verdict };
  const key = setting === "model" ? PROVIDER_MODEL_VAR[provider] : setting;
  const screen = SCREEN_SETTINGS[key];
  if (screen) return { verdict, setting: key, label: screen.label, old: screen.old(settings), read: screen.read };
  const field = fields.find((entry) => entry.key === key);
  if (!field) return { problem: "This provider has no model setting. The user picks the model in Settings → AI model." };
  const savedHere = settings[configSettingKey(key)] != null && String(settings[configSettingKey(key)]) === field.value;
  if (field.source === "locked" && !savedHere) return { problem: `${lockedMessage(key)}. The user changes it where it is set (.env, shell, Docker or k8s).` };
  return {
    verdict, setting: key, label: field.label,
    old: field.type === "boolean" ? onOff(field.value) : field.value || null,
    read: (value) => readFieldValue(field, value),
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
  const change = { setting: target.setting, label: target.label, old: target.old, value: read.value };
  return change.old === change.value ? { same: change } : { change };
}

const proposalService = (store) => createInterruptService({
  store,
  executeTool: async () => errText("Aperio cannot save a setting from the chat yet. Nothing changed."),
});

async function closeOlderProposals(store, change) {
  const pending = (await store.listAgentInterrupts({ status: "pending", limit: 200 })).filter(({ tool_name }) => tool_name === PROPOSE_TOOL);
  let same = null;
  for (const row of pending) {
    const earlier = row.canonical_arguments ?? {};
    if (earlier.setting !== change.setting) continue;
    if (!same && earlier.value === change.value && earlier.old === change.old) same = row;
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

export async function proposeSettingHandler(ctx, { setting, value }, { terminal = false } = {}) {
  const { problem, same, change } = planChange({ setting, value, settings: await ctx.store.getSettings(), terminal });
  if (problem) return errText(`${problem} Nothing changed.`);
  if (same) return reply(`${same.label} is already ${same.value}. Nothing to change.`);
  const token = await openProposal(ctx.store, change);
  return reply([
    "📋 **Setting change proposed. Nothing is saved yet. The user approves it in Aperio.**",
    "",
    `Setting: ${change.label} (${change.setting})`,
    `Now: ${change.old ?? "not known here"}`,
    `New: ${change.value}`,
    "",
    `Action: Change ${change.label} to ${change.value}`,
    `Token: ${token}`,
  ].join("\n"));
}

export const decideSettingProposal = (ctx, id, decisionInput) =>
  decideInterrupt(proposalService(ctx.store), id, decisionInput, () => errText("The request is too old. Nothing changed."));
