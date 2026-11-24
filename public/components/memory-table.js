// @ts-check
// public/components/memory-table.js - <aperio-memories>: the memory table dialog
// (spec S3.4 §2; opened from the sidebar since S3.4b). It reads store `memories`, `chat` (busy) and
// `connection`, and asks the memory service to act. It never sees the socket.
// Built with createElement / textContent only: memory text is never parsed as HTML.
// Rows are kept by id and rebuilt only when what they show changed; the filter
// only hides rows. Two bits of view state stay here, as the composer's draft does:
// the "Delete?" row and the edit box drafts (both bounded by the rows shown).

import { visibleRows } from '../state/memory-reducer.js';

const CONTENT_LIMIT = 8000; // the store's content limit (S2.3)
const BUSY = 'Aperio is answering. Edit and delete are off until the turn ends.';

/** @typedef {import('../state/store.js').Store} Store */
/** @typedef {import('../state/memory-reducer.js').Memories} Memories */
/** @typedef {import('../state/memory-reducer.js').MemoryRow} MemoryRow */
/** @typedef {import('../services/memory-service.js').MemoryApi} MemoryApi */

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag @param {string} [className] @param {string} [text]
 * @returns {HTMLElementTagNameMap[K]}
 */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** @param {string} label @param {string} className @param {() => void} onClick @param {boolean} [disabled] */
function button(label, className, onClick, disabled = false) {
  const b = el('button', className, label);
  b.type = 'button';
  b.disabled = disabled;
  b.addEventListener('click', onClick);
  return b;
}

/** @param {string} iso */
const day = (iso) => String(iso ?? '').slice(0, 10);

export class MemoryTable extends HTMLElement {
  constructor() {
    super();
    const preset = /** @type {{ store?: Store, memories?: MemoryApi }} */ (/** @type {unknown} */ (this));
    /** @type {Store | null} */
    this.store = preset.store ?? null;
    /** @type {MemoryApi | null} */
    this.memories = preset.memories ?? null;
    /** @type {Array<() => void>} */
    this.offs = [];
    this.built = false;
    /** @type {HTMLDialogElement | null} */
    this.dialog = null;
    /** @type {Record<string, HTMLElement>} */
    this.parts = {};
    /** One row per id, rebuilt when its key changes. Bounded by MAX_ROWS. @type {Map<string, { tr: HTMLTableRowElement, key: string }>} */
    this.rowViews = new Map();
    /** @type {string[]} */
    this.order = [];
    /** @type {string | null} the row that asks "Delete?" */
    this.confirming = null;
    /** Edit box text by id, kept across re-renders (a refused save keeps the text). @type {Map<string, string>} */
    this.drafts = new Map();
    /** The row scrolled into view for this open (S3.4b). @type {string | null} */
    this.scrolledTo = null;
  }

  connectedCallback() {
    this.release();
    if (!this.built) this.build();
    const store = this.store;
    if (!store) return;
    for (const key of ['memories', 'chat', 'connection']) this.offs.push(store.subscribe(key, () => this.render()));
    this.render();
  }

  disconnectedCallback() {
    this.release();
  }

  release() {
    for (const off of this.offs) off();
    this.offs = [];
  }

  build() {
    this.built = true;
    // S3.4b: the table opens from the sidebar ("Table", or a click on one memory).
    const dialog = el('dialog');
    dialog.setAttribute('aria-label', 'Memories');
    // Esc or the close button: the store follows the dialog.
    dialog.addEventListener('close', () => { if (this.state()?.open) this.memories?.close(); });
    // A click on the backdrop lands on the dialog itself.
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

    const head = el('div', 'mem-head');
    const count = el('span', 'mem-count');
    head.append(el('span', 'mem-title', 'Memories'), count, button('×', 'mem-close', () => dialog.close()));
    head.lastElementChild?.setAttribute('aria-label', 'Close');

    const tools = el('div', 'mem-tools');
    const filter = el('input', 'mem-filter');
    filter.type = 'search';
    filter.placeholder = 'Filter by type, title or text';
    filter.setAttribute('aria-label', 'Filter memories');
    filter.addEventListener('input', () => this.memories?.filter(filter.value));
    const info = el('span', 'mem-filter-info');
    const banners = el('div', 'mem-banners');
    tools.append(filter, info, banners);

    const body = el('div', 'mem-body');
    const empty = el('p', 'mem-empty');
    const table = el('table');
    const thead = el('thead');
    const hr = el('tr');
    for (const [cls, label] of [['col-type', 'Type'], ['', 'Memory'], ['col-date', 'Date'], ['col-act', '']]) {
      hr.append(el('th', cls, label));
    }
    thead.append(hr);
    const tbody = el('tbody');
    table.append(thead, tbody);
    body.append(empty, table);

    const foot = el('div', 'mem-foot', "Newest first · up to 200 rows · edits and deletes run the same checks as the model's tools");
    dialog.append(head, tools, body, foot);
    this.append(dialog);
    this.dialog = dialog;
    this.parts = { count, filter, info, banners, empty, table, tbody };
  }

  /** @returns {Memories | undefined} */
  state() {
    return /** @type {Memories | undefined} */ (this.store?.get('memories'));
  }

