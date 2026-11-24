// Browser fixtures (spec S3.2): the real S2.14 server, in-process, on a free port,
// with a fake turn runner. No model, no DB, no network, nothing written to the repo.
// Every page fails its test on a console error, a page error or a CSP violation,
// unless the test allows that message by pattern (for example a dropped socket).

/* global window, document */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test as base, expect } from '@playwright/test';
import { createServer } from '../../../src/server/app-server.js';

const RICH = path.resolve(import.meta.dirname, '..', '..', 'fixtures', 'markdown-answer.md');
const CONFIG = Object.freeze({ HOST: '127.0.0.1', PORT: 0, WS_MAX_FRAME_BYTES: 64 * 1024, WS_MAX_CLIENTS: 4 });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Stream text in small chunks, as a model would. */
async function stream(emit, text, { size = 5, delay = 4, signal } = {}) {
  for (let i = 0; i < text.length && !signal?.aborted; i += size) {
    emit({ type: 'token', text: text.slice(i, i + size) });
    if (delay) await wait(delay);
  }
}

const COFFEE = '## Coffee\n\nYou take it **black**, no sugar.\n\n- one cup at 8\n- one at 14\n';
const XSS = '<img src=x onerror="window.__pwned=1">\n\n[click](javascript:window.__pwned=2)\n\n<script>window.__pwned=3</script>\n';

/**
 * A fake model: the message text picks a script (S3.3). 'hello' (default) streams
 * recall + reasoning + a tool call + a markdown answer; 'hang' waits for Stop;
 * 'xss' streams hostile markup; 'scroll' streams 120 lines slowly; 'rich' streams
 * the first two sections of tests/fixtures/markdown-answer.md (previews).
 */
export const fakeRunner = () => ({
  newConversation: () => ({ history: [] }),
  async runTurn(_conv, text, { emit, signal }) {
    const done = (status) => { emit({ type: 'turn_complete', status }); return { text: '', status }; };
    if (text === 'hang') {
      emit({ type: 'stream_start' });
      emit({ type: 'token', text: 'Working on it, this will take a while to finish.\n' });
      await new Promise((resolve) => (signal.aborted ? resolve() : signal.addEventListener('abort', resolve, { once: true })));
      emit({ type: 'stream_end', aborted: true });
      return done('aborted');
    }
    if (text === 'xss') {
      emit({ type: 'stream_start' });
      await stream(emit, XSS);
      emit({ type: 'stream_end' });
      return done('completed');
    }
    if (text === 'rich') {
      const md = (await readFile(RICH, 'utf8')).split('## Plan').slice(1, 2).map((s) => '## Plan' + s).join('');
      emit({ type: 'stream_start' });
      await stream(emit, md, { size: 40, delay: 2 });
      emit({ type: 'stream_end' });
      return done('completed');
    }
    if (text === 'scroll') {
      emit({ type: 'stream_start' });
      const lines = Array.from({ length: 120 }, (_, i) => 'Line ' + (i + 1) + ' of a long answer.\n\n').join('');
      await stream(emit, lines, { size: 24, delay: 8, signal });
      emit({ type: 'stream_end' });
      return done('completed');
    }
    emit({ type: 'recall_injected', rows: [{ id: 'm1', title: 'Likes coffee black', score: 0.9 }], tokens: 20, ms: 3 });
    emit({ type: 'stream_start' });
    emit({ type: 'reasoning_token', text: 'The user asks about coffee. ' });
    emit({ type: 'stream_end' });
    emit({ type: 'tool_start', id: 'c1', name: 'remember', arguments: { title: 'Coffee' } });
    emit({ type: 'tool_result', id: 'c1', name: 'remember', ok: true });
    emit({ type: 'stream_start' });
    await stream(emit, COFFEE);
    emit({ type: 'stream_end', text: COFFEE });
    return done('completed');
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
