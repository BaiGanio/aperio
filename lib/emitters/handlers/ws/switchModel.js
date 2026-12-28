import { updateSessionModel } from "../../../helpers/sessions.js";
import { needsHistoryChoice, normalizeMessages } from "./helpers.js";

const HISTORY_CHOICES = new Set(["new", "keep"]);

export async function handleSwitchModel({ provider: name, model, history }, { agent, messages, sessionId, send, startNewChat }) {
  const current = { name: agent.provider.name, model: agent.provider.model };
  if (!HISTORY_CHOICES.has(history) && needsHistoryChoice(messages, current.name, name)) {
    send("switch_needs_choice", { provider: name, model, current });
    return false;
  }
  agent.setProvider({ name, model });
  if (history === "new") {
    await startNewChat();
  } else {
    if (current.name !== name) normalizeMessages(messages);
    updateSessionModel(sessionId, { model: agent.provider.model, provider: agent.provider.name });
  }
  return true;
}
