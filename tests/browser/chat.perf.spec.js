// T3.3 - streaming render speed (spec S3.3 §3, decision 1a), measured the way v1 was
// measured: the same 16k-char answer, one render per 12 chars, forced layout each time.
// v1 (whole answer re-rendered each frame): 3 064-3 088 ms total, worst frame 8.3-9.8 ms.
//
// Its own Playwright project ("perf", playwright.config.js): it runs after the other
// browser tests, alone. Run beside them, the worst frame reached 16-25 ms in 3 of 5
// runs; alone it was 4.6-5.4 ms in 5 of 5 (2026-11-24). A max measures the machine,
// not the code, when other work shares the CPU (same lesson as memory-search.perf.js).

/* global document */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures/app.js';

const ANSWER = path.resolve(import.meta.dirname, '..', 'fixtures', 'markdown-answer.md');

async function open(page, app) {
  await page.goto(app.url());
  await expect(page.getByRole('status')).toHaveText('open');
}

test('perf (N = 5): a 16k-char stream renders in <= 600 ms total, worst frame <= 8 ms (v1: 3 064-3 088 ms)', async ({ page, app }, info) => {
  await open(page, app);
  const text = (await readFile(ANSWER, 'utf8')).slice(0, 16000);
  const runs = await page.evaluate(async (src) => {
    const { createStreamView } = await import('/lib/markdown-stream.js');
    const out = [];
    for (let r = 0; r < 5; r++) {
      const host = document.createElement('div');
      document.body.append(host);
      const view = createStreamView(host);
      let total = 0;
      let worst = 0;
      for (let i = 12; i <= src.length; i += 12) {
        const t0 = performance.now();
        view.update(src.slice(0, i), false);
        void host.offsetHeight;
        const d = performance.now() - t0;
        total += d;
        worst = Math.max(worst, d);
      }
      view.update(src, true);
      host.remove();
      out.push({ total, worst });
    }
    return out;
  }, text);
  const totals = runs.map((r) => r.total);
  const mean = totals.reduce((a, b) => a + b, 0) / totals.length;
  const line = 'v2 16k stream: mean ' + mean.toFixed(0) + ' ms, spread ' + Math.min(...totals).toFixed(0) + '-' + Math.max(...totals).toFixed(0) + ' ms, worst frame ' + Math.max(...runs.map((r) => r.worst)).toFixed(2) + ' ms';
  info.annotations.push({ type: 'perf', description: line });
  console.log(line);
  for (const r of runs) {
    expect(r.total).toBeLessThanOrEqual(600);
    expect(r.worst).toBeLessThanOrEqual(8);
  }
});
