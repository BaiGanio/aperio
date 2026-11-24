// @ts-check
// public/state/settings-reducer.js - the settings dialog state as a pure (state, frame) ->
// state (spec S3.5 §2). A row changes only when the server answers. Local actions start
// with "@". Never mutates its input. At most MAX_SETTING_ROWS rows (AP6).

/** The schema caps settings.rows at 64. */
export const MAX_SETTING_ROWS = 64;
/** Error codes that belong to the dialog, not to a chat turn (the chat reducer skips them). */
export const SETTING_ERROR_CODES = Object.freeze(['setting_rejected', 'setting_failed']);
const LOST = 'Not sent: connection lost.';

/**
 * @typedef {{ key: string, group: string, type: string, help: string, options?: string[], min?: number, max?: number,
 *   default?: string, running?: string, saved?: string, source: string, restart: boolean,
 *   secret?: boolean, configured?: boolean }} SettingRow
 * @typedef {{ open: boolean, loading: boolean, loaded: boolean, rows: SettingRow[], precedence: string,
 *   pending: string | null, errors: Record<string, string>, error: string | null }} Settings
 * @typedef {Record<string, any> & { type: string }} Frame
 */

/** @returns {Settings} */
export function initialSettings() {
  return { open: false, loading: false, loaded: false, rows: [], precedence: 'db', pending: null, errors: {}, error: null };
}

/** @param {Record<string, string>} errors @param {string | null} key */
function without(errors, key) {
  if (key === null || !Object.hasOwn(errors, key)) return errors;
  const next = { ...errors };
  delete next[key];
  return next;
}

/** @type {Record<string, (s: Settings, f: Frame) => Settings>} */
const HANDLERS = {
  '@open': (s) => ({ ...s, open: true, loading: true, error: null }),
  '@close': (s) => ({ ...s, open: false, errors: {}, error: null }),
  '@pending': (s, f) => ({ ...s, pending: String(f.key), errors: without(s.errors, String(f.key)), error: null }),
  '@lost'(s) {
    if (!s.pending && !s.loading) return s;
    const errors = s.pending ? { ...s.errors, [s.pending]: LOST } : s.errors;
    return { ...s, loading: false, pending: null, errors };
  },
  settings(s, f) {
    const rows = /** @type {SettingRow[]} */ ((Array.isArray(f.rows) ? f.rows : []).slice(0, MAX_SETTING_ROWS));
    const precedence = typeof f.precedence === 'string' ? f.precedence : 'db';
    return { ...s, rows, precedence, loading: false, loaded: true, pending: null, errors: without(s.errors, s.pending), error: null };
  },
  error(s, f) {
    if (typeof f.turnId === 'string' || !SETTING_ERROR_CODES.includes(String(f.code))) return s;
    const message = String(f.message ?? '');
    if (s.pending) return { ...s, loading: false, pending: null, errors: { ...s.errors, [s.pending]: message } };
    return { ...s, loading: false, error: message };
  },
};

/**
 * @param {Settings} state
 * @param {unknown} frame  a server frame (already checked by the schema) or a local @action
 * @returns {Settings}
 */
export function reduceSettings(state, frame) {
  if (!frame || typeof frame !== 'object') return state;
  const f = /** @type {Frame} */ (frame);
  if (typeof f.type !== 'string' || !Object.hasOwn(HANDLERS, f.type)) return state;
  return HANDLERS[f.type](state, f);
}

/** How many rows wait for a restart. @param {Settings} s */
export function restartCount(s) {
  return s.rows.filter((r) => r.restart).length;
}
