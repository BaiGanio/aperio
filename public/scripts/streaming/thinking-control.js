const THINK_SETTING_URL = "/api/settings/config.LLAMACPP_THINKING";
const _thinkControl = { mode: "unknown", on: false, saving: false, failed: false };

const _thinkingShown = () => localStorage.getItem("aperio-reasoning") !== "false";

function _setThinkText(id, key) {
  const el = document.getElementById(id);
  el.dataset.i18n = key;
  el.textContent = t(key);
}

function _thinkStateKey({ hasText, shown }) {
  if (_thinkControl.mode === "auto") return "thinking_auto";
  if (_thinkControl.mode === "none") return "thinking_none";
  if (!hasText) return "thinking_off";
  return shown ? "thinking_on" : "thinking_hidden";
}

function _thinkIcon({ hasText, shown }) {
  if (_thinkControl.mode === "auto") return "bi-lightbulb";
  if (!hasText) return "bi-lightbulb-off";
  return shown ? "bi-lightbulb-fill" : "bi-lightbulb";
}

function _showHelpKey(hasText) {
  if (hasText) return "thinking_show_help";
  return _thinkControl.mode === "auto" ? "thinking_show_absent" : "thinking_show_idle";
}

function renderThinkingControl() {
  const shown = _thinkingShown();
  document.documentElement.dataset.showThinking = shown ? "on" : "off";
  const menu = document.getElementById("thinkMenu");
  if (!menu) return;
  const { mode, on, failed } = _thinkControl;
  menu.hidden = mode === "unknown";
  if (menu.hidden) return;

  const hasText = mode !== "auto" && on === true;
  menu.dataset.think = hasText ? "on" : "off";
  _setThinkText("thinkState", _thinkStateKey({ hasText, shown }));
  document.getElementById("thinkIcon").className = `bi ${_thinkIcon({ hasText, shown })}`;

  const modelSwitch = document.getElementById("modelThinksSwitch");
  modelSwitch.setAttribute("aria-checked", String(on === true));
  modelSwitch.disabled = mode !== "switch";
  modelSwitch.hidden = mode === "auto";
  document.getElementById("modelThinksLock").hidden = mode === "switch";
  _setThinkText("modelThinksHelp", failed ? "thinking_help_failed" : `thinking_help_${mode}`);

  const showSwitch = document.getElementById("showThinkingSwitch");
  showSwitch.setAttribute("aria-checked", String(hasText && shown));
  showSwitch.disabled = !hasText;
  _setThinkText("showThinkingHelp", _showHelpKey(hasText));
}

function applyThinkingControl(control) {
  if (!control) return;
  Object.assign(_thinkControl, control, { failed: false });
  renderThinkingControl();
}

function toggleShowThinking() {
  window.Aperio?.settings?.set("aperio-reasoning", _thinkingShown() ? "false" : "true");
  renderThinkingControl();
}

async function toggleModelThinks() {
  if (_thinkControl.mode !== "switch" || _thinkControl.saving) return;
  const before = _thinkControl.on;
  Object.assign(_thinkControl, { on: !before, saving: true, failed: false });
  renderThinkingControl();
  const saved = await fetch(THINK_SETTING_URL, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ value: before ? "off" : "on" }),
  }).then((r) => r.ok, () => false);
  Object.assign(_thinkControl, { saving: false, failed: !saved });
  if (!saved && _thinkControl.mode === "switch") _thinkControl.on = before;
  renderThinkingControl();
}

async function refreshModelThinks() {
  if (_thinkControl.mode !== "switch" || _thinkControl.saving) return;
  const value = await fetch(THINK_SETTING_URL).then((r) => (r.ok ? r.json() : {}), () => ({})).then((body) => body.value);
  if (!value || _thinkControl.mode !== "switch" || _thinkControl.saving) return;
  _thinkControl.on = String(value).toLowerCase() !== "off";
  renderThinkingControl();
}

window.Aperio?.settings?.register("aperio-reasoning", renderThinkingControl);

window.addEventListener("DOMContentLoaded", () => {
  initPopoverMenu("thinkMenu", "thinkBtn", { onOpen: refreshModelThinks });
  document.getElementById("modelThinksSwitch").addEventListener("click", toggleModelThinks);
  document.getElementById("showThinkingSwitch").addEventListener("click", toggleShowThinking);
  renderThinkingControl();
});
