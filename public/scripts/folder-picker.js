(() => {
  const byId = (id) => document.getElementById(id);
  let latestLoad = 0;
  let current = null;

  function icon(name) {
    const el = document.createElement("i");
    el.className = `bi ${name}`;
    el.setAttribute("aria-hidden", "true");
    return el;
  }

  function textElement(tag, text) {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  }

  function button(label, className, path) {
    const el = textElement("button", label);
    el.type = "button";
    el.className = className;
    el.addEventListener("click", () => load(path));
    return el;
  }

  function showNote(text) {
    const note = textElement("div", text);
    note.className = "folder-note";
    byId("folderPickerList").append(note);
  }

  function renderCrumbs(crumbs) {
    const nodes = crumbs.flatMap(({ name, path }, i) => {
      const isLast = i === crumbs.length - 1;
      const crumb = isLast ? textElement("span", name) : button(name, "folder-crumb", path);
      if (isLast) crumb.setAttribute("aria-current", "true");
      return i > 1 ? [textElement("i", "/"), crumb] : [crumb];
    });
    byId("folderPickerCrumbs").replaceChildren(...nodes);
  }

  function folderRow({ name, path, canOpen }) {
    const row = button("", "folder-row", path);
    row.disabled = !canOpen;
    const label = textElement("span", name);
    label.title = name;
    const end = canOpen ? icon("bi-chevron-right") : textElement("small", t("folder_pick_no_access"));
    row.append(icon("bi-folder"), label, end);
    return row;
  }

  function render({ path, crumbs, folders, limitedTo }) {
    current = path;
    renderCrumbs(crumbs);
    const list = byId("folderPickerList");
    list.replaceChildren(...folders.map(folderRow));
    list.scrollTop = 0;
    if (!folders.length) showNote(t("folder_pick_empty"));
    if (limitedTo) showNote(t("folder_pick_more", { n: limitedTo }));
    byId("folderPickerUse").disabled = false;
    (list.querySelector(".folder-row:enabled") ?? byId("folderPickerUse")).focus();
  }

  async function load(path) {
    const thisLoad = ++latestLoad;
    byId("folderPickerUse").disabled = true;
    const query = path === undefined ? "" : `?${new URLSearchParams({ path })}`;
    const data = await fetch(`/api/folders${query}`)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null);
    if (thisLoad !== latestLoad) return;
    if (data) return render(data);
    byId("folderPickerList").replaceChildren();
    showNote(t("folder_pick_error"));
  }

  function browseServerFolders() {
    const dialog = byId("folderPicker");
    byId("folderPickerTitle").textContent = t("folder_pick_title", { host: location.hostname });
    byId("folderPickerCrumbs").replaceChildren();
    byId("folderPickerList").replaceChildren();
    current = null;
    dialog.returnValue = "";
    dialog.showModal();
    load();
    return new Promise((resolve) => {
      dialog.addEventListener("close", () => {
        latestLoad++;
        resolve(dialog.returnValue === "use" ? current : null);
      }, { once: true });
    });
  }

  async function pickFolder() {
    const res = await fetch("/api/pick-folder", { method: "POST" });
    if (res.status === 501) return browseServerFolders();
    const { path, error } = await res.json();
    if (error) throw new Error(error);
    return path;
  }

  window.pickFolderInto = async (input, showError) => {
    try {
      const path = await pickFolder();
      if (!path) return;
      input.value = path;
      input.focus();
    } catch (err) {
      showError(`Folder picker unavailable: ${err.message}`);
    }
  };

  byId("folderPicker").addEventListener("keydown", (event) => event.stopPropagation());
  byId("folderPicker").addEventListener("click", (event) => event.stopPropagation());
})();
