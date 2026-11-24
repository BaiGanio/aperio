// src/boot/boot-config.js - build config for npm start (spec S3.5 §2.2).
//
// Two reads: config without settings gives SQLITE_PATH (Tier 0, env only), then the
// saved settings are read from that file (read-only) and config is built again with
// them. The first read is silent, so each .env notice is logged once.

import { loadConfig } from '../config/load-config.js';
import { readSettingsFile } from '../store/settings-store.js';

/**
 * @param {{ envPath?: string, log?: { warn: (m: string) => void },
 *   readSettings?: (path: string) => Promise<Record<string, string>> }} [opts]
 */
export async function bootConfig({ envPath, log = console, readSettings = readSettingsFile } = {}) {
  const first = await loadConfig({ envPath, log: () => {} });
  const settings = await readSettings(String(first.values.SQLITE_PATH));
  return loadConfig({ envPath, settings, log: (m) => log.warn(m) });
}
