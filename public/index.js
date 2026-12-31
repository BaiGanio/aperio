// ── OS-aware shortcut labels ─────────────────────────────────
const isMac = navigator.userAgentData
  ? navigator.userAgentData.platform.toUpperCase().includes("MAC")
  : navigator.userAgent.toUpperCase().includes("MAC");
const cmdKey = isMac ? "⌘" : "Ctrl";

const inputHint = document.getElementById("inputHint");
const sendBtnEl = document.getElementById("sendBtn");
if (inputHint) inputHint.innerHTML = t("chat_input_hint_html", { key: cmdKey });
if (sendBtnEl) sendBtnEl.title = t("chat_send_title", { key: cmdKey });

// Re-apply the dynamic key/title strings whenever the language changes.
document.addEventListener("aperio:lang-changed", () => {
  if (inputHint) inputHint.innerHTML = t("chat_input_hint_html", { key: cmdKey });
  if (sendBtnEl) sendBtnEl.title = t("chat_send_title", { key: cmdKey });
  applySidebar();
  // Re-render the memory sidebar so type group labels follow the new language.
  if (Array.isArray(window.allMemories) && window.allMemories.length) window.renderMemories(window.allMemories);
});

// ── Sidebar toggle ───────────────────────────────────────────
const appEl = document.querySelector(".app");
const sidebarToggleBtn = document.getElementById("sidebarToggle");
const phoneScreen = window.matchMedia("(max-width: 760px)");
const storedSidebarOpen = () => !phoneScreen.matches && localStorage.getItem("aperio-sidebar") !== "closed";
let sidebarOpen = storedSidebarOpen();

function applySidebar() {
  appEl.classList.toggle("sidebar-collapsed", !sidebarOpen);
  sidebarToggleBtn.title = t(sidebarOpen ? "nav_toggle_sidebar_hide" : "nav_toggle_sidebar_show", { key: cmdKey });
  sidebarToggleBtn.querySelector("i").className = sidebarOpen
    ? "bi bi-layout-sidebar"
    : "bi bi-layout-sidebar-reverse";
  if (!phoneScreen.matches) localStorage.setItem("aperio-sidebar", sidebarOpen ? "open" : "closed");
}

function closePhoneSidebar() {
  if (!phoneScreen.matches || !sidebarOpen) return;
  sidebarOpen = false;
  applySidebar();
}

function placeThemeSwitchers() {
  const themeSwitchers = document.querySelectorAll(".theme-switcher");
  if (phoneScreen.matches) document.querySelector(".sidebar-footer").prepend(...themeSwitchers);
  else document.getElementById("powerMenu").before(...themeSwitchers);
}

phoneScreen.addEventListener("change", () => {
  sidebarOpen = storedSidebarOpen();
  applySidebar();
  placeThemeSwitchers();
});

appEl.addEventListener("click", (event) => {
  if (event.target === appEl) closePhoneSidebar();
});

document.getElementById("sidebarNav").addEventListener("click", (event) => {
  if (event.target.closest("[data-action]")) closePhoneSidebar();
});

if (phoneScreen.matches) placeThemeSwitchers();

sidebarToggleBtn.addEventListener("click", () => {
  sidebarOpen = !sidebarOpen;
  applySidebar();
});

// Memories icon on the collapsed rail: expand the sidebar and focus search.
function expandSidebarToMemories() {
  if (!sidebarOpen) {
    sidebarOpen = true;
    applySidebar();
  }
  window.searchInput.focus();
}

document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "b") {
    e.preventDefault();
    sidebarOpen = !sidebarOpen;
    applySidebar();
  }
});

applySidebar();

// ── Nav density (compact icon strip ⇄ full labels) ───────────
// Compact by default so the memory list gets the height back. The toggle
// (and stored preference) lets label-navigators opt back into the full list.
const sidebarNav = document.getElementById("sidebarNav");
const navDensityToggle = document.getElementById("navDensityToggle");
let navCompact = localStorage.getItem("aperio-nav-compact") !== "off";

function applyNavDensity() {
  sidebarNav.classList.toggle("is-compact", navCompact);
  navDensityToggle.querySelector("i").className = navCompact
    ? "bi bi-arrows-expand sidebar-nav-icon"
    : "bi bi-arrows-collapse sidebar-nav-icon";
  navDensityToggle.querySelector(".sidebar-nav-label").textContent = navCompact ? "Expand" : "Compact";
  navDensityToggle.title = navCompact ? "Expand to full list" : "Compact into a grid";
  localStorage.setItem("aperio-nav-compact", navCompact ? "on" : "off");
}

