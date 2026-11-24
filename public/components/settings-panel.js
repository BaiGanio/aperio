// @ts-check
// public/components/settings-panel.js - <aperio-settings>: the header button and the
// settings dialog (spec S3.5 §2; preview approved 2026-11-24). It reads store `settings`
// and `connection`, and asks the settings service to act. It never sees the socket.
// Built with createElement / textContent only. One row per key, rebuilt only when
// what it shows changed. View state kept here: the text box drafts (bounded by the rows).

import { restartCount } from '../state/settings-reducer.js';

/** @typedef {import('../state/store.js').Store} Store */
/** @typedef {import('../state/settings-reducer.js').Settings} Settings */
/** @typedef {import('../state/settings-reducer.js').SettingRow} SettingRow */
/** @typedef {import('../services/settings-service.js').SettingsApi} SettingsApi */

const SOURCE_LABEL = Object.freeze(/** @type {Record<string, string>} */ ({ db: 'saved', env: '.env', default: 'default' }));
const BOOL_ON = new Set(['on', 'true', '1', 'yes']);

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

/** "LLAMACPP_START_TIMEOUT_MS" -> "llama.cpp start timeout ms". @param {string} key */
export function labelOf(key) {
  const s = key.replace(/^LLAMACPP_/, 'llama.cpp ').replace(/_/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Help without the "Spec S2.6." / "Step S3.4c." tails meant for developers. @param {string} help */
export function helpOf(help) {
  return String(help ?? '')
    .replace(/\s*Spec S[\d.]+, back in S[\d.]+ rev \d+\.?/g, '')
    .replace(/\s*(Spec|Step) S[\d.]+[a-z]?\.?$/, '')
    .trim();
}

/** The value the next start will use, as far as the dialog knows it. @param {SettingRow} r */
export function shownValue(r) {
  if (r.secret) return '';
  if (r.saved !== undefined) return r.saved;
  return r.source === 'default' ? String(r.default ?? '') : String(r.running ?? '');
}

export class SettingsPanel extends HTMLElement {
  constructor() {
    super();
    const preset = /** @type {{ store?: Store, settings?: SettingsApi }} */ (/** @type {unknown} */ (this));
    /** @type {Store | null} */
    this.store = preset.store ?? null;
    /** @type {SettingsApi | null} */
    this.settings = preset.settings ?? null;
    /** @type {Array<() => void>} */
    this.offs = [];
    this.built = false;
    /** @type {HTMLDialogElement | null} */
    this.dialog = null;
    /** @type {Record<string, HTMLElement>} */
    this.parts = {};
    /** One view per key, rebuilt when its key changes. Bounded by the rows (<= 64). @type {Map<string, { node: HTMLElement, key: string }>} */
    this.rowViews = new Map();
    /** @type {string} */
    this.layout = '';
    /** Text box drafts by key while the dialog is open. @type {Map<string, string>} */
    this.drafts = new Map();
  }

  connectedCallback() {
    this.release();
    if (!this.built) this.build();
    const store = this.store;
    if (!store) return;
    for (const key of ['settings', 'connection']) this.offs.push(store.subscribe(key, () => this.render()));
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
    const open = button('⚙ Settings', 'set-open', () => this.settings?.open());
    open.setAttribute('aria-label', 'Settings');

    const dialog = el('dialog');
    dialog.setAttribute('aria-label', 'Settings');
    dialog.addEventListener('close', () => { if (this.state()?.open) this.settings?.close(); });
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

    const head = el('div', 'set-head');
    const sub = el('span', 'set-sub');
    const close = button('×', 'set-close', () => dialog.close());
    close.setAttribute('aria-label', 'Close');
    head.append(el('span', 'set-title', 'Settings'), sub, close);

    const notes = el('div', 'set-notes');
    const banner = el('div', 'set-banner');
    banner.hidden = true;
    const fail = el('div', 'set-error set-dialog-error');
    fail.hidden = true;
    notes.append(banner, fail);

    const body = el('div', 'set-body');
    const foot = el('div', 'set-foot');
    dialog.append(head, notes, body, foot);
    this.append(open, dialog);
    this.dialog = dialog;
    this.parts = { sub, banner, fail, body, foot };
  }

  /** @returns {Settings | undefined} */
  state() {
    return /** @type {Settings | undefined} */ (this.store?.get('settings'));
  }

  render() {
    const s = this.state();
    const dialog = this.dialog;
    if (!s || !dialog) return;
    if (!s.open) {
      if (dialog.open) dialog.close();
      this.drafts.clear();
      return;
    }
    if (!dialog.open) dialog.showModal();

    const offline = this.store?.get('connection') !== 'open';
    const { sub, banner, fail, body, foot } = this.parts;
    sub.textContent = s.loaded ? s.rows.length + ' keys · saved in the Settings DB' : 'Loading…';

    const waiting = restartCount(s);
    banner.hidden = waiting === 0;
    banner.textContent = waiting === 1
      ? '1 saved change waits for a restart. Stop Aperio and run npm start again to apply it.'
      : waiting + ' saved changes wait for a restart. Stop Aperio and run npm start again to apply them.';
    fail.hidden = s.error === null;
    fail.textContent = s.error ?? '';
    foot.textContent = 'Every change applies after a restart · port, host, DB path and allowed folders live in .env only'
      + (s.precedence === 'env' ? ' · APERIO_CONFIG_PRECEDENCE=env: .env wins' : '');

    const locked = offline || s.pending !== null;
    const live = new Set();
    for (const row of s.rows) {
      live.add(row.key);
      if (this.drafts.get(row.key) === shownValue(row) && !s.errors[row.key]) this.drafts.delete(row.key);
      const key = this.rowKey(row, s, locked);
      const view = this.rowViews.get(row.key);
      if (view && view.key === key) continue;
      const node = this.buildRow(row, s, locked);
      if (view) view.node.replaceWith(node);
      this.rowViews.set(row.key, { node, key });
    }
    for (const [k, view] of this.rowViews) {
      if (live.has(k)) continue;
      view.node.remove();
      this.rowViews.delete(k);
      this.drafts.delete(k);
    }
    const layout = s.rows.map((r) => r.group + ':' + r.key).join(',');
    if (layout !== this.layout) {
      this.layout = layout;
      /** @type {Map<string, HTMLElement>} */
      const groups = new Map();
      for (const r of s.rows) {
        let g = groups.get(r.group);
        if (!g) {
          g = el('section', 'set-group');
          g.append(el('div', 'set-group-name', r.group));
          groups.set(r.group, g);
        }
        g.append(/** @type {{ node: HTMLElement }} */ (this.rowViews.get(r.key)).node);
      }
      body.replaceChildren(...groups.values());
    }
  }

  /** What a row shows; it is rebuilt only when this changes. @param {SettingRow} r @param {Settings} s @param {boolean} locked */
  rowKey(r, s, locked) {
    return [JSON.stringify(r), s.pending === r.key, s.errors[r.key] ?? '', locked, s.precedence].join('\u{1f}');
  }

  /** @param {SettingRow} r @param {Settings} s @param {boolean} locked */
  buildRow(r, s, locked) {
    const api = this.settings;
    const row = el('div', r.restart ? 'set-row is-changed' : 'set-row');
    row.dataset.key = r.key;
    const label = labelOf(r.key);

    const info = el('div');
    const name = el('div', 'set-name');
    name.append(el('span', 'set-label', label), el('code', 'set-key', r.key));
    info.append(name, el('div', 'set-help', helpOf(r.help)));

    const ctrl = el('div', 'set-ctrl');
    const line = el('div', 'set-line');
    const pending = s.pending === r.key;
    const current = shownValue(r);

    if (r.type === 'bool' && !r.secret) {
      const wrap = el('label', 'set-switch');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = BOOL_ON.has(current.toLowerCase());
      box.disabled = locked;
      box.setAttribute('aria-label', label);
      box.addEventListener('change', () => { if (!api?.save(r.key, box.checked ? 'on' : 'off')) this.rerender(r.key); });
      wrap.append(box, el('span'));
      line.append(wrap);
    } else if (r.type === 'select' && r.options && !r.secret) {
      const pick = el('select', 'set-select');
      for (const opt of r.options) {
        const o = el('option', undefined, opt);
        o.value = opt;
        o.selected = opt === current;
        pick.append(o);
      }
      pick.disabled = locked;
      pick.setAttribute('aria-label', label);
      pick.addEventListener('change', () => { if (!api?.save(r.key, pick.value)) this.rerender(r.key); });
      line.append(pick);
    } else {
      const box = el('input', s.errors[r.key] ? 'set-input is-bad' : 'set-input');
      box.type = r.secret ? 'password' : 'text';
      if (r.type === 'int') box.inputMode = 'numeric';
      box.autocomplete = 'off';
      box.value = this.drafts.get(r.key) ?? current;
      if (r.secret) box.placeholder = r.configured ? 'set (blank keeps it)' : 'not set';
      else if (current === '') box.placeholder = '(empty)';
      box.setAttribute('aria-label', label);
      const save = button('Save', 'set-btn is-primary', () => { if (!api?.save(r.key, box.value)) this.rerender(r.key); },
        locked || box.value === current);
      if (r.secret) save.disabled = locked || box.value === '';
      box.addEventListener('input', () => {
        this.drafts.set(r.key, box.value);
        save.disabled = locked || (r.secret ? box.value === '' : box.value === current);
      });
      box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !save.disabled) save.click(); });
      line.append(box, save);
    }
    if (r.saved !== undefined || (r.secret && r.source === 'db')) {
      line.append(button('Reset', 'set-btn', () => { this.drafts.delete(r.key); if (!api?.reset(r.key)) this.rerender(r.key); }, locked));
    }
    ctrl.append(line);
    if (s.errors[r.key]) ctrl.append(el('div', 'set-error', s.errors[r.key]));

    const meta = el('div', 'set-meta');
    meta.append(el('span', r.source === 'db' ? 'set-chip is-saved' : 'set-chip', SOURCE_LABEL[r.source] ?? r.source));
    if (pending) meta.append(el('span', 'set-note', 'Saving…'));
    if (r.restart) {
      meta.append(el('span', 'set-chip is-restart', 'Restart to apply'));
      if (!r.secret) meta.append(el('span', 'set-note', 'running: ' + (r.running === '' ? '(empty)' : r.running)));
    }
    if (s.precedence === 'env' && r.source === 'env') meta.append(el('span', 'set-note', '.env wins; a saved value will not apply'));
    ctrl.append(meta);

    row.append(info, ctrl);
    return row;
  }

  /** A save the service refused (offline, busy): rebuild the row so the control shows the real value. @param {string} key */
  rerender(key) {
    this.rowViews.delete(key);
    this.layout = '';
    this.render();
  }
}
