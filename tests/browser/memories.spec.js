// T3.4 - the memory table in a real browser (spec S3.4 §3 "Browser").
// The real S2.14 server in-process with a fake runner and a fake desk (fixtures/app.js):
// no model, no DB, no network. Every page fails on a console error or a CSP violation.

/* global window, document */
import { test, expect } from './fixtures/app.js';

async function openTable(page, app) {
  await page.goto(app.url());
  await expect(page.getByRole('status')).toHaveText('open');
  // S3.4b: the table opens from the sidebar; on a phone the sidebar is a closed drawer first.
  const table = page.getByRole('button', { name: 'Table' });
  if (!(await table.isVisible())) await page.getByRole('button', { name: 'Show or hide memories' }).click();
  await table.click();
  const dialog = page.getByRole('dialog', { name: 'Memories' });
  await expect(dialog).toBeVisible();
  return dialog;
}
const rowOf = (dialog, text) => dialog.locator('tbody tr').filter({ hasText: text });

test('open → rows newest first with the count; filter → "k of n"; Esc closes', async ({ page, app }) => {
  const dialog = await openTable(page, app);
  await expect(dialog.locator('tbody tr')).toHaveCount(3);
  await expect(dialog.locator('tbody tr').first()).toContainText('Coffee');
  await expect(dialog.locator('.mem-count')).toHaveText('3');
  await dialog.getByRole('searchbox').fill('COFFEE');
  await expect(dialog.locator('tbody tr:visible')).toHaveCount(1);
  await expect(dialog.locator('.mem-filter-info')).toHaveText('1 of 3');
  // In a search box Chrome's first Esc clears the text (all rows back); the next Esc closes.
  await page.keyboard.press('Escape');
  await expect(dialog.getByRole('searchbox')).toHaveValue('');
  await expect(dialog.locator('tbody tr:visible')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  // Open again: still works, same rows.
  await page.getByRole('button', { name: 'Table' }).click();
  await expect(dialog.locator('tbody tr')).toHaveCount(3);
});

test('edit → Save → the new text shows after the server answers; the store has it', async ({ page, app }) => {
  const dialog = await openTable(page, app);
  const row = rowOf(dialog, 'Coffee');
  await row.getByRole('button', { name: 'Edit' }).click();
  await row.locator('textarea').fill('Takes coffee black, one sugar.');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(rowOf(dialog, 'Coffee')).toContainText('Takes coffee black, one sugar.');
  await expect(rowOf(dialog, 'Coffee').locator('textarea')).toHaveCount(0);
  expect(app.desk.rows().find((r) => r.id === 'm1').content).toBe('Takes coffee black, one sugar.');
});

test('a refused edit (a secret): the error shows on the row, the text stays in the box', async ({ page, app }) => {
  const dialog = await openTable(page, app);
  const row = rowOf(dialog, 'Home lab');
  await row.getByRole('button', { name: 'Edit' }).click();
  await row.locator('textarea').fill('The key is sk-live-123456.');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(row.locator('.mem-error')).toContainText('looks like a secret');
  await expect(row.locator('textarea')).toHaveValue('The key is sk-live-123456.');
  expect(app.desk.rows().find((r) => r.id === 'm2').content).toBe('Runs a k3s home lab.');
});

test('delete → "Delete?" → Yes → the row goes after the server answers; No keeps it', async ({ page, app }) => {
  const dialog = await openTable(page, app);
  const row = rowOf(dialog, 'Home lab');
  await row.getByRole('button', { name: 'Delete' }).click();
  await row.getByRole('button', { name: 'No' }).click();
  await expect(row.getByRole('button', { name: 'Edit' })).toBeVisible();
  await row.getByRole('button', { name: 'Delete' }).click();
  await row.getByRole('button', { name: 'Yes' }).click();
  await expect(rowOf(dialog, 'Home lab')).toHaveCount(0);
  await expect(dialog.locator('.mem-count')).toHaveText('2');
});

test('model → table: the model forgets a row in a turn while the table is open → the row goes', async ({ page, app }) => {
  await page.goto(app.url());
  await expect(page.getByRole('status')).toHaveText('open');
  await page.getByRole('textbox', { name: 'Message' }).fill('forget home lab');
  await page.getByRole('textbox', { name: 'Message' }).press('Enter');
  // Open the table while the turn may still run; it refreshes at turn_complete.
  await page.getByRole('button', { name: 'Table' }).click();
  const dialog = page.getByRole('dialog', { name: 'Memories' });
  await expect(rowOf(dialog, 'Home lab')).toHaveCount(0);
  await expect(dialog.locator('tbody tr')).toHaveCount(2);
});

test('decision 1a: while a turn runs, Edit and Delete are off and a note says why; after Stop they are back', async ({ page, app }) => {
  await page.goto(app.url());
  await expect(page.getByRole('status')).toHaveText('open');
  await page.getByRole('textbox', { name: 'Message' }).fill('hang');
  await page.getByRole('textbox', { name: 'Message' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await page.getByRole('button', { name: 'Table' }).click();
  const dialog = page.getByRole('dialog', { name: 'Memories' });
  await expect(dialog.locator('.mem-banner')).toContainText('Aperio is answering');
  await expect(rowOf(dialog, 'Coffee').getByRole('button', { name: 'Edit' })).toBeDisabled();
  await expect(rowOf(dialog, 'Coffee').getByRole('button', { name: 'Delete' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();
  await page.getByRole('button', { name: 'Table' }).click();
  await expect(rowOf(dialog, 'Coffee').getByRole('button', { name: 'Edit' })).toBeEnabled();
  await expect(dialog.locator('.mem-banner')).toHaveCount(0);
});

test('hostile content stays text: no script runs', async ({ page, app }) => {
  const dialog = await openTable(page, app);
  await expect(rowOf(dialog, 'Odd content')).toContainText('<img src=x onerror=');
  await expect(dialog.locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
});

test('an empty store says "Nothing saved yet."', async ({ page, app }) => {
  app.desk.seed([]);
  const dialog = await openTable(page, app);
  await expect(dialog.getByText('Nothing saved yet.')).toBeVisible();
});

test('more than 200 rows: "Showing the newest 200 of N" (decision 3a)', async ({ page, app }) => {
  app.desk.seed(Array.from({ length: 205 }, (_, i) => ({ id: 'r' + i, type: 'fact', title: 'Row ' + i, content: 'Row ' + i + '.',
    createdAt: '2026-11-24T08:00:00.000Z', updatedAt: '2026-11-24T08:00:00.000Z' })));
  const dialog = await openTable(page, app);
  await expect(dialog.locator('.mem-banner')).toHaveText('Showing the newest 200 of 205.');
  await expect(dialog.locator('tbody tr')).toHaveCount(200);
});

for (const [w, h, theme] of [[390, 844, 'light'], [390, 844, 'dark'], [1280, 800, 'dark']]) {
  test('no horizontal scroll at ' + w + ' px, ' + theme, async ({ page, app }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.emulateMedia({ colorScheme: theme });
    const dialog = await openTable(page, app);
    await rowOf(dialog, 'Coffee').getByRole('button', { name: 'Edit' }).click();
    const over = await dialog.evaluate((d) => {
      const body = d.querySelector('.mem-body');
      return { page: document.documentElement.scrollWidth > window.innerWidth, body: body.scrollWidth > body.clientWidth + 1 };
    });
    expect(over).toEqual({ page: false, body: false });
  });
}
