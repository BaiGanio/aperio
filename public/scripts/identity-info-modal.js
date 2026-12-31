(() => {
  let overlay = null;
  let identityFile = "…";

  const SECTION_TITLE = {
    identity: () => t("idm_identity_heading", { file: identityFile }),
    tools:    () => t("idm_tools_heading"),
    skills:   () => t("startup_bd_skill_list"),
    memory:   () => t("idm_memory_heading"),
  };

  function ensureModal() {
    if (overlay) return overlay;
    overlay = document.createElement("div");
    overlay.id = "identityInfoModal";
    overlay.className = "idm-overlay";
    overlay.innerHTML =
      `<div class="idm-dialog" role="dialog" aria-modal="true" aria-labelledby="idmTitle">` +
        `<div class="fpm-header">` +
          `<div class="fpm-title-group">` +
            `<span class="fpm-icon">◈</span>` +
            `<span class="fpm-filename" id="idmTitle"></span>` +
          `</div>` +
          `<div class="fpm-actions">` +
            `<button class="fpm-close-btn" id="idmClose" title="Close (Esc)"><i class="bi bi-x-lg"></i></button>` +
          `</div>` +
        `</div>` +
        `<div class="idm-body">` +
          `<section class="idm-section" data-section="identity">` +
            `<p class="idm-identity-hint" id="idmIdentityHint"></p>` +
            `<textarea id="idmWhoami" class="idm-textarea" spellcheck="false"></textarea>` +
            `<div class="idm-section-footer">` +
              `<span class="idm-status" id="idmIdentityStatus"></span>` +
              `<button class="sk-btn sk-btn--primary" id="idmSave">${t("skills_panel_save")}</button>` +
            `</div>` +
          `</section>` +
          `<section class="idm-section" data-section="tools">` +
            `<div class="idm-tool-list" id="idmTools"><span class="idm-empty">…</span></div>` +
          `</section>` +
          `<section class="idm-section" data-section="skills">` +
            `<div class="idm-tool-list" id="idmSkills"><span class="idm-empty">…</span></div>` +
          `</section>` +
          `<section class="idm-section" data-section="memory">` +
            `<p class="idm-memory-summary" id="idmMemory"></p>` +
            `<button class="sk-btn sk-btn--ghost" id="idmOpenMemory">${t("idm_memory_open_browser")}</button>` +
          `</section>` +
        `</div>` +
      `</div>`;

    const close = () => overlay.classList.remove("open");
    overlay.addEventListener("click", e => { if (e.target === overlay) close(); });
    overlay.querySelector("#idmClose").addEventListener("click", close);
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && overlay.classList.contains("open")) close();
    });
    overlay.querySelector("#idmOpenMemory").addEventListener("click", () => {
      close();
      window.openMemoryTable?.();
    });
    overlay.querySelector("#idmSave").addEventListener("click", saveWhoami);
    document.body.appendChild(overlay);
    return overlay;
  }

  function showOnly(section) {
    overlay.querySelectorAll(".idm-section").forEach(el => {
      el.hidden = el.dataset.section !== section;
    });
    overlay.querySelector("#idmTitle").textContent = SECTION_TITLE[section]?.() || t("idm_title");
  }

  async function saveWhoami() {
    const status  = overlay.querySelector("#idmIdentityStatus");
    const saveBtn = overlay.querySelector("#idmSave");
    const content = overlay.querySelector("#idmWhoami").value;
    saveBtn.disabled = true;
    status.className = "idm-status";
    status.textContent = "";
    try {
      const res = await fetch("/api/identity/whoami", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `${res.status}`);
      status.className = "idm-status is-ok";
      status.textContent = t("idm_identity_saved");
    } catch {
      status.className = "idm-status is-error";
      status.textContent = t("idm_identity_save_error", { file: identityFile });
    } finally {
      saveBtn.disabled = false;
    }
  }

  function showIdentityFile(file) {
    identityFile = file;
    overlay.querySelector("#idmTitle").textContent = SECTION_TITLE.identity();
    overlay.querySelector("#idmIdentityHint").textContent = t("idm_identity_hint", { file });
  }

  async function loadIdentity() {
    const whoami = overlay.querySelector("#idmWhoami");
    const status = overlay.querySelector("#idmIdentityStatus");
    status.className = "idm-status";
    status.textContent = "";
    whoami.value = "…";
    try {
      const res = await fetch("/api/identity/whoami");
      if (!res.ok) throw new Error(String(res.status));
      const { file, content } = await res.json();
      showIdentityFile(file);
      whoami.value = content || "";
    } catch {
      whoami.value = "";
      status.className = "idm-status is-error";
      status.textContent = t("idm_load_error");
    }
  }

  async function loadNamedList(listId, url, key, emptyText) {
    const list = overlay.querySelector(listId);
    list.innerHTML = `<span class="idm-empty">…</span>`;
    let items = [];
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(String(res.status));
      items = (await res.json())[key] || [];
    } catch {
      list.innerHTML = `<span class="idm-empty">${t("idm_load_error")}</span>`;
      return;
    }
    if (!items.length) {
      list.innerHTML = `<span class="idm-empty">${emptyText}</span>`;
      return;
    }
    list.innerHTML = items.map(tool =>
      `<div class="idm-tool-row">` +
        `<span class="idm-tool-name">${window.escapeHtml(tool.name)}</span>` +
        `<span class="idm-tool-desc">${window.escapeHtml(tool.description || "")}</span>` +
      `</div>`
    ).join("");
  }

  function loadMemory() {
    const el = overlay.querySelector("#idmMemory");
    const bd = typeof _startupBreakdown !== "undefined" ? _startupBreakdown : null;
    el.textContent = bd?.memoryTokens
      ? t("startup_bd_memory_pointer") + " — ~" + bd.memoryTokens.toLocaleString() + " tokens"
      : t("startup_bd_memory_pointer");
  }

  window.openStartupInfoModal = async function (_event, el) {
    const section = el?.dataset?.actionArg || "identity";
    const modal = ensureModal();
    showOnly(section);
    modal.classList.add("open");
    if (section === "identity") await loadIdentity();
    else if (section === "tools") await loadNamedList("#idmTools", "/api/tools", "tools", t("idm_tools_empty"));
    else if (section === "skills") await loadNamedList("#idmSkills", "/api/skills", "skills", "—");
    else if (section === "memory") loadMemory();
  };
})();
