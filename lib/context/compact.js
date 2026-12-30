import { appendTurnContext, CONTEXT_SUMMARY } from "../agent/user-turn.js";
import { buildHistoryText, buildSummaryPrompt } from "../emitters/handlers/ws/helpers.js";
import { capToolResult } from "./trim.js";

const SUMMARY_NOTE =
  "Summary of the earlier messages in this conversation. The full messages are saved, and matching parts are added when they help:";

export async function summarizeTurns(turns, { ask, maxInputTokens, maxSummaryTokens, scale = 1 }) {
  const previous = turns.map(turn => turn[CONTEXT_SUMMARY]).filter(Boolean).map(text => `Earlier summary:\n${text}`);
  const history = capToolResult([...previous, buildHistoryText(turns)].join("\n\n"), maxInputTokens);
  const summary = String(await ask(buildSummaryPrompt(history)) ?? "").trim();
  if (!summary) throw new Error("the model gave no summary");
  return capToolResult(summary, maxSummaryTokens, scale);
}

export function attachSummary(message, summary) {
  message[CONTEXT_SUMMARY] = summary;
  appendTurnContext(message, [`${SUMMARY_NOTE}\n\n${summary}`]);
}
