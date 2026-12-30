import { updateSessionModel } from "../../../helpers/sessions.js";
import { needsHistoryChoice, normalizeMessages } from "./helpers.js";

const HISTORY_CHOICES = new Set(["new", "keep"]);
const isModel = (provider, { name, model }) => provider.name === name && provider.model === model;

export function askHistoryChoice({ provider: name, model, history }, { agent, messages, send, chatModel = agent.provider }) {
  if (HISTORY_CHOICES.has(history) || !needsHistoryChoice(messages, chatModel.name, name)) return false;
  send("switch_needs_choice", { provider: name, model, current: { name: chatModel.name, model: chatModel.model } });
  return true;
}

export async function handleSwitchModel(data, deps) {
  if (askHistoryChoice(data, deps)) return false;
  const { provider: name, model, history } = data;
  const { agent, messages, sessionId, startNewChat } = deps;
  const chatModel = { ...(deps.chatModel ?? agent.provider) };
  const alreadySwitched = isModel(agent.provider, { name, model }) && !isModel(chatModel, { name, model });
  if (!alreadySwitched) agent.setProvider({ name, model });
  if (history === "new") {
    await startNewChat();
  } else {
    if (chatModel.name !== name) normalizeMessages(messages);
    updateSessionModel(sessionId, { model: agent.provider.model, provider: agent.provider.name });
  }
  return true;
}
