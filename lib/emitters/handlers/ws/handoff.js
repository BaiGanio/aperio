// lib/emitters/handlers/ws/handoff.js
// `handoff` message: generate a handoff document (per the `handoff` skill) and
// write it to var/handoffs/ so a fresh agent can pick the work up cold.

import { varDir } from "../../../helpers/runtimeRoot.js";
import { join } from "path";
import logger from "../../../helpers/logger.js";
import { ensureSecureDir, writeSecureFile } from "../../../helpers/secureFile.js";
import { redactSecrets } from "../../../helpers/redactSecrets.js";
import { appendSummary, compactHistory } from "../../../helpers/sessions.js";
import { buildHistoryText, buildHandoffPrompt, handoffRotationNote } from "./helpers.js";
import { stampedFileName } from "../../../helpers/slug.js";

const HANDOFFS_DIR = varDir("handoffs");

export async function handleHandoff(focus, { messages, sessionId, currentLang, runAgentLoop, emitter, sessionLogger, send, firstMessageSynthetic = false, setFirstMessageSynthetic, msgAttachments = null }) {
  if (messages.length < 2) {
    send("handoff_written", { ok: false, reason: "Not enough conversation to hand off yet." });
    return;
  }

  send("thinking");

  const { focusLine, prompt: handoffPrompt } = buildHandoffPrompt(focus, buildHistoryText(messages));

  let doc = "";
  try {
    doc = await runAgentLoop(
      [{ role: "user", content: handoffPrompt }],
      emitter,
      { noTools: true, lang: currentLang },
      () => null, () => {},
    );
  } catch (err) {
    sessionLogger.error("handleHandoff runAgentLoop error", { err: err.message, stack: err.stack });
    logger.error("[ws] handleHandoff error:", err);
    send("handoff_written", { ok: false, reason: err.message });
    return;
  }

  const path = join(HANDOFFS_DIR, stampedFileName("aperio-handoff", focusLine, "session"));

  try {
    ensureSecureDir(HANDOFFS_DIR);
    writeSecureFile(path, redactSecrets(doc));
  } catch (err) {
    sessionLogger.error("handleHandoff writeFile error", { err: err.message, path });
    send("handoff_written", { ok: false, reason: `Failed to write handoff: ${err.message}` });
    return;
  }

  try { appendSummary(sessionId, { content: doc, messages, firstMessageSynthetic }); } catch (err) {
    logger.warn("[ws] appendSummary failed:", err.message);
  }

  const headKept = compactHistory(
    sessionId, messages, handoffRotationNote(doc),
    { firstMessageSynthetic, attachmentsMap: msgAttachments },
  );
  setFirstMessageSynthetic?.(headKept);

  logger.info(`[ws] handoff written + context rotated: ${path}`);
  send("handoff_written", { ok: true, path, rotated: true });
}
