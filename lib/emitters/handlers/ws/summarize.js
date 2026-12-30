import logger from "../../../helpers/logger.js";
import { appendSummary, compactHistory } from "../../../helpers/sessions.js";
import { generateEmbedding } from "../../../helpers/embeddings.js";
import { buildHistoryText, buildSummaryPrompt, rememberSummary } from "./helpers.js";
import { sendMemories } from "./memories.js";
import { keepsProviderSession } from "../../../agent/provider-session.js";

export async function handleSummarize({
  messages, ragStore, runAgentLoop, currentLang, sessionId, docSessionId, providerSessionSourceId,
  provider, resetProviderSession, callTool, clearDocSessionCache, emitter, send, sessionLogger,
  firstMessageSynthetic = false, setFirstMessageSynthetic, msgAttachments = null, offerSummary,
} = {}) {
  if (messages.length < 3) {
    send("context_summarized", { ok: false, reason: "Not enough history to summarize." });
    return;
  }

  send("thinking");

  const history = buildHistoryText(messages);

  const ragIndexPromise = ragStore.index(firstMessageSynthetic ? messages.slice(1) : messages, generateEmbedding).catch(err =>
    logger.warn("[ws] ragStore.index failed:", err.message)
  );

  const summaryMessages = [{ role: "user", content: buildSummaryPrompt(history) }];

  let summary = "";
  try {
    summary = await runAgentLoop(
      summaryMessages, emitter,
      { noTools: true, lang: currentLang, isolatedProviderSession: true },
      () => null, () => {},
    );
  } catch (err) {
    sessionLogger.error("handleSummarize runAgentLoop error", { err: err.message, stack: err.stack });
    logger.error("[ws] handleSummarize error:", err);
    send("context_summarized", { ok: false, reason: err.message });
    return;
  }

  if (!summary?.trim()) {
    send("context_summarized", { ok: false, reason: "The model wrote no summary." });
    return;
  }

  await ragIndexPromise;

  try { appendSummary(sessionId, { content: summary, messages, firstMessageSynthetic }); } catch (err) {
    logger.warn("[ws] appendSummary failed:", err.message);
  }

  const headKept = compactHistory(sessionId, messages, `[Conversation summary]\n${summary}`, {
    firstMessageSynthetic, attachmentsMap: msgAttachments,
  });
  setFirstMessageSynthetic?.(headKept);

  await clearDocSessionCache?.(docSessionId);

  if (keepsProviderSession(provider())) {
    resetProviderSession?.(providerSessionSourceId, provider().name);
  }

  offerSummary?.(summary);
  send("context_summarized", { ok: true });
}

export async function handleSaveSummary(summary, { callTool, send, sessionLogger, store }) {
  try {
    if (!summary) throw new Error("There is no summary to save.");
    await rememberSummary(callTool, summary);
  } catch (err) {
    sessionLogger.error("handleSaveSummary error", { err: err.message });
    logger.warn("[ws] could not save the summary to memory:", err.message);
    send("summary_saved", { ok: false });
    return false;
  }
  send("summary_saved", { ok: true });
  await sendMemories({ store, send, sessionLogger });
  return true;
}

export async function handleDiscussStart({
  messages, runAgentLoop, currentLang, makeSinkEmitter, send, sessionLogger,
}) {
  if (messages.length < 3) {
    send("discuss_summary", { ok: false });
    return { ok: false, summary: null };
  }

  const history = buildHistoryText(messages);
  const summaryMessages = [{
    role: "user",
    content: `Summarize the conversation below into a single tight paragraph (3-4 sentences) that frames the topic for two other AI agents who will debate it. State what is being discussed and what needs resolving. No bullet points, no pleasantries.\n\nConversation:\n${history}`,
  }];

  let summary = "";
  try {
    summary = await runAgentLoop(
      summaryMessages, makeSinkEmitter().emitter,
      { noTools: true, lang: currentLang, isolatedProviderSession: true },
      () => null, () => {},
    );
  } catch (err) {
    sessionLogger.error("handleDiscussStart runAgentLoop error", { err: err.message, stack: err.stack });
    logger.error("[ws] handleDiscussStart error:", err);
    send("discuss_summary", { ok: false });
    return { ok: false, summary: null };
  }

  summary = String(summary || "").trim();
  if (!summary) { send("discuss_summary", { ok: false }); return { ok: false, summary: null }; }
  send("discuss_summary", { ok: true, text: summary });
  return { ok: true, summary };
}
