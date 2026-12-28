import { expect, test } from "../fixtures/aperio.js";

const QUESTION = { type: "switch_needs_choice", provider: "deepseek", model: "deepseek-chat", current: { name: "llamacpp", model: "qwen" } };
const dispatch = (page, message) => page.evaluate((msg) => window.Aperio.streamRouter.dispatch(msg), message);
const switched = (page) => dispatch(page, { type: "provider", name: "deepseek", model: "deepseek-chat", local: false });

async function ask(page) {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => window.ws?.readyState)).toBe(1);
  await expect(page.locator(".message.ai").first()).toBeVisible();
  await page.evaluate(() => { window.sentFrames = []; window.ws.send = (raw) => window.sentFrames.push(JSON.parse(raw)); });
  await dispatch(page, QUESTION);
  return page.locator(".action-confirm-wrap[data-model-switch]");
}

const answers = (page) => page.evaluate(() => window.sentFrames.filter((frame) => frame.type === "switch_model"));

test("keep: sends the answer, and the card goes away after the switch", async ({ page }) => {
  const card = await ask(page);
  await expect(card).toContainText("Switch to DeepSeek in the cloud?");
  await card.getByRole("button", { name: "Keep this chat" }).click();
  expect(await answers(page)).toEqual([{ type: "switch_model", provider: "deepseek", model: "deepseek-chat", history: "keep" }]);
  await dispatch(page, { type: "provider", name: "llamacpp", model: "qwen", local: true });
  await expect(card).toHaveCount(1);
  await switched(page);
  await expect(card).toHaveCount(0);
});

test("new: loads a fresh chat after the switch", async ({ page }) => {
  const card = await ask(page);
  await card.getByRole("button", { name: "Start a new chat" }).click();
  expect((await answers(page))[0].history).toBe("new");
  await Promise.all([page.waitForEvent("load"), switched(page).catch(() => {})]);
  await expect(card).toHaveCount(0);
});

test("don't switch: sends nothing", async ({ page }) => {
  const card = await ask(page);
  await card.getByRole("button", { name: "Don't switch" }).click();
  await expect(card).toHaveCount(0);
  expect(await answers(page)).toEqual([]);
});

test("the settings panel closes, so the question is in view", async ({ page }) => {
  await ask(page);
  await page.evaluate(() => window.toggleSettingsPanel());
  await dispatch(page, QUESTION);
  await expect(page.locator(".action-confirm-wrap[data-model-switch]")).toBeInViewport();
  await expect(page.locator("#modelStatus")).toHaveText("Answer the question in the chat first");
});
