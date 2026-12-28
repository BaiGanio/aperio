// public/scripts/settings-panel.js
// Slide-in Settings drawer (right side, mirrors the wiki/sessions panels).
// Houses the preferences that used to clutter the sidebar footer: theme and
// voice responses. The theme buttons are wired by theme-and-timestamp.js; this
// module only drives the sound toggle and the open/close behaviour.
(() => {
  const panel    = () => document.getElementById("settings-panel");
  const backdrop = () => document.getElementById("settings-backdrop");
  const sound    = () => document.getElementById("settingsSoundToggle");

  // Reflect the current voice-response state on the switch + ON/OFF badge.
  function syncSound() {
    const on = window.Aperio?.settings?.get("aperio-tts") === "true";
    const el = sound();
    if (el) el.checked = on;
    const state = document.getElementById("settingsSoundState");
    if (state) {
      state.textContent = on ? "ON" : "OFF";
      state.classList.toggle("is-on", on);
    }
  }

  function wireSound() {
    const el = sound();
    if (!el || el.dataset.wired) return;
    el.dataset.wired = "1";
    el.addEventListener("change", () => {
      const desired = el.checked;
      const current = window.Aperio?.settings?.get("aperio-tts") === "true";
      // tts.toggle() flips + persists; only call it when state actually changes.
      if (desired !== current) window.Aperio?.tts?.toggle();
      syncSound();
    });
  }

  // ── Lite Advanced mode ────────────────────────────────────────────────────
  // Only visible in the lite profile (.lite-only). Flips data-lite-advanced on
  // <html> via Aperio.lite, revealing the developer surfaces lite hides.
  function wireLiteAdvanced() {
    const el = document.getElementById("liteAdvancedToggle");
    if (!el || el.dataset.wired) return;
    el.dataset.wired = "1";
    const state = document.getElementById("liteAdvancedState");
    const sync = () => {
      const on = window.Aperio?.lite?.advanced() === true;
      el.checked = on;
      if (state) {
        state.textContent = on ? "ON" : "OFF";
        state.classList.toggle("is-on", on);
      }
    };
    el.addEventListener("change", () => {
      window.Aperio?.lite?.setAdvanced(el.checked);
      sync();
    });
    sync();
  }

  // ── Busy words ────────────────────────────────────────────────────────────
  // User-added words to cycle next to the live cursor. Stored as a newline list
  // in the DB-backed settings store; chat.js merges them with its defaults live.
  function wireBusyWords() {
    const ta = document.getElementById("busyWordsInput");
    if (!ta || ta.dataset.wired) return;
    ta.dataset.wired = "1";
    ta.value = window.Aperio?.settings?.get("aperio-busy-words") || "";
    ta.addEventListener("input", () => {
      window.Aperio?.settings?.set("aperio-busy-words", ta.value);
    });
  }

  // ── Model selector ────────────────────────────────────────────────────────

  const PROVIDER_LABELS = { llamacpp: "llama.cpp (local)", anthropic: "Anthropic", deepseek: "DeepSeek" /*, gemini: "Google Gemini" */ };

  // Reflect the active model name in the collapsed summary, so the current pick
  // is visible without expanding the section.
  function updateModelCurrent() {
    const cur = document.getElementById("modelCurrent");
    if (!cur) return;
    const active = document.querySelector(".model-option.is-active .model-option-name");
    cur.textContent = active ? active.textContent : "";
  }

  // Mark the matching row active. Exposed for streaming.js to sync on the
  // provider event (e.g. after the server confirms or auto-switches a model).
  window.syncModelSelection = function (provider, model) {
    const list = document.getElementById("modelList");
    if (!list) return;
    list.querySelectorAll(".model-option").forEach(o =>
      o.classList.toggle("is-active", o.dataset.provider === provider && o.dataset.model === model));
    updateModelCurrent();
  };

  async function loadModels() {
    const list = document.getElementById("modelList");
    if (!list) return;
    try {
      const data = await fetch("/api/models").then(r => r.json());
      list.innerHTML = "";
      let hasOptions = false;
      for (const [prov, models] of Object.entries(data.providers || {})) {
        if (!models.length) continue;
        const grp = document.createElement("div");
        grp.className = "model-group";
        const head = document.createElement("div");
        head.className = "model-group-label";
        head.textContent = PROVIDER_LABELS[prov] || prov;
        grp.appendChild(head);
        for (const m of models) {
          const row = document.createElement("button");
          row.type = "button";
          row.className = "model-option";
          row.dataset.provider = prov;
          row.dataset.model = m;
          if (prov === data.provider && m === data.model) row.classList.add("is-active");
          const name = document.createElement("span");
          name.className = "model-option-name";
          name.textContent = m;
          const check = document.createElement("i");
          check.className = "bi bi-check-lg model-option-check";
          row.append(name, check);
          row.addEventListener("click", () => selectModel(prov, m));
          grp.appendChild(row);
        }
        list.appendChild(grp);
        hasOptions = true;
      }
      if (!hasOptions) {
        list.innerHTML = `<span class="model-loading">No models found</span>`;
        return;
      }
      updateModelCurrent();
    } catch {
      list.innerHTML = `<span class="model-loading">Failed to load models</span>`;
    }
  }

  window.providerLabel = (provider) => PROVIDER_LABELS[provider] || provider;

  let pendingModel = null;

  function setModelStatus(text, kind = "is-ok") {
    const status = document.getElementById("modelStatus");
    if (!status) return;
    status.textContent = text;
    status.className = `model-select-status ${kind}`;
  }

  window.modelSwitchSettled = function (model) {
    if (pendingModel === null) return;
    if (pendingModel === model) setModelStatus(`Switched to ${model}`);
    pendingModel = null;
  };

  window.modelSwitchWaits = function (current) {
    pendingModel = null;
    window.syncModelSelection(current.name, current.model);
    setModelStatus("Answer the question in the chat first");
    if (isOpen()) window.toggleSettingsPanel();
  };

  function selectModel(provider, model) {
    window.syncModelSelection(provider, model);
    // Send via WebSocket so the server can clear cross-provider history and
    // re-emit the provider event (which updates the badge automatically).
    if (typeof window.wsSafeSend === "function") {
      pendingModel = model;
      window.wsSafeSend({ type: "switch_model", provider, model });
      setModelStatus(`Switching to ${model}…`);
    } else {
      setModelStatus("Not connected — reload and try again", "is-err");
    }
  }

  const isOpen = () => getComputedStyle(panel()).display !== "none";

  window.toggleSettingsPanel = function () {
    const p = panel(), b = backdrop();
    if (!isOpen()) {
      wireSound();
      syncSound();
      wireLiteAdvanced();
      wireBusyWords();
      loadModels();
      p.style.display = "flex";
      b.style.display = "block";
    } else {
      p.style.display = "none";
      b.style.display = "none";
    }
  };

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && panel() && isOpen()) toggleSettingsPanel();
  });
})();