navDensityToggle.addEventListener("click", () => {
  navCompact = !navCompact;
  applyNavDensity();
});

applyNavDensity();

// ── Reasoning toggle / memory preview ────────────────────────
function showPreview(memory) {
    try {
        const mem = JSON.parse(memory);
        // Fill Title & Content
        document.querySelector('.mtitle').textContent = mem.title;
        document.querySelector('.mcontent').textContent = mem.content;

        // Visual Importance (Stars)
        // Generate the stars as HTML icons
        let starHTML = '';
        for (let i = 1; i <= 5; i++) {
            if (i <= mem.importance) {
                // Filled star icon
                starHTML += '<i class="bi bi-star-fill"></i>'; 
            } else {
                // Empty star icon
                starHTML += '<i class="bi bi-star"></i>';
            }
        }
        document.querySelector('.importance-rating').innerHTML = `Importance: <span class="stars">${starHTML}</span>`;

        // Tags (Chips)
        const tagHTML = mem.tags.map(tag => `<span>#${tag}</span>`).join('');
        document.querySelector('.mtags').innerHTML = tagHTML;
        
        // Type Badge
        const badge = document.querySelector('.type-badge');
        badge.textContent = mem.type.toUpperCase();
        badge.className = `type-badge ${mem.type}`; // Color it via CSS

        document.querySelector('.preview-modal').classList.add('active');
    } catch (e) {
        console.error("Could not parse memory data. Value was:", memory);
        return;
    }
}
function closePreview() {
  document.querySelector('.preview-modal').classList.remove('active');
}

document.addEventListener('click', (e) => {
  const modal = document.querySelector('.preview-modal');
  
  if (modal?.classList.contains('active') && !e.target.closest('.preview-content')) {
    closePreview();
  }
  
  const target = e.target.closest('.memory-preview');
  if (target) {
    const jsonStr = decodeURIComponent(escape(atob(target.dataset.memory)));
    showPreview(jsonStr);
  }
});


// Close modal when pressing ESC
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    document.querySelector('.preview-modal')?.classList.remove('active');
  }
});

// ── Boot ─────────────────────────────────────────────────────
window.connect();

// CSP-safe wiring for controls declared in the static HTML. Dynamic controls
// use the same data-action convention and are handled by this delegated listener.
const actionHandlers = {
  changePagePrev: () => window.changePage?.(-1),
  changePageNext: () => window.changePage?.(1),
  selfPagePrev: () => window.changeSelfPage?.(-1),
  selfPageNext: () => window.changeSelfPage?.(1),
  launchApp: () => { window.location = "/"; },
  copyCode: (_event, el) => window.copyCode?.(el.dataset.codeId),
  removeParent: (_event, el) => el.parentElement?.remove(),
  removeBanner: (_event, el) => el.closest(".ctx-banner")?.remove(),
  toggleBannerBody: (_event, el) => {
    const body = el.closest(".ctx-banner")?.querySelector(".ctx-bd");
    if (body) body.style.display = getComputedStyle(body).display === "none" ? "block" : "none";
  },
  toggleSessionCard: (_event, el) => window.toggleSessionCard?.(el),
  expandSession: (event, el) => window.expandSession?.(event, el.dataset.sessionId),
  resumeSession: (_event, el) => window.resumeSession?.(el.dataset.sessionId),
  togglePinSession: (event, el) => window.togglePinSession?.(event, el.dataset.sessionId, el),
  deleteSession: (event, el) => window.deleteSession?.(event, el.dataset.sessionId),
  dismissAgentJobBanner: (_event, el) => window.dismissAgentJobBanner?.(el.parentElement),
  toggleWikiPanel: (_event, el) => window.toggleWikiPanel?.(el.dataset.actionArg === "true"),
};
document.addEventListener("click", (event) => {
  const el = event.target.closest?.("[data-action]");
  if (!el) return;
  const action = el.dataset.action;
  if (actionHandlers[action]) return actionHandlers[action](event, el);
  const fn = window[action];
  if (typeof fn === "function") fn(event, el);
});
document.addEventListener("input", (event) => {
  const el = event.target.closest?.("[data-action-input]");
  if (!el) return;
  const fn = window[el.dataset.actionInput];
  if (typeof fn === "function") fn(event, el);
});

