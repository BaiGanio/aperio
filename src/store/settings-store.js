// src/store/settings-store.js - the Settings DB (spec S3.5 §2.1-2.2, decision 1a).
//
// createSettingsStore(db): read, write and delete saved config values on the
// open store's connection. readSettingsFile(path): the boot read, before config
// exists - read-only, and a missing file or table is simply "nothing saved".
// Values are plain strings; src/config/ parses them. No cache (AP6).

import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import Database from 'better-sqlite3';

/** @param {import('better-sqlite3').Database} db */
export function createSettingsStore(db) {
  // Prepared on first use: a store opened with an older migrations folder (a test
  // seam) has no settings table, and must still open.
  /** @type {Record<string, import('better-sqlite3').Statement> | null} */
  let sql = null;
  const q = () => (sql ??= {
    all: db.prepare('SELECT key, value FROM settings ORDER BY key'),
    upsert: db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (@key, @value, @at)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`),
    del: db.prepare('DELETE FROM settings WHERE key = ?'),
  });
  return Object.freeze({
    /** @returns {Promise<Record<string, string>>} */
    async all() {
      return Object.fromEntries(q().all.all().map((r) => [r.key, r.value]));
    },
    /** @param {string} key @param {string} value */
    async set(key, value) {
      q().upsert.run({ key, value: String(value), at: new Date().toISOString() });
    },
    /** @param {string} key @returns {Promise<boolean>} true when a row was there */
    async remove(key) {
      return q().del.run(key).changes > 0;
    },
  });
}

/**
 * The saved settings, read before config is built. No file, ':memory:' or no
 * settings table -> {}. Opens read-only and never creates the file. A file that
 * is not SQLite throws (AP5: no silent empty).
 * @param {string} path  config SQLITE_PATH
 * @returns {Promise<Record<string, string>>}
 */
export async function readSettingsFile(path) {
  if (!path || path === ':memory:') return {};
  const file = resolve(path);
  try {
    await access(file);
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return {};
    throw err;
  }
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'").get();
    if (!table) return {};
    return Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value]));
  } finally {
    db.close();
  }
}
