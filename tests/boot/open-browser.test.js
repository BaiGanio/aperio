// T3.4c - npm start opens the app in the default browser (developer 2026-11-24, option a).
// Ported from v1 tests/integration/server/browser.test.js (archive/v1-final), cut to v2:
// the default browser only (no APERIO_BROWSER pick, no isolated profiles), one config
// switch instead of APERIO_BENCHMARK_RUN. Kept: one command per OS, a failed launch is
// logged and never throws (v1 "logs error when default open fails").

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { openBrowser, appUrl } from '../../src/boot/open-browser.js';
import { REGISTRY } from '../../src/config/registry.js';

const URL = 'http://127.0.0.1:3000/';
const quiet = () => ({ error: mock.fn(), warn: mock.fn(), info: mock.fn() });
function spawnSpy(err = null) {
  const calls = [];
  const execFile = (file, args, cb) => { calls.push({ file, args }); cb(err); };
  return { calls, execFile };
}

test('one command per OS: open (macOS), cmd /c start (Windows), xdg-open (Linux and the rest)', () => {
  for (const [platform, file, args] of [
    ['darwin', 'open', [URL]],
    ['win32', 'cmd', ['/c', 'start', '""', URL]],
    ['linux', 'xdg-open', [URL]],
    ['freebsd', 'xdg-open', [URL]],
  ]) {
    const spy = spawnSpy();
    openBrowser(URL, { log: quiet(), deps: { execFile: spy.execFile, platform } });
    assert.deepEqual(spy.calls, [{ file, args }], platform);
  }
});

test('a failed launch is logged as a warning with the URL to open by hand; it never throws', () => {
  const spy = spawnSpy(new Error('ENOENT'));
  const log = quiet();
  assert.doesNotThrow(() => openBrowser(URL, { log, deps: { execFile: spy.execFile, platform: 'linux' } }));
  const line = log.warn.mock.calls.map((c) => String(c.arguments[0])).join('\n');
  assert.match(line, /ENOENT/);
  assert.ok(line.includes(URL), 'tells the user where to go');
});

test('an execFile that throws at once is caught and logged too', () => {
  const log = quiet();
  const execFile = () => { throw new Error('spawn EACCES'); };
  assert.doesNotThrow(() => openBrowser(URL, { log, deps: { execFile, platform: 'darwin' } }));
  assert.match(String(log.warn.mock.calls[0].arguments[0]), /EACCES/);
});

test('only an http(s) URL is ever passed to the shell command', () => {
  const spy = spawnSpy();
  const log = quiet();
  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', '-n --args evil', 'not a url']) {
    openBrowser(bad, { log, deps: { execFile: spy.execFile, platform: 'darwin' } });
  }
  assert.equal(spy.calls.length, 0);
});

test('appUrl: a wildcard bind opens 127.0.0.1; a named host is kept; IPv6 gets brackets', () => {
  assert.equal(appUrl('127.0.0.1', 3000), 'http://127.0.0.1:3000/');
  assert.equal(appUrl('0.0.0.0', 3000), 'http://127.0.0.1:3000/');
  assert.equal(appUrl('::', 4000), 'http://127.0.0.1:4000/');
  assert.equal(appUrl('localhost', 3000), 'http://localhost:3000/');
  assert.equal(appUrl('::1', 3000), 'http://[::1]:3000/');
});

test('config: OPEN_BROWSER is a bool, on by default, settable from the Settings DB (tier 1)', () => {
  const e = REGISTRY.find((r) => r.key === 'OPEN_BROWSER');
  assert.ok(e, 'OPEN_BROWSER is in the registry');
  assert.equal(e.type, 'bool');
  assert.equal(e.default, 'on');
  assert.equal(e.tier, 1);
});
