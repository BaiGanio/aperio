// lib/emitters/handlers/ws/interrupts.js
// confirm_action / interrupt_decision: execute a previously-stashed
// tool-confirmation token straight through the interrupt store — no model
// round-trip — and push the result into the shared transcript.

import logger from "../../../helpers/logger.js";
import { CONFIRMABLE_TOOLS, PROPOSE_TOOL } from "../../../helpers/confirmableTools.js";
import { isConfirmToken } from "../../../security/confirmToken.js";
import { approveConfirmation, decideAndMaybeExecute } from "../../../routes/api-interrupts.js";
import { getUserPaths, loadAllowlist } from "../../../routes/paths.js";
import { NET_ASK_CHOICES, NET_ASK_ID, SANDBOX_ASK_CHOICES, SANDBOX_ASK_TOKEN, SANDBOX_ASK_TOOLS } from "../../../helpers/sandboxAsk.js";
import { sendPendingInterrupts } from "./memories.js";

async function handleSandboxAsk({ token, tool, choice }, { store, sandboxDecision, messages, send }) {
  send("thinking");
  const decided = SANDBOX_ASK_CHOICES.has(choice) ? choice : "once";
  const { text, folder } = await sandboxDecision(token, decided);
  if (folder) {
    await loadAllowlist(store);
    send("paths_updated", { paths: getUserPaths() });
  }
  messages.push({ role: "assistant", content: text });
  send("stream_end", { text });
  return decided === "deny" ? null : tool;
}

export async function handleSandboxNetAnswer({ id, choice }, { sandboxNetworkAnswer, send, sessionLogger }) {
  if (!NET_ASK_ID.test(id ?? "") || !NET_ASK_CHOICES.has(choice) || typeof sandboxNetworkAnswer !== "function") {
    send("error", { text: "Invalid sandbox answer." });
    return;
  }
  try {
    const result = await sandboxNetworkAnswer(id, choice);
    send("sandbox_net_answered", { id, choice, ok: !!result?.ok, host: result?.host ?? null });
  } catch (err) {
    sessionLogger.error("handleSandboxNetAnswer error", { id, err: err.message });
    send("error", { text: `Could not answer the sandbox request: ${err.message}` });
  }
}

export async function handleConfirmAction(data, { store, callTool, sandboxDecision, messages, send, sessionLogger, onApplied = () => false, onFailed = () => {} }) {
  const { token, tool } = data;
  if (SANDBOX_ASK_TOOLS.has(tool) && SANDBOX_ASK_TOKEN.test(token ?? "") && typeof sandboxDecision === "function") {
    try {
      return await handleSandboxAsk(data, { store, sandboxDecision, messages, send });
    } catch (err) {
      onFailed();
      sessionLogger.error("handleSandboxAsk error", { tool, err: err.message });
      send("error", { text: `Could not answer the sandbox request: ${err.message}` });
      return null;
    }
  }
  if (!CONFIRMABLE_TOOLS.has(tool) || !isConfirmToken(token)) {
    send("error", { text: "Invalid confirmation request." });
    return null;
  }
  try {
    send("thinking");
    let applied = null;
    const text = await approveConfirmation({ store, callTool, token, tool, onApplied: (change) => { applied = change; } });
    if (tool === "index_folder") send("paths_updated", { paths: getUserPaths() });
    await sendPendingInterrupts({ store, send });
    send("stream_end", { text });
    if (applied && onApplied(applied)) return null;
    messages.push({ role: "assistant", content: text });
    return tool === PROPOSE_TOOL ? null : tool;
  } catch (err) {
    onFailed();
    sessionLogger.error("handleConfirmAction error", { tool, err: err.message });
    logger.error("[ws] handleConfirmAction error:", err);
    send("error", { text: `Confirmation failed: ${err.message}` });
    return null;
  }
}

export async function handleInterruptDecision(data, { store, messages, send, sessionLogger, onApplied = () => false, onFailed = () => {} }) {
  const id = data.id ?? data.token;
  const decision = data.decision;
  if (typeof id !== "string" || !["approve", "edit", "reject", "respond"].includes(decision)) {
    send("error", { text: "Invalid interrupt decision." });
    return null;
  }
  try {
    if (decision === "approve" || decision === "edit") send("thinking");
    const { status, body } = await decideAndMaybeExecute({
      store,
      id,
      body: {
        decision,
        editedArguments: data.editedArguments,
        response: data.response,
      },
    });
    if (status >= 400) throw new Error(body?.error || "Interrupt decision failed");
    await sendPendingInterrupts({ store, send });
    const text = body?.result || (
      decision === "reject"
        ? "Action rejected. Nothing was executed."
        : decision === "respond"
          ? "Response recorded. Nothing was executed."
          : "Done."
    );
    send("interrupt_decided", { interrupt: body.interrupt, result: body.result, decision });
    send("stream_end", { text });
    if (body.applied && onApplied(body.applied)) return null;
    messages.push({ role: "assistant", content: text });
    if (body.interrupt?.tool === PROPOSE_TOOL) return null;
    return decision === "approve" || decision === "edit" ? body.interrupt?.tool ?? null : null;
  } catch (err) {
    onFailed();
    sessionLogger.error("handleInterruptDecision error", { id, decision, err: err.message });
    logger.error("[ws] handleInterruptDecision error:", err);
    send("error", { text: `Interrupt decision failed: ${err.message}` });
    return null;
  }
}
