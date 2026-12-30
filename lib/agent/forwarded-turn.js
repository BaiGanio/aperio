import { redactSecrets } from "../helpers/redactSecrets.js";
import { SYNTHETIC_USER } from "./tool-profiles.js";
import { withTurnContext } from "./user-turn.js";

const isAutoFetched = message =>
  message[SYNTHETIC_USER] && Array.isArray(message.content) && message.content.some(block => block.type === "tool_result");

export function findForwardedUserMsg(messages) {
  return [...messages].reverse().find(message => message.role === "user" && !isAutoFetched(message));
}

export function collectAutoFetchedContext(messages, userMsg) {
  const start = messages.indexOf(userMsg);
  if (start === -1) return "";
  const chunks = messages.slice(start + 1)
    .filter(message => message.role === "user" && Array.isArray(message.content))
    .flatMap(message => message.content)
    .filter(block => block.type === "tool_result" && typeof block.content === "string" && block.content.trim())
    .map(block => block.content);
  return redactSecrets(chunks.join("\n\n---\n\n"));
}

export function autoFetchedPreamble(context) {
  return context ? `Aperio already looked this up for you:\n\n${context}\n\n---\n\nNow answer this:\n\n` : "";
}

function historyLine({ role, content }) {
  const text = typeof content === "string"
    ? content
    : content?.filter?.(block => block.type === "text").map(block => block.text).join("\n") ?? "";
  return text.trim() ? `${role === "user" ? "User" : "Assistant"}: ${text.trim()}` : null;
}

const turnsBefore = (messages, userMsg) => messages.slice(0, Math.max(0, messages.indexOf(userMsg)));

function contextOf(turns) {
  const history = turns.map(withTurnContext).map(historyLine).filter(Boolean).join("\n\n");
  return history ? `## Conversation context\n${redactSecrets(history)}` : "";
}

export const earlierTurnsContext = (messages, userMsg) => contextOf(turnsBefore(messages, userMsg));

export function unseenTurnsContext(messages, userMsg, providerName) {
  const earlier = turnsBefore(messages, userMsg);
  const isAnswerBy = (message, own) => message.role === "assistant" && Boolean(message._provider) && (message._provider === providerName) === own;
  const unseen = earlier.slice(earlier.findLastIndex(message => isAnswerBy(message, true)) + 1);
  return unseen.some(message => isAnswerBy(message, false)) ? contextOf(unseen) : "";
}

export function tagLastAssistant(messages, provider) {
  const last = messages.at(-1);
  if (last?.role !== "assistant") return;
  last._model = provider.model;
  last._provider = provider.name;
}

export function rememberAnswer(messages, text) {
  if (text?.trim()) messages.push({ role: "assistant", content: [{ type: "text", text }] });
}