// ── Context bar ──────────────────────────────────────────────
let _ctxHWM = 0;
let _sessionCost = 0;
let _currentProvider = null;
let _currentModel = null;

// Pricing fetched from OpenRouter catalog at boot, refreshed daily.
// No hardcoded values — see trash/plans/honest-pricing for why.
// { in, out, cacheRead, cacheWrite } from server, or null when unavailable.
// The two cache rates are per-model and may themselves be null — a provider that
// charges no separate cache rate publishes none, and the catalog is the only
// source (a cache read is billed well below the input rate, a write above it, so
// neither can be derived from `in`).
let _currentCostRates = null;

// Server-sent flags (provider message `local`/`subscription`) — the single
// source of truth for whether to show a $ estimate, replacing name matches
// like `_currentProvider === "llamacpp"` that silently miss new providers.
let _currentIsLocal = false;
let _currentIsSubscription = false;

function setCostProvider(name, model, costRates, local, subscription) {
  _currentProvider = name;
  _currentModel = model;
  // undefined = a sparse re-announce (llamacpp mid-turn ctx grow, model switch)
  // that carries no pricing — keep what we have. null = "known unavailable".
  if (costRates !== undefined) _currentCostRates = costRates ?? null;
  if (local !== undefined) _currentIsLocal = Boolean(local);
  if (subscription !== undefined) _currentIsSubscription = Boolean(subscription);
}

const _pricedModels = new Set();

function showSessionCost(used, outputTok, cache, turnCost) {
  const costEl = document.getElementById("costText");
  if (!costEl) return;
  const { model, costRates, local: isLocal, subscription: isSubscription } = turnCost ?? {
    model: _currentModel, costRates: _currentCostRates, local: _currentIsLocal, subscription: _currentIsSubscription,
  };
  const billed = !isLocal && !isSubscription;
  if (!billed && !turnCost) costEl.style.display = "none";
  if (!billed || !(used > 0)) return;
  costEl.style.display = "inline";
  if (!costRates) {
    costEl.textContent = "—";
    costEl.title = t("ctx_cost_unavailable");
    return;
  }
  const cacheRead = Math.max(0, cache?.read ?? 0);
  const cacheWrite = Math.max(0, cache?.write ?? 0);
  const uncached = Math.max(0, used - cacheRead - cacheWrite);
  const rate = (published) => (typeof published === "number" ? published : costRates.in);
  _sessionCost += ((uncached / 1_000_000) * costRates.in)
    + ((cacheRead / 1_000_000) * rate(costRates.cacheRead))
    + ((cacheWrite / 1_000_000) * rate(costRates.cacheWrite))
    + ((outputTok / 1_000_000) * costRates.out);
  _pricedModels.add(model || "unknown");
  costEl.textContent = `~$${_sessionCost.toFixed(4)}`;
  costEl.title = t("ctx_cost_tip", { cost: _sessionCost.toFixed(4), model: [..._pricedModels].join(", ") });
}

function setContextLevel(used, max) {
  _ctxHWM = used;
  const text = document.getElementById("ctxText");
  const fill = document.getElementById("ctxFill");
  const cap = document.getElementById("ctxCap");
  if (!text || !fill || !cap) return 0;
  if (!max || max <= 0) {
    text.textContent = `${used.toLocaleString()} / —`;
    cap.textContent = "";
    fill.style.width = "0%";
    return 0;
  }
  const pct = Math.min(100, (used / max) * 100);
  const roundedPct = Math.round(pct);
  const capPct = window.maxCtxCapacityPct;
  const showCap = typeof capPct === "number" && capPct > 0;
  text.textContent = `${used.toLocaleString()} / ${max.toLocaleString()} · ${roundedPct}%`;
  cap.textContent = showCap ? ` (${capPct}% RAM)` : "";
  text.title = showCap ? t("ctx_capacity_tip", { pct: capPct }) : "";
  fill.style.width = `${pct}%`;
  return roundedPct;
}

function updateContextBar(used, max, outputTok = 0, trackCost = true, cache = null, turnCost = null) {
  if (trackCost) showSessionCost(used, outputTok, cache, turnCost);
  return setContextLevel(Math.max(_ctxHWM, used) + outputTok, max);
}
function resetContextBar(max = 0) {
  setContextLevel(0, max);
}
window.setContextLevel = setContextLevel;
window.updateContextBar = updateContextBar;
window.resetContextBar = resetContextBar;
window.setCostProvider = setCostProvider;
