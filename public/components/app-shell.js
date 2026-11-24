// @ts-check
// public/components/app-shell.js - <aperio-app>: the page frame (spec S3.2 §2.2).
// header: logo, <aperio-status>, the actions slot: <aperio-memories> (S3.4), later S3.5 settings, S3.6 theme;
// main: <aperio-chat> + <aperio-composer> (S3.3). Built once with createElement,
// never innerHTML. It holds no subscription itself: it hands the store (and the
// chat service) to the parts it builds.

/** @typedef {import('../state/store.js').Store} Store */
/** @typedef {import('./status-chip.js').StatusChip} StatusChip */
/** @typedef {{ say(text: string): boolean, stop(): boolean }} ChatApi */
/** @typedef {import('../services/memory-service.js').MemoryApi} MemoryApi */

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

    const memoryTable = /** @type {HTMLElement & { store: Store | null, memories: MemoryApi | null }} */ (document.createElement('aperio-memories'));
    memoryTable.store = this.store;
    memoryTable.memories = this.memories;
    const actions = el('div', 'app-actions');
    actions.append(memoryTable);

    const header = el('header', 'app-header');
    header.append(logo, status, actions);

    const chat = /** @type {HTMLElement & { store: Store | null }} */ (document.createElement('aperio-chat'));
    chat.store = this.store;
    const composer = /** @type {HTMLElement & { store: Store | null, chat: ChatApi | null }} */ (document.createElement('aperio-composer'));
    composer.store = this.store;
    composer.chat = this.chat;
    const main = el('main', 'app-main');
    main.append(chat, composer);

    this.append(header, main);
  }
}
