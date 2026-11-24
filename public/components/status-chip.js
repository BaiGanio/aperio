// @ts-check
// public/components/status-chip.js - <aperio-status>: the connection word + a dot
// (spec S3.2 §2.3). It gets the store as `el.store`; it never sees the socket.
// Text only (textContent). The dot is CSS on [data-state] (layout.css).

/** @typedef {import('../state/store.js').Store} Store */

export class StatusChip extends HTMLElement {
  constructor() {
    super();
    // The store may be set before define() upgrades this element: keep it.
    const preset = /** @type {{ store?: Store }} */ (/** @type {unknown} */ (this)).store;
    /** @type {Store | null} */
    this.store = preset ?? null;
    /** @type {Array<() => void>} */
    this.offs = [];
  }

  connectedCallback() {
    this.release();
    this.setAttribute('role', 'status');
    this.setAttribute('aria-live', 'polite');
    const store = this.store;
    if (!store) return;
    /** @param {unknown} state */
    const show = (state) => {
      const word = String(state);
      this.dataset.state = word;
      this.textContent = word;
    };
    show(store.get('connection'));
    this.offs.push(store.subscribe('connection', show));
  }

  disconnectedCallback() {
    this.release();
  }

  /** Drop every subscription this element holds. */
  release() {
    for (const off of this.offs) off();
    this.offs = [];
  }
}
