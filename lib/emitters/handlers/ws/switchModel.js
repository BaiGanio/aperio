import { updateSessionModel } from "../../../helpers/sessions.js";
import { needsHistoryChoice, normalizeMessages } from "./helpers.js";

const HISTORY_CHOICES = new Set(["new", "keep"]);

export function askHistoryChoice({ provider: name, model, history }, { agent, messages, send }) {
  const current = { name: agent.provider.name, model: agent.provider.model };
  if (HISTORY_CHOICES.has(history) || !needsHistoryChoice(messages, current.name, name)) return false;
  send("switch_needs_choice", { provider: name, model, current });
  return true;
}

export async function handleSwitchModel(data, deps) {
  if (askHistoryChoice(data, deps)) return false;
  const { provider: name, model, history } = data;
  const { agent, messages, sessionId, startNewChat } = deps;
  const current = { name: agent.provider.name };
  agent.setProvider({ name, model });
  if (history === "new") {
    await startNewChat();
  } else {
    if (current.name !== name) normalizeMessages(messages);
    updateSessionModel(sessionId, { model: agent.provider.model, provider: agent.provider.name });
  }
  return true;
}
