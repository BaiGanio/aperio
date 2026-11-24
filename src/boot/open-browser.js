// src/boot/open-browser.js - npm start opens the app in the default browser
// (developer 2026-11-24). Ported from v1 lib/server/browser.js (archive/v1-final), cut
// to the default browser: no browser pick, no isolated profiles. Switched off with
// OPEN_BROWSER=off (config, AP1). A failed launch is a warning, never a crash: the
// URL is in the log, so the user can open it by hand.

import { execFile as nodeExecFile } from 'node:child_process';
import process from 'node:process';

/** The URL to open for a bind address: a wildcard bind is reached on 127.0.0.1. */
export function appUrl(host, port) {
  const h = String(host ?? '').trim();
  if (!h || h === '0.0.0.0' || h === '::') return `http://127.0.0.1:${port}/`;
  return h.includes(':') ? `http://[${h}]:${port}/` : `http://${h}:${port}/`;
}

/** Only a plain http(s) URL ever reaches the OS command (no flags, no file:). */
function safeUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null; // not a URL: answered by the caller's warning
  }
}

/**
 * @param {string} url
 * @param {{ log: { warn: Function, info?: Function }, deps?: { execFile?: Function, platform?: string } }} opts
 */
export function openBrowser(url, { log, deps = {} }) {
  const href = safeUrl(url);
  if (!href) {
    log.warn(`[start] not opening the browser: ${JSON.stringify(String(url))} is not an http(s) URL`);
    return;
  }
  const execFile = deps.execFile ?? nodeExecFile;
  const platform = deps.platform ?? process.platform;
  // Windows: start's first quoted argument is a window title, so pass an empty one.
  const [cmd, args] = platform === 'darwin' ? ['open', [href]]
    : platform === 'win32' ? ['cmd', ['/c', 'start', '""', href]]
    : ['xdg-open', [href]];
  const failed = (err) => log.warn(`[start] could not open the browser (${err.message}). Open ${href} by hand.`);
  try {
    execFile(cmd, args, (err) => { if (err) failed(err); });
  } catch (err) {
    failed(err);
  }
}
