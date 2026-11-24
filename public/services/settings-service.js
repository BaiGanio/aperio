// @ts-check
// public/services/settings-service.js - the settings dialog's socket side (spec S3.5 §2).
// Builds settings_list / setting_save and feeds frames to the reducer into store
// `settings`. Never touches the DOM. It writes ONLY when the user presses Save,
// flips a switch, picks from a list, or presses Reset. Rows load when the dialog
// opens (and again on reconnect while it is open), never otherwise.

import { reduceSettings } from '../state/settings-reducer.js';
import { CLIENT_TYPES } from '../shared/ws-schema.js';

const VALUE_MAX = CLIENT_TYPES.setting_save.value.max ?? 0;

/** @typedef {import('../state/store.js').Store} Store */
/** @typedef {import('../state/settings-reducer.js').Settings} Settings */
/** @typedef {{ open(): void, close(): void, save(key: string, value: string): boolean, reset(key: string): boolean }} SettingsApi */

/**
 * @param {{ store: Store, post: (msg: Record<string, unknown>) => boolean }} deps
 * @returns {SettingsApi & { dispose(): void }}
 */
export function createSettingsService({ store, post }) {
  const state = () => /** @type {Settings} */ (store.get('settings'));
  /** @param {unknown} f */
  const apply = (f) => store.set('settings', reduceSettings(state(), f));
  const list = () => post({ type: 'settings_list' });

  /** @param {string} key @param {string} value */
  function write(key, value) {
    if (store.get('connection') !== 'open' || state().pending !== null) return false;
    if (value.length > VALUE_MAX) return false;
    if (!post({ type: 'setting_save', key, value })) return false;
    apply({ type: '@pending', key });
    return true;
  }

  /** @type {Array<() => void>} */
  let offs = [
    store.subscribe('lastFrame', (f) => apply(f)),
    store.subscribe('connection', (c) => {
      if (c === 'closed') apply({ type: '@lost' });
      if (c === 'open' && state().open) list();
    }),
  ];

  return {
    open() {
      apply({ type: '@open' });
      list();
    },
    close: () => apply({ type: '@close' }),
    save: (key, value) => write(key, String(value ?? '')),
    reset: (key) => write(key, ''),
    dispose() {
      for (const off of offs) off();
      offs = [];
    },
  };
}
