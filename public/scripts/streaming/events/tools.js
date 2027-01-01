// public/scripts/streaming/events/tools.js
// Tool activity cards and the confirmation/interrupt flow that gates
// destructive or otherwise consequential tool calls.

onStreamEvent("tool_start", (msg) => {
  _renderToolCard(msg);
});

onStreamEvent("tool_result", (msg) => {
  _resolveToolCard(msg);
});

onStreamEvent("delete_confirm_pending", (msg) => {
  _renderDeleteConfirmButton(msg.token, msg.path);
});

onStreamEvent("action_confirm_pending", (msg) => {
  if (msg.sandbox) _renderSandboxAsk(msg);
  else if (msg.change) _renderSettingCard(msg.token, msg.change);
  else _renderActionConfirmButton(msg.token, msg.label, msg.summary, msg.tool);
});

onStreamEvent("switch_needs_choice", (msg) => {
  _renderSwitchChoice(msg);
});

onStreamEvent("sandbox_net_ask", (msg) => {
  _renderSandboxNetAsk(msg);
});

onStreamEvent("sandbox_net_answered", (msg) => {
  _sandboxNetAnswered(msg);
});

onStreamEvent("setting_applied", (msg) => {
  if (msg.screen) window.Aperio?.settings?.adopt(msg.screen.key, msg.screen.value);
  if (msg.setting === "language") window.Aperio?.setLang?.(msg.value);
  if (msg.setting === "LLAMACPP_THINKING") refreshModelThinks();
  if (msg.needsRestart) _renderRestartCard();
});

onStreamEvent("interrupts", (msg) => {
  _renderPendingInterrupts(msg.interrupts || []);
});

onStreamEvent("interrupt_decided", (msg) => {
  document.querySelector(`.action-confirm-wrap[data-interrupt-id="${CSS.escape(msg.interrupt?.id || "")}"]`)?.remove();
});
