// @ts-check
// public/components/app-shell.js - <aperio-app>: the page frame (spec S3.2 §2.2).
// header: sidebar toggle (S3.4b), logo, <aperio-status>, the actions slot (<aperio-settings> S3.5, S3.6 theme);
// body: <aperio-sidebar> (S3.4b), the drawer backdrop, <aperio-memories> (the S3.4 table dialog), and
// main: <aperio-chat> + <aperio-composer> (S3.3). Built once with createElement,
// never innerHTML. It holds no subscription itself: it hands the store (and the
// chat service) to the parts it builds.

/** @typedef {import('../state/store.js').Store} Store */
/** @typedef {import('./status-chip.js').StatusChip} StatusChip */
/** @typedef {{ say(text: string): boolean, stop(): boolean }} ChatApi */
/** @typedef {import('../services/memory-service.js').MemoryApi} MemoryApi */
/** @typedef {import('../services/sidebar-service.js').SidebarApi} SidebarApi */
/** @typedef {import('../services/settings-service.js').SettingsApi} SettingsApi */

import { isNarrow } from './memory-sidebar.js';

/**
 * @param {string} tag
 * @param {string} className
 * @param {string} [text]
 */
function el(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class AppShell extends HTMLElement {
  constructor() {
    super();
    // main.js may set `store` before define() upgrades this element: keep it.
    const preset = /** @type {{ store?: Store }} */ (/** @type {unknown} */ (this)).store;
    /** @type {Store | null} */
    this.store = preset ?? null;
    /** @type {ChatApi | null} */
    this.chat = /** @type {{ chat?: ChatApi }} */ (/** @type {unknown} */ (this)).chat ?? null;
    /** @type {MemoryApi | null} */
    this.memories = /** @type {{ memories?: MemoryApi }} */ (/** @type {unknown} */ (this)).memories ?? null;
    /** @type {SidebarApi | null} */
    this.sidebar = /** @type {{ sidebar?: SidebarApi }} */ (/** @type {unknown} */ (this)).sidebar ?? null;
    /** @type {SettingsApi | null} */
    this.settings = /** @type {{ settings?: SettingsApi }} */ (/** @type {unknown} */ (this)).settings ?? null;
    this.built = false;
  }

  connectedCallback() {
    if (this.built) return; // moved in the page: the frame is already there
    this.built = true;

    const mark = el('span', 'app-logo-mark', 'A');
    mark.setAttribute('aria-hidden', 'true');
    const logo = el('div', 'app-logo');
    logo.append(mark, el('span', 'app-logo-name', 'Aperio'));

    const status = /** @type {StatusChip} */ (document.createElement('aperio-status'));
    status.store = this.store;

    // S3.4b: the sidebar toggle. On a phone it opens the drawer; wide, it shows / hides the column.
    const toggle = el('button', 'app-toggle', '☰');
    toggle.setAttribute('type', 'button');
    toggle.setAttribute('aria-label', 'Show or hide memories');
    toggle.addEventListener('click', () => this.sidebar?.toggle(isNarrow()));

    // S3.5: the settings button + dialog live in the actions slot (S3.6 adds theme).
    const settingsPanel = /** @type {HTMLElement & { store: Store | null, settings: SettingsApi | null }} */ (document.createElement('aperio-settings'));
    settingsPanel.store = this.store;
    settingsPanel.settings = this.settings;
    const actions = el('div', 'app-actions');
    actions.append(settingsPanel);
    const header = el('header', 'app-header');
    header.append(toggle, logo, status, actions);

    const sidebar = /** @type {HTMLElement & Record<string, unknown>} */ (document.createElement('aperio-sidebar'));
    Object.assign(sidebar, { store: this.store, memories: this.memories, sidebar: this.sidebar, toggleButton: toggle });
    const scrim = el('div', 'sb-scrim');
    scrim.addEventListener('click', () => this.sidebar?.closeDrawer());
    const memoryTable = /** @type {HTMLElement & { store: Store | null, memories: MemoryApi | null }} */ (document.createElement('aperio-memories'));
    memoryTable.store = this.store;
    memoryTable.memories = this.memories;

    const chat = /** @type {HTMLElement & { store: Store | null }} */ (document.createElement('aperio-chat'));
    chat.store = this.store;
    const composer = /** @type {HTMLElement & { store: Store | null, chat: ChatApi | null }} */ (document.createElement('aperio-composer'));
    composer.store = this.store;
    composer.chat = this.chat;
    const main = el('main', 'app-main');
    main.append(chat, composer);
    const body = el('div', 'app-body');
    body.append(sidebar, scrim, memoryTable, main);

    this.append(header, body);
  }
}
