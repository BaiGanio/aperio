// T3.4 - memory table speed (spec S3.4 §2 Limits). v1 bar (2026-11-24, Chrome, N = 5,
// 1000 rows, v1 code + CSS, 10 rows drawn per page): open 10.7-38.0 ms, filter
// keystroke max 2.1-2.4 ms. v2 draws all (up to 200) rows. Bar: open <= 38 ms (the v1
// max), keystroke <= 8 ms. Runs in the "perf" project: last and alone.

/* global document, customElements */
import { test, expect } from './fixtures/app.js';

test('perf (N = 5): open with 200 rows <= 38 ms, filter keystroke <= 8 ms (v1: 10.7-38.0 / 2.1-2.4 ms)', async ({ page, app }, info) => {
  await page.goto(app.url());
  await expect(page.getByRole('status')).toHaveText('open');
  const runs = await page.evaluate(async () => {
    const { createStore } = await import('/state/store.js');
    const { initialChat } = await import('/state/chat-reducer.js');
    const { initialMemories, reduceMemories } = await import('/state/memory-reducer.js');
    const W = 'lorem ipsum dolor sit amet coffee project decision memory table aperio'.split(' ');
    const rows = Array.from({ length: 200 }, (_, i) => ({ id: 'm' + i, type: ['fact', 'preference', 'project'][i % 3],
      title: 'Memory ' + i + ' ' + W[i % W.length], content: Array.from({ length: 40 }, (_, j) => W[(i + j) % W.length]).join(' '),
      createdAt: '2026-11-24T08:00:00.000Z', updatedAt: '2026-11-24T08:00:00.000Z' }));
    const Table = customElements.get('aperio-memories');
    const out = [];
    for (let r = 0; r < 5; r++) {
      const store = createStore({ connection: 'open', chat: initialChat(), memories: initialMemories() });
      const apply = (f) => store.set('memories', reduceMemories(store.get('memories'), f));
      const el = new Table();
      el.store = store;
      el.memories = { open: () => apply({ type: '@open' }), close: () => apply({ type: '@close' }), edit: () => false, drop: () => false, filter: (t) => apply({ type: '@filter', text: t }) };
      document.body.append(el);
      const t0 = performance.now();
      el.memories.open();
      apply({ type: 'memories', rows, total: 200 });
      void document.body.offsetHeight;
      const open = performance.now() - t0;
      const keys = [];
      for (const q of ['c', 'co', 'cof', 'coff', 'coffe', 'coffee']) {
        const a = performance.now();
        el.memories.filter(q);
        void document.body.offsetHeight;
        keys.push(performance.now() - a);
      }
      const shown = el.querySelectorAll('tbody tr:not([hidden])').length;
      el.memories.close();
      el.remove();
      out.push({ open, keyMax: Math.max(...keys), shown });
    }
    return out;
  });
  const opens = runs.map((r) => r.open);
  const keys = runs.map((r) => r.keyMax);
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const line = 'v2 memory table, 200 rows: open mean ' + mean(opens).toFixed(1) + ' ms (' + Math.min(...opens).toFixed(1) + '-' + Math.max(...opens).toFixed(1)
    + '), keystroke max mean ' + mean(keys).toFixed(2) + ' ms (' + Math.min(...keys).toFixed(2) + '-' + Math.max(...keys).toFixed(2) + ')';
  info.annotations.push({ type: 'perf', description: line });
  console.log(line);
  for (const r of runs) {
    expect(r.shown).toBeGreaterThan(0);
    expect(r.open).toBeLessThanOrEqual(38);
    expect(r.keyMax).toBeLessThanOrEqual(8);
  }
});