  render() {
    const s = this.state();
    const dialog = this.dialog;
    if (!s || !dialog) return;
    if (!s.open) {
      if (dialog.open) dialog.close();
      this.confirming = null;
      this.drafts.clear();
      this.scrolledTo = null;
      return;
    }
    if (!dialog.open) dialog.showModal();

    const busy = Boolean(/** @type {{ busy?: boolean } | undefined} */ (this.store?.get('chat'))?.busy);
    const offline = this.store?.get('connection') !== 'open';
    const { count, filter, info, banners, empty, table, tbody } = this.parts;

    count.textContent = String(s.total);
    if (/** @type {HTMLInputElement} */ (filter).value !== s.filter) /** @type {HTMLInputElement} */ (filter).value = s.filter;
    const shown = visibleRows(s);
    info.textContent = s.filter.trim() ? shown.length + ' of ' + s.rows.length : '';

    /** @type {HTMLElement[]} */
    const notes = [];
    if (busy) notes.push(el('div', 'mem-banner', BUSY));
    if (s.total > s.rows.length) notes.push(el('div', 'mem-banner', 'Showing the newest ' + s.rows.length + ' of ' + s.total + '.'));
    if (s.error && s.error.id === null) notes.push(el('div', 'mem-error', s.error.message));
    banners.replaceChildren(...notes);

    const none = s.rows.length === 0;
    empty.hidden = !none;
    table.hidden = none;
    empty.textContent = s.loading ? 'Loading…' : 'Nothing saved yet.';

    const locked = busy || offline || s.pending !== null;
    const live = new Set();
    for (const row of s.rows) {
      live.add(row.id);
      const key = this.rowKey(row, s, locked);
      const view = this.rowViews.get(row.id);
      if (view && view.key === key) continue;
      const tr = this.buildRow(row, s, locked);
      if (view) view.tr.replaceWith(tr);
      this.rowViews.set(row.id, { tr, key });
    }
    for (const [id, view] of this.rowViews) {
      if (live.has(id)) continue;
      view.tr.remove();
      this.rowViews.delete(id);
      this.drafts.delete(id);
    }
    const ids = s.rows.map((r) => r.id);
    if (ids.length !== this.order.length || ids.some((id, i) => id !== this.order[i])) {
      tbody.replaceChildren(...ids.map((id) => /** @type {{ tr: HTMLTableRowElement }} */ (this.rowViews.get(id)).tr));
      this.order = ids;
    }
    const pass = new Set(shown.map((r) => r.id));
    for (const [id, { tr }] of this.rowViews) tr.hidden = !pass.has(id);
    // Opened from a sidebar click: bring that row into view, once per open.
    const focusView = s.focus ? this.rowViews.get(s.focus) : undefined;
    if (focusView && this.scrolledTo !== s.focus) {
      this.scrolledTo = s.focus;
      focusView.tr.scrollIntoView({ block: 'center' });
    }
  }

  /** What a row shows; the row is rebuilt only when this changes. @param {MemoryRow} r @param {Memories} s @param {boolean} locked */
  rowKey(r, s, locked) {
    const pending = s.pending?.id === r.id ? s.pending.op : '';
    const error = s.error?.id === r.id ? s.error.message : '';
    return [r.type, r.title, r.content, r.createdAt, s.editing === r.id, pending, error, locked, this.confirming === r.id, s.focus === r.id].join('\u{1f}');
  }

  /** @param {MemoryRow} r @param {Memories} s @param {boolean} locked */
  buildRow(r, s, locked) {
    const api = this.memories;
    const tr = el('tr');
    const pending = s.pending?.id === r.id ? s.pending.op : null;
    tr.className = [pending === 'delete' ? 'is-pending' : '', s.focus === r.id ? 'is-focus' : ''].filter(Boolean).join(' ');

    const typeCell = el('td', 'col-type');
    typeCell.append(el('span', 'mem-type', r.type));

    const main = el('td');
    main.append(el('div', 'mem-row-title', r.title));
    const act = el('td', 'col-act');

    if (s.editing === r.id) {
      const box = el('textarea', 'mem-edit');
      box.maxLength = CONTENT_LIMIT;
      box.value = this.drafts.get(r.id) ?? r.content;
      box.setAttribute('aria-label', 'Memory text');
      const meta = el('div', 'mem-edit-meta');
      const counter = el('span', '', box.value.length + ' / ' + CONTENT_LIMIT);
      meta.append(el('span', '', "Saved through the same checks as the model's update."), counter);
      box.addEventListener('input', () => {
        this.drafts.set(r.id, box.value);
        counter.textContent = box.value.length + ' / ' + CONTENT_LIMIT;
      });
      main.append(box, meta);
      if (pending === 'edit') {
        act.append(el('span', 'mem-state', 'Saving…'));
      } else {
        act.append(
          button('Save', 'mem-btn is-primary', () => api?.edit(r.id, box.value), locked),
          button('Cancel', 'mem-btn', () => { this.drafts.delete(r.id); api?.cancelEdit(); }),
        );
      }
      queueMicrotask(() => { if (box.isConnected && !pending) box.focus(); });
    } else {
      const text = el('div', 'mem-row-text', r.content);
      text.addEventListener('click', () => text.classList.toggle('is-full'));
      main.append(text);
      if (pending === 'delete') {
        act.append(el('span', 'mem-state', 'Deleting…'));
      } else if (this.confirming === r.id) {
        act.append(
          el('span', 'mem-ask', 'Delete?'),
          button('Yes', 'mem-btn is-danger-solid', () => { this.confirming = null; if (!api?.drop(r.id)) this.render(); }, locked),
          button('No', 'mem-btn', () => { this.confirming = null; this.render(); }),
        );
      } else {
        act.append(
          button('Edit', 'mem-btn', () => { this.confirming = null; this.drafts.delete(r.id); api?.beginEdit(r.id); }, locked),
          button('Delete', 'mem-btn is-danger', () => { this.confirming = r.id; this.render(); }, locked),
        );
      }
    }
    if (s.error?.id === r.id) main.append(el('div', 'mem-error', s.error.message));

    tr.append(typeCell, main, el('td', 'col-date', day(r.createdAt)), act);
    return tr;
  }
}
