// T3.4b - the memory sidebar in a real browser (spec S3.4b §3 "Browser").
// Real server in-process, fake runner, fake desk (fixtures/app.js). No model, no DB.

/* global window, document */
import { test, expect } from './fixtures/app.js';

const side = (page) => page.locator('aperio-sidebar');
async function load(page, app) {
  await page.goto(app.url());
  await expect(page.getByRole('status')).toHaveText('open');
}

test('rows show at load, grouped by type in the v1 order, with counts', async ({ page, app }) => {
  await load(page, app);
  await expect(side(page).locator('.sb-group-head')).toHaveText([/Facts\s*2/, /Preferences\s*1/]);
  await expect(side(page).locator('.sb-count')).toHaveText('3');
  await expect(side(page).getByText('Home lab', { exact: true })).toBeVisible();
});

test('more than 3 in a group: "Show N more" shows the rest; closing a group survives a reload', async ({ page, app }) => {
  app.desk.seed(Array.from({ length: 5 }, (_, i) => ({ id: 'f' + i, type: 'fact', title: 'Fact ' + i, content: 'Fact number ' + i + '.',
    createdAt: '2026-11-2' + (5 - i) + 'T08:00:00.000Z', updatedAt: '2026-11-24T08:00:00.000Z' })));
  await load(page, app);
  await expect(side(page).locator('.sb-item')).toHaveCount(3);
  await side(page).getByRole('button', { name: 'Show 2 more' }).click();
  await expect(side(page).locator('.sb-item')).toHaveCount(5);
  await side(page).locator('.sb-group-head').first().click();
  await expect(side(page).locator('.sb-item:visible')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('status')).toHaveText('open');
  await expect(side(page).locator('.sb-group-head').first()).toHaveAttribute('aria-expanded', 'false');
});

test('click an item → the table opens on that row', async ({ page, app }) => {
  await load(page, app);
  await side(page).getByText('Home lab', { exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Memories' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('tbody tr.is-focus')).toContainText('Home lab');
});

test('model forgets a row in a turn → it leaves the sidebar (table never opened)', async ({ page, app }) => {
  await load(page, app);
  await expect(side(page).getByText('Home lab', { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Message' }).fill('forget home lab');
  await page.getByRole('textbox', { name: 'Message' }).press('Enter');
  await expect(side(page).getByText('Home lab', { exact: true })).toHaveCount(0);
  await expect(side(page).locator('.sb-count')).toHaveText('2');
});

test('one filter: typed in the sidebar, the table shows the same', async ({ page, app }) => {
  await load(page, app);
  await side(page).getByRole('searchbox').fill('coffee');
  await expect(side(page).locator('.sb-item')).toHaveCount(1);
  await side(page).getByRole('button', { name: 'Table' }).click();
  const dialog = page.getByRole('dialog', { name: 'Memories' });
  await expect(dialog.getByRole('searchbox')).toHaveValue('coffee');
  await expect(dialog.locator('tbody tr:visible')).toHaveCount(1);
});

test('toggle hides the sidebar, the chat takes the width; it stays hidden after a reload (1a)', async ({ page, app }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await load(page, app);
  const toggle = page.getByRole('button', { name: 'Show or hide memories' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await toggle.click();
  await expect(side(page)).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  const mainW = await page.locator('main.app-main').evaluate((m) => m.getBoundingClientRect().width);
  expect(mainW).toBeGreaterThan(1200);
  await page.reload();
  await expect(page.getByRole('status')).toHaveText('open');
  await expect(side(page)).toBeHidden();
  await toggle.click();
  await expect(side(page)).toBeVisible();
});

test('390 px: the drawer is closed at load, opens, the backdrop closes it; no horizontal scroll', async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await load(page, app);
  await expect(side(page)).toBeHidden();
  await page.getByRole('button', { name: 'Show or hide memories' }).click();
  await expect(side(page)).toBeVisible();
  await expect(side(page).getByText('Home lab', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
  await page.mouse.click(370, 400);
  await expect(side(page)).toBeHidden();
});

test('hostile content stays text in the sidebar; an empty store says so', async ({ page, app }) => {
  await load(page, app);
  await expect(side(page).getByText('<img src=x onerror=')).toBeVisible();
  expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
  app.desk.seed([]);
  await page.reload();
  await expect(side(page).getByText('Nothing saved yet.')).toBeVisible();
});
