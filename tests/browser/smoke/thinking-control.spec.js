import { expect, test } from "../fixtures/aperio.js";

const SETTING = "**/api/settings/config.LLAMACPP_THINKING";

async function open(page, thinking) {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => window.ws?.readyState)).toBe(1);
  await expect(page.locator(".message.ai").first()).toBeVisible();
  await announce(page, thinking);
}

const dispatch = (page, message) => page.evaluate((msg) => window.Aperio.streamRouter.dispatch(msg), message);
const announce = (page, thinking) => dispatch(page, { type: "provider", name: "llamacpp", model: "org/model", thinks: true, thinking });

async function think(page) {
  await dispatch(page, { type: "reasoning_start" });
  await dispatch(page, { type: "reasoning_token", text: "9 is more than 1." });
  await dispatch(page, { type: "reasoning_done" });
}

function saveWith(page, status) {
  const saved = [];
  return page.route(SETTING, async (route) => {
    if (route.request().method() !== "PUT") return route.fulfill({ json: { value: null } });
    saved.push(route.request().postDataJSON().value);
    return route.fulfill({ status, json: {} });
  }).then(() => saved);
}

test("the two switches do two different things", async ({ page }) => {
  const saved = await saveWith(page, 200);
  await open(page, { mode: "switch", on: true });
  await think(page);
  await page.click("#thinkBtn");
  const model = page.getByRole("switch", { name: "Model thinks" });
  const show = page.getByRole("switch", { name: "Show thinking" });
  await expect(page.locator(".reasoning-wrap")).toBeVisible();

  await show.click();
  await expect(page.locator("#thinkState")).toHaveText("on, hidden");
  await expect(page.locator(".reasoning-wrap")).toBeHidden();
  await expect(model).toBeChecked();
  expect(saved).toEqual([]);

  await show.click();
  await expect(page.locator(".reasoning-wrap")).toBeVisible();
  await model.click();
  await expect(page.locator("#thinkState")).toHaveText("off");
  await expect(show).toBeDisabled();
  await expect.poll(() => saved).toEqual(["off"]);
  await page.keyboard.press("Escape");
  await expect(page.locator("#thinkPopover")).toBeHidden();
  await expect(page.locator("#thinkBtn")).toBeFocused();
});

test("a failed save puts the switch back and says so", async ({ page, browserDiagnostics }) => {
  browserDiagnostics.allowConsole(/status of 500/);
  await saveWith(page, 500);
  await open(page, { mode: "switch", on: true });
  await page.click("#thinkBtn");
  const model = page.getByRole("switch", { name: "Model thinks" });
  await model.click();
  await expect(page.locator("#modelThinksHelp")).toHaveText("Could not save. Try again.");
  await expect(model).toBeChecked();
});

test("each kind of model says what is possible", async ({ page }) => {
  await open(page, { mode: "unknown", on: false });
  await expect(page.locator("#thinkMenu")).toBeHidden();
  await announce(page, { mode: "always", on: true });
  await page.click("#thinkBtn");
  const model = page.locator("#modelThinksSwitch");
  const show = page.locator("#showThinkingSwitch");
  const help = page.locator("#modelThinksHelp");
  for (const [control, state, text, showEnabled] of [
    [{ mode: "always", on: true }, "on", "always thinks", true],
    [{ mode: "none", on: false }, "none", "cannot think", false],
    [{ mode: "cloud", on: true }, "on", "for this provider", true],
    [{ mode: "env", on: false }, "off", ".env", false],
  ]) {
    await announce(page, control);
    await expect(page.locator("#thinkState")).toHaveText(state);
    await expect(help).toContainText(text);
    await expect(model).toBeDisabled();
    await expect(page.locator("#modelThinksLock")).toBeVisible();
    expect(await show.isEnabled()).toBe(showEnabled);
  }
  await announce(page, { mode: "auto", on: null });
  await expect(page.locator("#thinkState")).toHaveText("auto");
  await expect(model).toBeHidden();
  await expect(show).toBeDisabled();
});

test("the panel fits on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, { mode: "switch", on: true });
  await page.click("#thinkBtn");
  const box = await page.locator("#thinkPopover").boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
});
