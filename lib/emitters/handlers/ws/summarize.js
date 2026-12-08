import logger from "../../../helpers/logger.js";
import { appendSummary, compactHistory } from "../../../helpers/sessions.js";
import { generateEmbedding } from "../../../helpers/embeddings.js";
import { buildHistoryText } from "./helpers.js";
import { sendMemories } from "./memories.js";

export async function handleSummarize({
  messages, ragStore, runAgentLoop, currentLang, sessionId, docSessionId, providerSessionSourceId,
  provider, resetProviderSession, callTool, clearDocSessionCache, emitter, send, sessionLogger,
  store, firstMessageSynthetic = false, setFirstMessageSynthetic, msgAttachments = null,
} = {}) {
  if (messages.length < 3) {
    send("context_summarized", { ok: false, reason: "Not enough history to summarize." });
    return;
  }

  send("thinking");

  const history = buildHistoryText(messages);

  const ragIndexPromise = ragStore.index(messages, generateEmbedding).catch(err =>
    logger.warn("[ws] ragStore.index failed:", err.message)
  );

  const summaryMessages = [{
    role: "user",
    content: `Summarize the following conversation in 3-5 concise bullet points. Capture key topics, decisions, and any open questions. Skip pleasantries.\n\nConversation:\n${history}`,
  }];

  let summary = "";
  try {
    summary = await runAgentLoop(
      summaryMessages, emitter,
      { noTools: true, lang: currentLang, isolatedProviderSession: provider().name === "codex" },
      () => null, () => {},
    );
  } catch (err) {
    sessionLogger.error("handleSummarize runAgentLoop error", { err: err.message, stack: err.stack });
    logger.error("[ws] handleSummarize error:", err);
    send("context_summarized", { ok: false, reason: err.message });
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

  if (provider().name === "codex") {
    resetProviderSession?.(providerSessionSourceId, "codex");
  }

  let saved = false;
  try {
    const title = `Conversation — ${new Date().toLocaleDateString("en-GB", {
      day: "2-digit", month: "short", year: "numeric",
    })}`;
    await callTool("remember", {
      type: "project",
      title,
      content: summary,
      tags: ["conversation-summary"],
      importance: 3        });
    saved = true;
  } catch (err) {
    sessionLogger.error("handleSummarize callTool(remember) error", { err: err.message });
    logger.warn("[ws] handleSummarize: failed to persist summary to memory:", err.message);
  }

  send("context_summarized", { ok: true, saved });
  await sendMemories({ store, send, sessionLogger });
}

// The Discuss button was armed: produce a short framing summary of the
// conversation so far and offer it to the user as the prompt for the two
// round-table agents. Unlike handleSummarize, this never compresses or wipes
// history — it only generates text for the confirmation card. Returns
// { ok, summary } — wsHandler.js stores the result as `lastDiscussSummary`.
export async function handleDiscussStart({
  messages, runAgentLoop, currentLang, makeSinkEmitter, send, sessionLogger,
}) {
  // Nothing meaningful to summarize yet — let the client just arm the toggle.
  if (messages.length < 3) {
    send("discuss_summary", { ok: false });
    return { ok: false, summary: null };
  }

  const history = buildHistoryText(messages);
  const summaryMessages = [{
    role: "user",
    content: `Summarize the conversation below into a single tight paragraph (3-4 sentences) that frames the topic for two other AI agents who will debate it. State what is being discussed and what needs resolving. No bullet points, no pleasantries.\n\nConversation:\n${history}`,
  }];

  // Stream through a sink emitter so this never renders as a chat bubble —
  // the client shows it in a dedicated confirmation card instead.
  let summary = "";
  try {
    summary = await runAgentLoop(
      summaryMessages, makeSinkEmitter().emitter,
      { noTools: true, lang: currentLang },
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
