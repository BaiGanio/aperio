// T3.5 - settings dialog speed (spec S3.5 §2 Limits): open with the 23 rows <= 16 ms
// (one frame), N = 5. v1 could not be timed without its server (spec §1). Runs in the
// "perf" project: last and alone.

/* global document, customElements */
import { test, expect } from './fixtures/app.js';

test('perf (N = 5): open the settings dialog with 23 rows <= 16 ms', async ({ page, app }, info) => {
  await page.goto(app.url());
  await expect(page.getByRole('status')).toHaveText('open');
  const rows = await app.settingsRows();
  const runs = await page.evaluate(async (rows) => {
    const { createStore } = await import('/state/store.js');
    const { initialSettings, reduceSettings } = await import('/state/settings-reducer.js');
    const Panel = customElements.get('aperio-settings');
    const out = [];
    for (let r = 0; r < 5; r++) {
      const store = createStore({ connection: 'open', settings: initialSettings() });
      const apply = (f) => store.set('settings', reduceSettings(store.get('settings'), f));
      const el = new Panel();
      el.store = store;
      el.settings = { open: () => apply({ type: '@open' }), close: () => apply({ type: '@close' }), save: () => false, reset: () => false };
      document.body.append(el);
      const t0 = performance.now();
      el.settings.open();
      apply({ type: 'settings', rows, precedence: 'db' });
      void document.body.offsetHeight;
      const open = performance.now() - t0;
      const shown = el.querySelectorAll('.set-row').length;
      el.settings.close();
      el.remove();
      out.push({ open, shown });
    }
    return out;
  }, rows);
  const opens = runs.map((r) => r.open);
  const mean = opens.reduce((a, b) => a + b, 0) / opens.length;
  const line = 'v2 settings dialog, ' + runs[0].shown + ' rows: open mean ' + mean.toFixed(1) + ' ms (' + Math.min(...opens).toFixed(1) + '-' + Math.max(...opens).toFixed(1) + ')';
  info.annotations.push({ type: 'perf', description: line });
  console.log(line);
  for (const r of runs) {
    expect(r.shown).toBe(23);
    expect(r.open).toBeLessThanOrEqual(16);
  }
});
