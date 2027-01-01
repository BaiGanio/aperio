const _SETTING_ICONS = {
  AI_PROVIDER: "bi-cloud-arrow-up", "text-size": "bi-fonts", voice: "bi-volume-up", language: "bi-translate",
  "show-thinking": "bi-lightbulb", LLAMACPP_THINKING: "bi-lightbulb",
};

function _settingNode(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function _settingValue(label, value, isNew) {
  const box = _settingNode("div", isNew ? "setting-card-value is-new" : "setting-card-value");
  box.append(_settingNode("span", "setting-card-label", label), _settingNode("strong", "", value));
  return box;
}

function _settingNote(icon, text) {
  const note = _settingNode("div", "setting-card-note");
  note.append(_settingNode("i", `bi ${icon}`), _settingNode("span", "", text));
  return note;
}

function _settingNotes({ needsRestart, cloud, outside }) {
  const notes = [];
  if (outside) {
    const warning = _settingNote("bi-exclamation-triangle", `Check this: Aperio read ${outside} just before. Did you ask for this change? If not, press No.`);
    warning.classList.add("is-warning");
    notes.push(warning);
  }
  if (cloud) notes.push(_settingNote("bi-shield-exclamation", `Your messages then go to ${window.providerLabel?.(cloud) || cloud} in the cloud. If this chat has answers from a local model, Aperio asks first what to do with them.`));
  notes.push(needsRestart
    ? _settingNote("bi-arrow-clockwise", "Works after a restart of Aperio. You start the restart yourself.")
    : _settingNote("bi-lightning-charge", "Works at once."));
  return notes;
}

function _renderRestartCard() {
  document.querySelector(".setting-card[data-restart]")?.remove();
  const card = _settingNode("div", "action-confirm-wrap setting-card");
  card.dataset.restart = "1";
  card.setAttribute("role", "group");
  card.setAttribute("aria-label", t("nav_power_restart"));
  const now = _settingNode("button", "setting-card-yes", t("stov_restart_now"));
  const later = _settingNode("button", "setting-card-no", t("stov_restart_later"));
  now.onclick = () => window.requestRestartAperio();
  later.onclick = () => card.remove();
  const row = _settingNode("div", "action-confirm-row");
  row.append(now, later);
  card.append(_settingNote("bi-arrow-clockwise", t("stov_restart_needed")), row);
  messagesEl.appendChild(card);
  scrollToBottom();
}

function _renderSettingCard(id, change) {
  const shown = document.querySelector(`.setting-card[data-interrupt-id="${CSS.escape(id)}"]`);
  if (shown) {
    shown.querySelectorAll("button").forEach((button) => { button.disabled = false; });
    return;
  }
  const card = _settingNode("div", "action-confirm-wrap setting-card");
  card.dataset.interruptId = id;
  card.dataset.restored = "1";
  card.setAttribute("role", "group");
  card.setAttribute("aria-label", `Change ${change.label}`);

  const title = _settingNode("div", "setting-card-title");
  title.append(_settingNode("i", `bi ${_SETTING_ICONS[change.setting] || "bi-sliders"}`), `Change “${change.label}”?`);

  const values = _settingNode("div", "setting-card-change");
  values.append(
    _settingValue("Now", change.from ?? "not known here", false),
    _settingNode("i", "bi bi-arrow-right"),
    _settingValue("New", change.to ?? change.value, true),
  );

  const decide = (decision) => () => {
    card.querySelectorAll("button").forEach((button) => { button.disabled = true; });
    _sendInterruptDecision({ id, decision });
  };
  const yes = _settingNode("button", "setting-card-yes", "Yes, change it");
  const no = _settingNode("button", "setting-card-no", "No");
  yes.onclick = decide("approve");
  no.onclick = decide("reject");
  const row = _settingNode("div", "action-confirm-row");
  row.append(yes, no);

  card.append(title, values, ..._settingNotes(change), row);
  messagesEl.appendChild(card);
  scrollToBottom();
}
