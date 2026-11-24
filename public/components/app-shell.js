// @ts-check
// public/components/app-shell.js - <aperio-app>: the page frame (spec S3.2 §2.2).
// header: logo, <aperio-status>, an empty actions slot (S3.5 settings, S3.6 theme);
// main: the empty state (S3.3 puts the chat there). Built once with createElement,
// never innerHTML. It holds no subscription itself: it hands its store to the chip.

/** @typedef {import('../state/store.js').Store} Store */
/** @typedef {import('./status-chip.js').StatusChip} StatusChip */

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

    const header = el('header', 'app-header');
    header.append(logo, status, el('div', 'app-actions'));

    const main = el('main', 'app-main');
    main.append(el('p', 'app-empty', 'Ask anything.'));

    this.append(header, main);
  }
}
