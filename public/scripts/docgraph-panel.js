(() => {
  const { escapeHtml, get, option, lastPart } = window.GraphPanel;

  const MIME_LABEL = {
    "application/pdf": "PDF",
    "text/markdown": "MD",
    "text/plain": "TXT",
    "text/x-rst": "RST",
    "text/html": "HTML",
    "message/rfc822": "EML",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "DOCX",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "XLSX",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PPTX",
  };
  const mimeLabel = (m) => MIME_LABEL[m] || (m ? m.split("/").pop() : "doc");

  const graph = window.GraphPanel.create({
    kind: "docgraph",
    prefix: "dg",
    filters: { folder: "dgFolderSelect", mime: "dgMimeSelect" },
    counts: ["docs", "chunks"],
    texts: {
      repoNoun: "folder",
      matchNoun: "documents",
      listLabel: "Indexed folders",
      searchHint: "Type above to search across these documents.",
      emptyHtml: `No documents indexed yet. Pick a folder below to index it,
           or set <code>APERIO_DOCGRAPH=on</code> in <code>.env</code> for live watching.`,
      removeTitle: "Remove indexed folder",
      pathPlaceholder: "/abs/path/to/documents",
      unavailableHtml: `
        The document graph requires the SQLite or Postgres backend.
        Set <code>DB_BACKEND=sqlite</code> (zero-config) or <code>DB_BACKEND=postgres</code>,
        then index a folder below.
      `,
    },
    fillFilters(repos) {
      const mimes = [...new Set(repos.flatMap((repo) => Object.keys(repo.by_mime || {})))];
      mimes.sort((a, b) => (a < b ? -1 : 1));
      document.getElementById("dgFolderSelect").innerHTML = option("", "All folders")
        + repos.map((repo) => option(repo.root_path, lastPart(repo.root_path))).join("");
      document.getElementById("dgMimeSelect").innerHTML = option("", "All types")
        + mimes.map((mime) => option(mime, mimeLabel(mime))).join("");
    },
    repoExtraHtml(repo) {
      const types = Object.entries(repo.by_mime || {})
        .map(([mime, n]) => `${escapeHtml(mimeLabel(mime))} ${escapeHtml(String(n))}`).join(" · ");
      return types ? `<div>${types}</div>` : "";
    },
    matchHtml: (m) => `
          <div class="cg-match" data-path="${escapeHtml(m.document.rel_path)}" data-chunk="${escapeHtml(String(m.chunk_id))}" data-root="${escapeHtml(m.document.root_path)}">
            <div><span class="cg-match-kind">${escapeHtml(mimeLabel(m.document.mime))}</span><span class="cg-match-name">${escapeHtml(m.document.rel_path)}</span></div>
            <div class="cg-match-path">${escapeHtml(m.section.heading || "—")}</div>
            <div class="cg-match-sig">${escapeHtml(m.snippet || "")}</div>
          </div>`,
    openMatch: ({ path, chunk, root }) => graph.showDetail(() => documentHtml(path, chunk, root)),
  });

  async function documentHtml(relPath, chunkId, rootPath) {
    const params = new URLSearchParams({ path: relPath, chunk_id: chunkId });
    if (rootPath) params.set("folder", rootPath);
    const ctx = await get(`/api/docgraph/context?${params}`);
    return `<div class="cg-symbol-title">${escapeHtml(ctx.path)}</div>
          <div class="cg-symbol-sub">${escapeHtml(ctx.repo || "")}${ctx.heading ? " · " + escapeHtml(ctx.heading) : ""}</div>
          ${ctx.text ? graph.sourceHtml(ctx.text, { copyTitle: "Copy text", sourceClass: "cg-source dg-source" }) : '<div class="cg-empty">No text stored for this section.</div>'}`;
  }

  window.toggleDocgraphPanel = graph.toggle;
})();
