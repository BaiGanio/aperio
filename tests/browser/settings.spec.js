// T3.5 - the settings dialog in a real browser (spec S3.5 §3 "Browser").
// The real S2.14 server in-process with the real settings desk over an in-memory
// settings map and env {} (fixtures/app.js). No model, no DB file, nothing written.

/* global window, document */
import { test, expect } from './fixtures/app.js';

async function openSettings(page, app) {
  await page.goto(app.url());
  await expect(page.getByRole('status')).toHaveText('open');
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toBeVisible();
  return dialog;
}
const rowOf = (dialog, key) => dialog.locator('.set-row[data-key="' + key + '"]');

test('header button -> the dialog lists the 23 Tier-1 keys in 5 groups; no Tier-0 key', async ({ page, app }) => {
  const dialog = await openSettings(page, app);
  await expect(dialog.locator('.set-row')).toHaveCount(23);
  await expect(dialog.locator('.set-group-name')).toHaveText(['Model', 'Memory', 'Context', 'Files', 'App']);
  await expect(rowOf(dialog, 'SQLITE_PATH')).toHaveCount(0);
  await expect(rowOf(dialog, 'PORT')).toHaveCount(0);
  await expect(dialog.locator('.set-banner')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('change RECALL_TOP_K -> Save -> "Restart to apply"; after a restart the value runs', async ({ page, app }) => {
  let dialog = await openSettings(page, app);
  let row = rowOf(dialog, 'RECALL_TOP_K');
  await expect(row.getByRole('button', { name: 'Save' })).toBeDisabled();
  await row.getByRole('textbox').fill('8');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(row.locator('.set-chip.is-restart')).toHaveText('Restart to apply');
  await expect(row.locator('.set-chip.is-saved')).toHaveText('saved');
  await expect(dialog.locator('.set-banner')).toBeVisible();
  expect(app.savedSettings()).toEqual({ RECALL_TOP_K: '8' });

  // the plan's "change a key and see it applied": restart the server, reload the page
  await app.stop();
  await app.start();
  page.allowConsole(/WebSocket|ERR_CONNECTION|net::/);
  dialog = await openSettings(page, app);
  row = rowOf(dialog, 'RECALL_TOP_K');
  await expect(row.getByRole('textbox')).toHaveValue('8');
  await expect(row.locator('.set-chip.is-restart')).toHaveCount(0);
  await expect(dialog.locator('.set-banner')).toBeHidden();
  // Reset goes back to the default; that needs a restart again
  await row.getByRole('button', { name: 'Reset' }).click();
  await expect(row.locator('.set-chip.is-restart')).toBeVisible();
  await expect(row.getByRole('textbox')).toHaveValue('5');
  expect(app.savedSettings()).toEqual({});
});

test('a bad value: the server refuses it; the message shows under the row; nothing is stored', async ({ page, app }) => {
  const dialog = await openSettings(page, app);
  const row = rowOf(dialog, 'LLAMACPP_THREADS');
  await row.getByRole('textbox').fill('four');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(row.locator('.set-error')).toContainText('expected an integer');
  await expect(row.getByRole('textbox')).toHaveValue('four');
  const top = rowOf(dialog, 'RECALL_TOP_K');
  await top.getByRole('textbox').fill('-5');
  await top.getByRole('button', { name: 'Save' }).click();
  await expect(top.locator('.set-error')).toContainText('1-10');
  expect(app.savedSettings()).toEqual({});
});

test('a switch and a list save at once on change', async ({ page, app }) => {
  const dialog = await openSettings(page, app);
  await rowOf(dialog, 'OPEN_BROWSER').getByRole('checkbox').uncheck();
  await rowOf(dialog, 'LOG_LEVEL').getByRole('combobox').selectOption('debug');
  await expect.poll(() => app.savedSettings()).toEqual({ OPEN_BROWSER: 'off', LOG_LEVEL: 'debug' });
});

test('390 px: one column, no horizontal scroll', async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = await openSettings(page, app);
  await expect(dialog.locator('.set-row').first()).toBeVisible();
  const wide = await page.evaluate(() => {
    const d = document.querySelector('aperio-settings dialog');
    return document.documentElement.scrollWidth > window.innerWidth || d.scrollWidth > d.clientWidth;
  });
  expect(wide).toBe(false);
});
