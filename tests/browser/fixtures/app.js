// Browser fixtures (spec S3.2): the real S2.14 server, in-process, on a free port,
// with a fake turn runner. No model, no DB, no network, nothing written to the repo.
// Every page fails its test on a console error, a page error or a CSP violation,
// unless the test allows that message by pattern (for example a dropped socket).

/* global window, document */
import { test as base, expect } from '@playwright/test';
import { createServer } from '../../../src/server/app-server.js';

const CONFIG = Object.freeze({ HOST: '127.0.0.1', PORT: 0, WS_MAX_FRAME_BYTES: 64 * 1024, WS_MAX_CLIENTS: 4 });

const fakeRunner = () => ({
  newConversation: () => ({ history: [] }),
  async runTurn(_conv, _text, { emit }) {
    emit({ type: 'turn_complete', status: 'completed' });
    return { text: '', status: 'completed' };
  },
});

export const test = base.extend({
  app: async ({ playwright: _pw }, use) => {
    const serverErrors = [];
    const log = { error: (m) => serverErrors.push(m), warn: () => {}, info: () => {} };
    let server = null;
    let port = 0;
    const start = async () => {
      server = createServer({ config: { ...CONFIG, PORT: port }, runner: fakeRunner(), log });
      ({ port } = await server.listen());
    };
    const stop = async () => { await server?.close(); server = null; };
    await start();
    await use({ url: () => 'http://127.0.0.1:' + port + '/', start, stop, serverErrors });
    await stop();
  },

  page: async ({ page }, use) => {
    const problems = [];
    const allowed = [];
    page.allowConsole = (re) => allowed.push(re);
    await page.addInitScript(() => {
      window.__cspViolations = [];
      document.addEventListener('securitypolicyviolation', (e) => {
        window.__cspViolations.push(e.violatedDirective + ' ' + e.blockedURI);
      });
    });
    page.on('console', (m) => { if (m.type() === 'error') problems.push('console: ' + m.text()); });
    page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
    await use(page);
    const csp = await page.evaluate(() => window.__cspViolations ?? []);
    expect(csp, 'CSP violations').toEqual([]);
    expect(problems.filter((p) => !allowed.some((re) => re.test(p))), 'console / page errors').toEqual([]);
  },
});

export { expect };
