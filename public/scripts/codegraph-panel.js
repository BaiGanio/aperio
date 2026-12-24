(() => {
  const { escapeHtml, get, option, lastPart } = window.GraphPanel;
  const repoSel = () => document.getElementById("cgRepoSelect");

  const graph = window.GraphPanel.create({
    kind: "codegraph",
    prefix: "cg",
    filters: { kind: "cgKindSelect", repo: "cgRepoSelect" },
    counts: ["files", "symbols"],
    texts: {
      repoNoun: "repo",
      matchNoun: "symbols",
      listLabel: "Indexed repos",
      searchHint: "Type above to search symbols across these repos.",
      emptyHtml: `No repos indexed yet. Pick a folder below to graph it,
           or set <code>APERIO_CODEGRAPH=on</code> in <code>.env</code> for live watching.`,
      removeTitle: "Remove indexed repository",
      pathPlaceholder: "/abs/path/to/project",
      unavailableHtml: `
        The code graph requires the SQLite or Postgres backend.
        Set <code>DB_BACKEND=sqlite</code> (zero-config) or <code>DB_BACKEND=postgres</code>,
        then <code>node lib/codegraph/indexer.js .</code>
      `,
    },
    fillFilters(repos) {
      const names = repos.map((repo) => lastPart(repo.root_path));
      repoSel().innerHTML = option("", "All repos") + names.map((name) => option(name, name)).join("");
    },
    matchHtml: (m) => `
          <div class="cg-match" data-qualified="${escapeHtml(m.qualified)}">
            <div><span class="cg-match-kind">${escapeHtml(m.kind)}</span><span class="cg-match-name">${escapeHtml(m.name)}</span></div>
            <div class="cg-match-path">${escapeHtml(m.path)} : ${escapeHtml(String(m.start_line))}-${escapeHtml(String(m.end_line))}</div>
            ${m.signature ? `<div class="cg-match-sig">${escapeHtml(m.signature)}</div>` : ""}
          </div>`,
    openMatch: ({ qualified }) => openSymbol(qualified),
  });

  const edgeHtml = (e) => `
        <div class="cg-edge" data-qualified="${escapeHtml(e.qualified)}">
          <div>${escapeHtml(e.kind)} · ${escapeHtml(e.name)}</div>
          <div class="cg-edge-path">${escapeHtml(e.path)} : ${escapeHtml(String(e.line ?? "?"))}</div>
        </div>`;

  const edgesHtml = (label, edges, emptyText) => `
          <div class="cg-section-label">${label} (${edges.length})</div>
          ${edges.length ? `<div class="cg-edges">${edges.map(edgeHtml).join("")}</div>` : `<div class="cg-empty">${emptyText}</div>`}`;

  async function symbolHtml(qualified) {
    const query = `qualified=${encodeURIComponent(qualified)}`;
    const [ctx, callers, callees] = await Promise.all([
      get(`/api/codegraph/context?${query}`),
      get(`/api/codegraph/callers?${query}`),
      get(`/api/codegraph/callees?${query}`),
    ]);
    const others = (edges) => (edges || []).filter((e) => e.qualified !== qualified);
    return `<div class="cg-symbol-title">${escapeHtml(ctx.qualified)}</div>
          <div class="cg-symbol-sub">${escapeHtml(ctx.kind)} · ${escapeHtml(ctx.path)} : ${escapeHtml(ctx.lines)}</div>
          ${ctx.doc ? `<div class="cg-symbol-doc">${escapeHtml(ctx.doc)}</div>` : ""}
          ${ctx.source ? graph.sourceHtml(ctx.source, { copyTitle: "Copy source" }) : ""}
          ${edgesHtml("Callers", others(callers.callers), "No known callers in the indexed repos.")}
          ${edgesHtml("Callees", others(callees.callees), "No outbound calls resolved to indexed symbols.")}`;
  }

  async function openSymbol(qualified) {
    const detail = await graph.showDetail(() => symbolHtml(qualified));
    detail?.querySelectorAll(".cg-edge").forEach((el) =>
      el.addEventListener("click", () => openSymbol(el.dataset.qualified)));
  }

  window.toggleCodegraphPanel = graph.toggle;

  document.addEventListener("DOMContentLoaded", () => {
    document.getElementById("cgMapOpenBtn")?.addEventListener("click", () => {
      const repo = repoSel().value;
      const url = "/codegraph-atlas" + (repo ? `?repo=${encodeURIComponent(repo)}` : "");
      window.open(url, "_blank", "noopener");
    });
  });
})();
