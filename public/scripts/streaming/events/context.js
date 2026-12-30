onStreamEvent("context_compacting", (msg) => {
  const pct = setContextLevel(msg.used, msg.max);
  contextBanner.show(t("ctx_compacting", { pct }));
});

onStreamEvent("context_compacted", (msg) => {
  setContextLevel(msg.used, msg.max);
  if (msg.ok) contextBanner.show(t("ctx_compacted"), true);
  else contextBanner.dismiss();
});

onStreamEvent("handoff_written", (msg) => {
  showHandoffResult(msg.ok, msg);
});

onStreamEvent("context_summarized", (msg) => {
  if (!msg.ok) {
    addMessage("ai", t("ctx_summarize_failed", { reason: msg.reason }));
  } else {
    window.resetContextBar?.(maxCtx);
    const note = document.createElement("div");
    note.className = "ctx-banner ctx-banner--trimmed";
    note.style.cssText = "font-size:10px;opacity:0.75;";
    const text = msg.saved ? t("ctx_summarize_ok") : t("ctx_summarize_no_save");
    note.innerHTML = `<span class="ctx-banner-text">${text}</span>` +
      `<button class="ctx-banner-btn" data-action="removeParent">${t("ctx_dismiss")}</button>`;
    document.querySelector(".chat-area")?.prepend(note);
  }
});

onStreamEvent("suggestions_saved", (msg) => {
  const note = document.createElement("div");
  note.className = "suggestions-saved-note";
  note.textContent = msg.saved === 1 ? t("ctx_suggestions_saved_one") : t("ctx_suggestions_saved_many", { n: msg.saved });
  document.querySelector(".chat-area")?.appendChild(note);
  setTimeout(() => note.remove(), 3000);
});

onStreamEvent("session_created", (msg) => {
  window.currentSessionId = msg.id;
});

onStreamEvent("session_resumed", (msg) => {
  window.currentSessionId = msg.id;
  handleSessionResumed(msg);
});

onStreamEvent("session_branched", (msg) => {
  if (!msg.ok) { addMessage("ai", "Couldn't branch — not enough conversation yet."); return; }
  window.currentSessionId = msg.id;
  const banner = document.createElement("div");
  banner.className = "ctx-banner";
  banner.innerHTML =
    `<span class="ctx-banner-text">${t("branch_created") || "↳ Branched:"} ${escapeHtml(msg.title || "")}</span>` +
      `<button class="ctx-banner-btn" data-action="removeParent">${t("ctx_dismiss")}</button>`;
  document.querySelector(".chat-area")?.prepend(banner);
  document.getElementById("messages").innerHTML = "";
});
