(() => {
  const ACTIVE_STATUS_POLL_MS = 1500;
  const IDLE_STATUS_POLL_MS = 5000;
  const ROOT_ICON = { ready: "✓", indexing: "◐", pending: "·", error: "✕" };

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  async function get(url) {
    const res = await fetch(url);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `${res.status} ${res.statusText}`);
    }
    return res.json();
  }

  const option = (value, label) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`;
  const lastPart = (path) => path.split("/").pop();

  function createGraphPanel({ kind, prefix, filters, counts, texts, fillFilters, repoExtraHtml = () => "", matchHtml, openMatch }) {
    const byId = (id) => document.getElementById(id);
    const panel = () => byId(`${kind}-panel`);
    const backdrop = () => byId(`${kind}-backdrop`);
    const body = () => byId(`${prefix}-panel-body`);
    const input = () => byId(`${prefix}SearchInput`);
    const api = (path) => `/api/${kind}/${path}`;

    let searchTimer = null;
    let enabled = null;
    let repos = [];
    let statusTimer = null;
    let statusPolling = false;
    let statusGeneration = 0;
    let lastStatusPhase = null;
    let status = null;

    function setBody(html) { body().innerHTML = html; }
    const showError = (err) => setBody(`<div class="cg-empty">Error: ${escapeHtml(err.message)}</div>`);
    const countsText = (row) => counts.map((name) => `${escapeHtml(String(row[name] ?? 0))} ${name}`).join(" · ");

    async function fetchStatus() {
      try { return await get(api("status")); }
      catch { return null; }
    }

    function statusRootHtml(root) {
      const queued = root.phase === "pending" ? '<span class="cg-status-counts">queued</span>' : "";
      const progress = counts.some((name) => root[name])
        ? `<span class="cg-status-counts">${countsText(root)}${root.phase === "indexing" ? "…" : ""}</span>`
        : queued;
      const err = root.phase === "error" && root.error ? ` <span class="cg-status-err">${escapeHtml(root.error)}</span>` : "";
      return `<div class="cg-status-root" data-phase="${escapeHtml(root.phase)}"><span class="cg-status-ic">${ROOT_ICON[root.phase] || "·"}</span> <span class="cg-status-name">${escapeHtml(lastPart(root.path) || root.path)}</span> ${progress}${err}</div>`;
    }

    function statusBannerHtml() {
      if (!status?.enabled || status.phase === "idle" || status.phase === "ready") return "";
      const roots = status.roots || [];
      const done = roots.filter((root) => root.phase === "ready").length;
      const head = status.phase === "error"
        ? `Indexing failed${status.error ? ": " + escapeHtml(status.error) : ""}`
        : `Indexing ${done}/${roots.length} folder${roots.length === 1 ? "" : "s"}…`;
      return `<div class="cg-status-banner" data-phase="${escapeHtml(status.phase)}">
      <div class="cg-status-head">${head}</div>
      <div class="cg-status-roots">${roots.map(statusRootHtml).join("")}</div>
    </div>`;
    }

    const pollIsStale = (generation) => generation !== statusGeneration || panel().style.display === "none";

    async function pollStatusOnce(generation) {
      const latest = await fetchStatus();
      if (pollIsStale(generation)) return;
      status = latest;
      const phase = status?.phase ?? "idle";
      if (phase === "indexing" || lastStatusPhase === "indexing") {
        await loadRepos();
        if (pollIsStale(generation)) return;
      }
      if (!input().value) renderLiveRegion();
      lastStatusPhase = phase;
      statusTimer = setTimeout(
        () => pollStatusOnce(generation),
        phase === "indexing" ? ACTIVE_STATUS_POLL_MS : IDLE_STATUS_POLL_MS,
      );
    }

    function startStatusPolling() {
      if (statusPolling) return;
      statusPolling = true;
      statusGeneration += 1;
      void pollStatusOnce(statusGeneration);
    }

    function stopStatusPolling() {
      clearTimeout(statusTimer);
      statusPolling = false;
      statusGeneration += 1;
    }

    function renderRepos() {
      setBody(`<div id="${prefix}-live-region"></div>${addRepoFormHtml()}`);
      wireAddRepoForm();
      renderLiveRegion();
      startStatusPolling();
    }

    const repoHtml = (repo) => `
        <div class="cg-repo" data-root="${escapeHtml(repo.root_path)}">
          <div class="cg-repo-header">
            <div class="cg-repo-path">${escapeHtml(repo.root_path)}</div>
            <button class="cg-repo-del" title="Remove this ${texts.repoNoun} and its allowed path">×</button>
          </div>
          <div class="cg-repo-meta">
            ${countsText(repo)}
            ${repo.last_indexed_at ? "· indexed " + escapeHtml(new Date(repo.last_indexed_at).toISOString().slice(0, 16).replace("T", " ")) : ""}
            ${repoExtraHtml(repo)}
          </div>
        </div>`;

    function reposListHtml() {
      if (repos.length) {
        return `<div class="cg-section-label">${texts.listLabel}</div>${repos.map(repoHtml).join("")}
        <div class="cg-hint">${texts.searchHint}</div>`;
      }
      const indexing = status && (status.phase === "indexing"
        || (status.roots || []).some((root) => root.phase === "pending" || root.phase === "indexing"));
      return indexing
        ? '<div class="cg-empty">Indexing in progress — folders appear here as soon as each one finishes.</div>'
        : `<div class="cg-empty">${texts.emptyHtml}</div>`;
    }

    function renderLiveRegion() {
      const region = byId(`${prefix}-live-region`);
      if (!region) return;
      region.innerHTML = statusBannerHtml() + reposListHtml();
      region.querySelectorAll(".cg-repo-del").forEach((btn) => {
        btn.addEventListener("click", () => deleteRepo(btn.closest(".cg-repo").dataset.root));
      });
    }

    async function deleteRepo(rootPath) {
      const confirmed = await askConfirmModal(
        texts.removeTitle,
        `Remove indexed ${texts.repoNoun}:\n${rootPath}\n\nThis will also remove it from the allowed paths list.`,
        "Remove",
      );
      if (!confirmed) return;
      try {
        const r = await fetch(api("repos"), {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: rootPath }),
        });
        const d = await r.json();
        if (!r.ok) { showErrorModal(`Error: ${d.error}`); return; }
        await loadRepos();
        renderRepos();
      } catch (err) {
        showErrorModal(`Error: ${err.message}`);
      }
    }

    function addRepoFormHtml() {
      return `
      <div class="cg-add-repo">
        <div class="cg-section-label">Index another folder</div>
        <div class="cg-add-repo-row">
          <input type="text" id="${prefix}AddRepoInput" class="cg-search-input" placeholder="${texts.pathPlaceholder}" />
          <button id="${prefix}AddRepoPick"  class="cg-add-repo-btn" title="Pick a folder">📁</button>
          <button id="${prefix}AddRepoApply" class="cg-add-repo-btn cg-add-repo-apply">Index</button>
        </div>
        <div id="${prefix}AddRepoMsg" class="cg-add-repo-msg"></div>
      </div>`;
    }

    function wireAddRepoForm() {
      const inp = byId(`${prefix}AddRepoInput`);
      const pick = byId(`${prefix}AddRepoPick`);
      const apply = byId(`${prefix}AddRepoApply`);
      const msg = byId(`${prefix}AddRepoMsg`);
      if (!inp || !apply) return;
      pick?.addEventListener("click", () => window.pickFolderInto(inp, (text) => { msg.textContent = text; }));
      const submit = async () => {
        const path = inp.value.trim();
        if (!path) return;
        const covered = repos.find((repo) => path === repo.root_path || path.startsWith(repo.root_path + "/"));
        if (covered) {
          msg.textContent = `⚠ Already covered by ${covered.root_path}`;
          return;
        }
        msg.textContent = "Starting index…";
        apply.disabled = true;
        try {
          const r = await fetch(api("index"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path }),
          });
          const d = await r.json();
          if (!r.ok) { msg.textContent = `⚠ ${d.error}`; return; }
          msg.textContent = `Indexing ${d.path}…`;
          inp.value = "";
          lastStatusPhase = null;
          startStatusPolling();
        } catch (err) {
          msg.textContent = `Error: ${err.message}`;
        } finally {
          apply.disabled = false;
        }
      };
      apply.addEventListener("click", submit);
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") void submit(); });
    }

    async function runSearch(q) {
      if (!q || q.trim().length < 2) { renderRepos(); return; }
      setBody('<div class="cg-hint">Searching…</div>');
      try {
        const params = new URLSearchParams({ q, limit: "30" });
        for (const [name, id] of Object.entries(filters)) {
          const value = byId(id).value;
          if (value) params.set(name, value);
        }
        const data = await get(api(`search?${params}`));
        const matches = data.matches || [];
        if (!matches.length) {
          setBody(`<div class="cg-empty">No ${texts.matchNoun} match “${escapeHtml(q)}”.</div>`);
          return;
        }
        const modeLabel = data.mode === "hybrid" ? "FTS + semantic" : "FTS only";
        setBody(`<div class="cg-section-label">${matches.length} match${matches.length === 1 ? "" : "es"} · ${modeLabel}</div>` +
          matches.map(matchHtml).join(""));
        body().querySelectorAll(".cg-match").forEach((el) =>
          el.addEventListener("click", () => openMatch(el.dataset)));
      } catch (err) {
        showError(err);
      }
    }

    function sourceHtml(text, { copyTitle, sourceClass = "cg-source" }) {
      return `
            <div class="cg-source-wrap">
              <button class="cg-copy-btn" id="${prefix}CopyBtn" title="${copyTitle}"><i class="bi bi-clipboard"></i></button>
              <pre class="${sourceClass}" id="${prefix}SourcePre">${escapeHtml(text)}</pre>
            </div>`;
    }

    async function showDetail(loadHtml) {
      setBody('<div class="cg-hint">Loading…</div>');
      try {
        const html = await loadHtml();
        setBody(`
        <div class="cg-symbol-detail">
          <button class="cg-back-btn" id="${prefix}BackBtn">← Back to search</button>
          ${html}
        </div>
      `);
        byId(`${prefix}BackBtn`).addEventListener("click", () => runSearch(input().value));
        const copyBtn = byId(`${prefix}CopyBtn`);
        copyBtn?.addEventListener("click", async () => {
          const text = byId(`${prefix}SourcePre`)?.innerText ?? "";
          const copied = await copyWithFeedback(copyBtn, text, '<i class="bi bi-clipboard-check"></i>', '<i class="bi bi-clipboard"></i>', 1500);
          if (!copied) copyBtn.title = "Copy failed";
        });
        return body();
      } catch (err) {
        showError(err);
        return null;
      }
    }

    async function loadRepos() {
      try {
        const data = await get(api("repos"));
        enabled = data.enabled !== false;
        repos = data.repos || [];
        fillFilters(repos);
      } catch {
        enabled = false;
        repos = [];
      }
    }

    async function toggle() {
      if (getComputedStyle(panel()).display !== "none") {
        panel().style.display = "none";
        backdrop().style.display = "none";
        stopStatusPolling();
        return;
      }
      panel().style.display = "flex";
      backdrop().style.display = "block";
      await loadRepos();
      if (enabled === false) {
        setBody(`<div class="cg-empty">${texts.unavailableHtml}</div>`);
        return;
      }
      void runSearch(input().value);
      setTimeout(() => input().focus(), 50);
    }

    document.addEventListener("DOMContentLoaded", () => {
      input().addEventListener("input", (e) => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => runSearch(e.target.value), 200);
      });
      for (const id of Object.values(filters)) byId(id).addEventListener("change", () => runSearch(input().value));
    });

    return { toggle, showDetail, sourceHtml };
  }

  window.GraphPanel = { create: createGraphPanel, escapeHtml, get, option, lastPart };
})();
