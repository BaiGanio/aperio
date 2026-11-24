// T3.3 - chat + streaming in a real browser (spec S3.3 §3 "Browser").
// The fixture's fake model picks a script by the message text. Every test also fails
// on a console error, a page error or a CSP violation (fixtures/app.js).

/* global window, Event */
import { test, expect } from './fixtures/app.js';

async function open(page, app) {
  await page.goto(app.url());
  await expect(page.getByRole('status')).toHaveText('open');
  return { input: page.locator('aperio-composer textarea'), chat: page.locator('aperio-chat') };
}
async function say(page, input, text) {
  await input.fill(text);
  await input.press('Enter');
}

test('a turn: user message, recall line, tool line, reasoning closed, markdown answer, input back', async ({ page, app }) => {
  const { input, chat } = await open(page, app);
  await expect(chat).toContainText('Ask anything');
  await say(page, input, 'hello');
  await expect(chat.locator('.msg-user')).toHaveText('hello');
  await expect(chat.locator('.note-recall')).toContainText('Likes coffee black');
  await expect(chat.locator('.note-tool')).toContainText('remember');
  await expect(chat.locator('.note-tool')).toHaveAttribute('data-ok', 'true');
  const answer = chat.locator('.msg-answer').last();
  await expect(answer.locator('h2')).toHaveText('Coffee');
  await expect(answer.locator('strong')).toHaveText('black');
  await expect(answer.locator('li')).toHaveCount(2);
  await expect(chat.locator('details.msg-reasoning')).not.toHaveAttribute('open', '');
  await expect(input).toBeEnabled();
  await expect(input).toHaveValue('');
});

test('Enter sends, Shift+Enter makes a new line', async ({ page, app }) => {
  const { input, chat } = await open(page, app);
  await input.fill('a');
  await input.press('Shift+Enter');
  await input.pressSequentially('b');
  await expect(input).toHaveValue('a\nb');
  await expect(chat.locator('.msg-user')).toHaveCount(0);
  await input.press('Enter');
  await expect(chat.locator('.msg-user')).toHaveText('a\nb');
});

test('Stop ends a running turn and gives the input back', async ({ page, app }) => {
  const { input, chat } = await open(page, app);
  await say(page, input, 'hang');
  const stop = page.getByRole('button', { name: 'Stop' });
  await expect(stop).toBeVisible();
  await expect(chat.locator('.msg-answer')).toContainText('Working on it');
  await stop.click();
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();
  await expect(input).toBeEnabled();
});

test('hostile markup in an answer stays text: no script runs, no image, no javascript: link', async ({ page, app }) => {
  const { input, chat } = await open(page, app);
  await say(page, input, 'xss');
  const answer = chat.locator('.msg-answer').last();
  await expect(answer).toContainText('<img src=x onerror=');
  await expect(answer).toContainText('<script>window.__pwned=3</script>');
  expect(await chat.locator('img, script').count()).toBe(0);
  expect(await chat.locator('a[href^="javascript"]').count()).toBe(0);
  expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
});

test('the server goes away mid-turn: "connection lost", input unlocks once the socket is back', async ({ page, app }) => {
  page.allowConsole(/WebSocket connection to .* failed/);
  const { input, chat } = await open(page, app);
  await say(page, input, 'hang');
  await expect(chat.locator('.msg-answer')).toContainText('Working on it');
  await app.stop();
  await expect(chat.locator('.note-lost')).toBeVisible();
  await expect(input).toBeDisabled();
  await app.start();
  await expect(page.getByRole('status')).toHaveText('open', { timeout: 15_000 });
  await expect(input).toBeEnabled();
});

test('follows the bottom only while the reader is there', async ({ page, app }) => {
  const { input, chat } = await open(page, app);
  await say(page, input, 'scroll');
  await expect(chat).toContainText('Line 20 of');
  await chat.evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); });
  await expect(chat).toContainText('Line 120 of', { timeout: 15_000 });
  expect(await chat.evaluate((el) => el.scrollTop)).toBeLessThan(50);
  await chat.evaluate((el) => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')); });
  await say(page, input, 'scroll');
  await expect(chat.locator('.msg-answer').last()).toContainText('Line 120 of', { timeout: 15_000 });
  expect(await chat.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(120);
});
