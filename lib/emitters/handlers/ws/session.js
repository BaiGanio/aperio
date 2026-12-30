// lib/emitters/handlers/ws/session.js
// branch_conversation / resume_session: both switch the connection's active
// session thread. Neither owns `sessionId`/`titleSet`/`providerSessionSourceId`
// directly — each returns the new values and wsHandler.js applies them to its
// own connection-scoped locals, so there is exactly one place that owns
// per-connection state.

import logger from "../../../helpers/logger.js";
import { needsHistoryChoice } from "./helpers.js";
import { continuedByOther } from "../../../agent/provider-session.js";
import {
  createSession, setSessionTitle, archiveMessages, finaliseSession, getSession, buildResumeContext,
  RESUME_SYSTEM_INSTRUCTIONS,
} from "../../../helpers/sessions.js";

export async function handleBranchConversation({
  messages, sessionId, msgAttachments, sessionHadAttachments, provider, send, sessionLogger,
  clearDocSessionCache, docSessionId, firstMessageSynthetic,
}) {
  if (messages.length < 2) {
    send("session_branched", { ok: false, reason: "Not enough conversation to branch yet." });
    return null;
  }

  finaliseSession(sessionId, messages, msgAttachments, sessionHadAttachments, { firstMessageSynthetic });

  const parentTitle = getSession(sessionId)?.title ?? "Untitled";
  const childId = createSession({
    model: provider().model,
    provider: provider().name,
    source: "web",
    parentId: sessionId,
  });

  const parent = getSession(sessionId);
  const context = parent ? buildResumeContext(parent) : `Continued from: ${parentTitle}`;

  const oldSessionId = sessionId;
  messages.length = 0;

  await clearDocSessionCache?.(docSessionId);

  messages.push({
    role: "user",
    content: `[Branched from: ${parentTitle}]\n\n${context}\n\n[End branch context — continue exploring the tangent below]`,
  });

  setSessionTitle(childId, `↳ ${parentTitle}`);

  send("session_branched", {
    ok: true,
    id: childId,
    parentId: oldSessionId,
    title: `↳ ${parentTitle}`,
  });

  logger.info(`[ws] conversation branched: ${oldSessionId} → ${childId}`);

  return { sessionId: childId, titleSet: true, providerSessionSourceId: childId, firstMessageSynthetic: true };
}

export function handleRestoreSession(id, {
  messages, sessionId, msgAttachments, sessionHadAttachments, provider, send,
}) {
  const session = messages.length || id === sessionId ? null : getSession(id);
  if (!session || needsHistoryChoice(session.messages, session.provider, provider().name)) return null;
  finaliseSession(sessionId, messages, msgAttachments, sessionHadAttachments);
  send("session_created", { id });
  return {
    sessionId: id,
    titleSet: Boolean(session.title),
    providerSessionSourceId: id,
    context: session.messages.length ? buildResumeContext(session) : null,
  };
}

export async function handleResumeSession(id, {
  messages, currentLang, runAgentLoop, emitter, send, sessionLogger, getAbort, setAbort,
  clearDocSessionCache, docSessionId, sessionId, msgAttachments, sessionHadAttachments,
  firstMessageSynthetic, setFirstMessageSynthetic, isClosed = () => false,
  provider, resetProviderSession,
}) {
  const session = getSession(id);
  if (!session) {
    send("error", { text: "Session not found." });
    return null;
  }

  await clearDocSessionCache?.(docSessionId);

  send("thinking");

  const resumed = [{ role: "user", content: buildResumeContext(session) }];
  try {
    await runAgentLoop(
      resumed, emitter,
      { noTools: true, lang: currentLang, extraSystem: RESUME_SYSTEM_INSTRUCTIONS, isolatedProviderSession: true },
      getAbort,
      setAbort,
    );
  } finally {
    setAbort(null);
  }
  if (isClosed()) return null;

  if (sessionId !== id) {
    finaliseSession(sessionId, messages, msgAttachments, sessionHadAttachments, { firstMessageSynthetic });
  } else {
    archiveMessages(id, messages, { firstMessageSynthetic, attachmentsMap: msgAttachments });
  }
  if (provider && continuedByOther(session, provider())) resetProviderSession?.(id, provider().name);
  messages.length = 0;
  messages.push(...resumed);
  setFirstMessageSynthetic?.(true);

  send("session_resumed", { id, title: session.title });

  return { sessionId: id, titleSet: true, providerSessionSourceId: id, firstMessageSynthetic: true };
}
