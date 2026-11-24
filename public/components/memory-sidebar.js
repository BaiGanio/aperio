// @ts-check
// public/components/memory-sidebar.js - <aperio-sidebar>: memories beside the chat,
// grouped by type as in v1 (spec S3.4b, decision 2b). It reads store `memories` and
// `sidebar`; it never writes a memory: a click opens the S3.4 table on that row.
// Built with createElement / textContent only. It reflects data-open / data-drawer on
// itself; the frame CSS reads them. It never sees the socket.

import { visibleRows } from '../state/memory-reducer.js';
import { groupRows } from '../lib/memory-groups.js';

const NARROW = '(max-width: 860px)';

/** @typedef {import('../state/store.js').Store} Store */
/** @typedef {import('../state/memory-reducer.js').Memories} Memories */
/** @typedef {import('../state/memory-reducer.js').MemoryRow} MemoryRow */
/** @typedef {import('../services/sidebar-service.js').Sidebar} Sidebar */
/** @typedef {import('../services/sidebar-service.js').SidebarApi} SidebarApi */
/** @typedef {{ open(): void, openAt(id: string): void, filter(text: string): void }} MemoryLook */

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

/** "today", or "10 Nov". @param {string} iso */
function shortDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  if (d.toDateString() === new Date().toDateString()) return 'today';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

export const isNarrow = () => typeof matchMedia === 'function' && matchMedia(NARROW).matches;

export class MemorySidebar extends HTMLElement {
  constructor() {
    super();
    const preset = /** @type {Record<string, any>} */ (/** @type {unknown} */ (this));
    /** @type {Store | null} */
    this.store = preset.store ?? null;
    /** @type {MemoryLook | null} */
    this.memories = preset.memories ?? null;
    /** @type {SidebarApi | null} */
    this.sidebar = preset.sidebar ?? null;
    /** The header toggle, so aria-expanded follows the state. @type {HTMLElement | null} */
    this.toggleButton = preset.toggleButton ?? null;
    /** @type {Array<() => void>} */
    this.offs = [];
    this.built = false;
    /** @type {Record<string, HTMLElement>} */
    this.parts = {};
    /** @param {KeyboardEvent} e */
    this.onKey = (e) => {
      if (e.key === 'Escape' && this.side()?.drawer) this.sidebar?.closeDrawer();
    };
  }

  connectedCallback() {
    this.release();
    if (!this.built) this.build();
    document.addEventListener?.('keydown', this.onKey);
    const store = this.store;
    if (!store) return;
    for (const key of ['memories', 'sidebar']) this.offs.push(store.subscribe(key, () => this.render()));
    this.render();
  }

  disconnectedCallback() {
    this.release();
  }

  release() {
    for (const off of this.offs) off();
    this.offs = [];
    document.removeEventListener?.('keydown', this.onKey);
  }

  build() {
    this.built = true;
    this.setAttribute('aria-label', 'Memories');
    const head = el('div', 'sb-head');
    const count = el('span', 'sb-count', '0');
    const table = el('button', 'sb-table', 'Table');
    table.type = 'button';
    table.addEventListener('click', () => this.memories?.open());
    head.append(el('span', 'sb-title', 'Memories'), count, table);

    const filter = el('input', 'sb-filter');
    filter.type = 'search';
    filter.placeholder = 'Filter memories';
    filter.setAttribute('aria-label', 'Filter memories');
    filter.addEventListener('input', () => this.memories?.filter(filter.value));

    const list = el('div', 'sb-list');
    const foot = el('div', 'sb-foot', 'Click a memory to edit or delete it in the table.');
    this.append(head, filter, list, foot);
    this.parts = { count, filter, list };
  }

  /** @returns {Sidebar | undefined} */
  side() {
    return /** @type {Sidebar | undefined} */ (this.store?.get('sidebar'));
  }

  render() {
    const m = /** @type {Memories | undefined} */ (this.store?.get('memories'));
    const side = this.side();
    if (!m || !side) return;
    this.setAttribute('data-open', String(side.open));
    this.setAttribute('data-drawer', String(side.drawer));
    this.toggleButton?.setAttribute('aria-expanded', String(isNarrow() ? side.drawer : side.open));

    const { count, filter, list } = this.parts;
    count.textContent = String(m.total);
    const input = /** @type {HTMLInputElement} */ (filter);
    if (input.value !== m.filter) input.value = m.filter;

    const filtering = m.filter.trim() !== '';
    const rows = visibleRows(m);
    /** @type {HTMLElement[]} */
    const out = [];
    if (m.error && m.error.id === null) out.push(el('p', 'sb-error', m.error.message));
    if (!m.loaded) out.push(el('p', 'sb-empty', 'Loading…'));
    else if (m.rows.length === 0) out.push(el('p', 'sb-empty', 'Nothing saved yet. Tell Aperio something worth keeping.'));
    else if (rows.length === 0) out.push(el('p', 'sb-empty', 'No memory matches.'));
    for (const g of groupRows(rows, { expanded: side.expanded, filtering })) {
      const closed = side.closed.includes(g.type) && !filtering;
      const section = el('section', closed ? 'sb-group is-closed' : 'sb-group');
      const headBtn = el('button', 'sb-group-head');
      headBtn.type = 'button';
      headBtn.setAttribute('aria-expanded', String(!closed));
      const icon = el('span', 'sb-group-icon', g.icon);
      icon.setAttribute('aria-hidden', 'true');
      const chev = el('span', 'sb-chev', '▾');
      chev.setAttribute('aria-hidden', 'true');
      headBtn.append(icon, g.label, el('span', 'sb-group-count', String(g.count)), chev);
      headBtn.addEventListener('click', () => this.sidebar?.toggleGroup(g.type));
      const body = el('div', 'sb-group-body');
      for (const r of g.rows) body.append(this.item(r, m.fresh[r.id]));
      if (g.hidden > 0) {
        const more = el('button', 'sb-more', 'Show ' + g.hidden + ' more');
        more.type = 'button';
        more.addEventListener('click', () => this.sidebar?.showMore(g.type));
        body.append(more);
      }
      section.append(headBtn, body);
      out.push(section);
    }
    list.replaceChildren(...out);
  }

  /** @param {MemoryRow} r @param {'saved' | 'changed' | undefined} mark */
  item(r, mark) {
    const b = el('button', mark ? 'sb-item is-new' : 'sb-item');
    b.type = 'button';
    const meta = el('div', 'sb-item-meta');
    meta.append(el('span', '', shortDate(r.createdAt)));
    if (mark) meta.append(el('span', '', mark === 'saved' ? '· just saved' : '· just changed'));
    b.append(el('div', 'sb-item-title', r.title), el('div', 'sb-item-text', r.content), meta);
    b.addEventListener('click', () => {
      this.sidebar?.closeDrawer();
      this.memories?.openAt(r.id);
    });
    return b;
  }
}
