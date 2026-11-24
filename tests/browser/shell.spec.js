// T3.2 - the page frame in a real browser (spec S3.2 §3 "Browser").
// Each test also fails on any console error, page error or CSP violation (fixture).

/* global document, window, getComputedStyle */
import { test, expect } from './fixtures/app.js';

test('loads clean: header with logo, status chip and actions slot; main with the empty state', async ({ page, app }) => {
  const res = await page.goto(app.url());
  expect(res?.ok()).toBe(true);
  await expect(page.locator('aperio-app > header.app-header .app-logo')).toContainText('Aperio');
  await expect(page.locator('aperio-app > header.app-header > .app-actions')).toBeAttached();
  // S3.4b: main sits in .app-body, beside the memory sidebar.
  await expect(page.locator('aperio-app > .app-body > main.app-main')).toContainText('Ask anything');
  await expect(page.getByRole('status')).toHaveText('open');
});

test('chip: open, then closed when the server stops, then open again with no reload', async ({ page, app }) => {
  page.allowConsole(/WebSocket connection to .* failed/);
  await page.goto(app.url());
  const chip = page.locator('aperio-status');
  await expect(chip).toHaveAttribute('data-state', 'open');
  await page.evaluate(() => { window.__noReload = true; });
  await app.stop();
  await expect(chip).toHaveAttribute('data-state', 'closed');
  await expect(chip).toHaveText('closed');
  await app.start();
  await expect(chip).toHaveAttribute('data-state', 'open', { timeout: 15_000 });
  expect(await page.evaluate(() => window.__noReload)).toBe(true);
});

test('themes: light and dark resolve the S3.1 tokens in a real browser', async ({ page, app }) => {
  await page.goto(app.url());
  const bg = (theme) => page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
    return getComputedStyle(document.body).backgroundColor;
  }, theme);
  expect(await bg('light')).toBe('rgb(245, 244, 240)');
  expect(await bg('dark')).toBe('rgb(20, 20, 20)');
});

for (const [w, h] of [[390, 844], [1280, 800]]) {
  test('at ' + w + 'x' + h + ': no horizontal scroll, header is one row, main fills the rest', async ({ page, app }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(app.url());
    await expect(page.getByRole('status')).toHaveText('open');
    const m = await page.evaluate(() => {
      const de = document.documentElement;
      const header = document.querySelector('aperio-app > header').getBoundingClientRect();
      const main = document.querySelector('aperio-app > .app-body > main').getBoundingClientRect(); // S3.4b
      return { scroll: de.scrollWidth - de.clientWidth, header: header.height, mainBottom: main.bottom, vh: window.innerHeight };
    });
    expect(m.scroll).toBe(0);
    expect(m.header).toBeLessThan(64);
    expect(Math.round(m.mainBottom)).toBe(m.vh);
  });
}
