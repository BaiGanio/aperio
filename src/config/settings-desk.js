// src/config/settings-desk.js - what the settings dialog may read and write (spec S3.5 §2).
//
// list(): one row per Tier-1 key. "running" is the value the app started with;
// source / saved / restart describe what the NEXT start will use, computed by
// re-reading config (reload) with the saved values - the same function boot uses,
// so the dialog can never disagree with a restart. Tier-0 keys are not listed.
// save(): validateSetting (unknown key, Tier-0, type, range), then the store. An
// empty value deletes the saved row (Reset). A secret's value is never put in a
// row: only configured true / false. No cache (AP6); env is read only through
// reload, inside src/config/ (AP1).

import { REGISTRY } from './registry.js';
import { ConfigError, editableEntry, validateSetting } from './read-config.js';

const PRECEDENCE_KEY = 'APERIO_CONFIG_PRECEDENCE';
/** @type {ReadonlyArray<[RegExp, string]>} */
const GROUPS = Object.freeze([
  [/^LLAMA/, 'Model'],
  [/^(EMBEDDING|TRANSFORMERS|RECALL|REMEMBER|LIST)_/, 'Memory'],
  [/^CONTEXT_/, 'Context'],
  [/^FILE_/, 'Files'],
]);

/** The dialog group for a key, by prefix. @param {string} key */
export function groupOf(key) {
  return GROUPS.find(([re]) => re.test(key))?.[1] ?? 'App';
}

/** A parsed value as the dialog shows it: bool -> on / off. @param {unknown} v */
const shown = (v) => (typeof v === 'boolean' ? (v ? 'on' : 'off') : String(v ?? ''));
/** @param {unknown} v */
const isSet = (v) => v != null && String(v).trim() !== '';

/**
 * @typedef {{ all(): Promise<Record<string, string>>, set(key: string, value: string): Promise<void>,
 *   remove(key: string): Promise<boolean> }} SettingsStore
 * @typedef {(settings: Record<string, string>) => { values: Readonly<Record<string, unknown>>,
 *   sources: Readonly<Record<string, string>> } | Promise<{ values: Readonly<Record<string, unknown>>,
 *   sources: Readonly<Record<string, string>> }>} Reload
 */

/**
 * @param {{ settings: SettingsStore, running: Readonly<Record<string, unknown>>, reload: Reload,
 *   registry?: readonly import('./registry.js').ConfigEntry[] }} deps
 */
export function createSettingsDesk({ settings, running, reload, registry = REGISTRY }) {
  const editable = registry.filter((e) => e.tier === 1);

  async function list() {
    const saved = await settings.all();
    const next = await reload(saved);
    const rows = editable.map((e) => {
      const restart = shown(next.values[e.key]) !== shown(running[e.key]);
      /** @type {Record<string, unknown>} */
      const row = { key: e.key, group: groupOf(e.key), type: e.type, help: e.help };
      if (e.secret) {
        return { ...row, source: next.sources[e.key], restart, secret: true, configured: isSet(next.values[e.key]) };
      }
      if (e.options) row.options = [...e.options];
      if (e.min !== undefined) Object.assign(row, { min: e.min, max: e.max });
      Object.assign(row, { default: e.default, running: shown(running[e.key]) });
      if (isSet(saved[e.key])) row.saved = String(saved[e.key]);
      return { ...row, source: next.sources[e.key], restart };
    });
    return { rows, precedence: String(next.values[PRECEDENCE_KEY] ?? 'db') };
  }

  /**
   * @param {string} key @param {string} value
   * @returns {Promise<{ ok: true } | { ok: false, error: string }>}
   */
  async function save(key, value) {
    let clean;
    try {
      if (!isSet(value)) {
        editableEntry(key, registry);
        await settings.remove(key);
        return { ok: true };
      }
      clean = validateSetting(key, value, registry);
    } catch (err) {
      if (err instanceof ConfigError) return { ok: false, error: err.message };
      throw err;
    }
    await settings.set(key, clean);
    return { ok: true };
  }

  return Object.freeze({ list, save });
}
