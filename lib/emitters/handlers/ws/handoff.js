import { varDir } from "../../../helpers/runtimeRoot.js";
import { join } from "path";
import logger from "../../../helpers/logger.js";
import { ensureSecureDir, writeSecureFile } from "../../../helpers/secureFile.js";
import { redactSecrets } from "../../../helpers/redactSecrets.js";
import { buildHistoryText, buildHandoffPrompt } from "./helpers.js";
import { askModel } from "../../../agent/ask-model.js";
import { stampedFileName } from "../../../helpers/slug.js";

const HANDOFFS_DIR = varDir("handoffs");

export async function handleHandoff(focus, { messages, currentLang, runAgentLoop, emitter, sessionLogger, send, getAbort, setAbort }) {
  if (messages.length < 2) {
    send("handoff_written", { ok: false, reason: "Not enough conversation to hand off yet." });
    return;
  }

  send("thinking");

  const { focusLine, prompt: handoffPrompt } = buildHandoffPrompt(focus, buildHistoryText(messages));

  let doc = "";
  try {
    doc = await askModel(runAgentLoop, handoffPrompt, {
      emitter, opts: { noTools: true, lang: currentLang, isolatedProviderSession: true }, getAbort, setAbort,
    });
    if (!doc?.trim()) throw new Error("The model wrote no handoff.");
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

  logger.info(`[ws] handoff written: ${path}`);
  send("handoff_written", { ok: true, path });
}
