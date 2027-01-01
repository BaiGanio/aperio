import { expect, test } from "../fixtures/aperio.js";

const CHANGE = { setting: "text-size", label: "Text size", old: "1", value: "1.2", from: "100%", to: "120%", needsRestart: false, cloud: null };
const dispatch = (page, message) => page.evaluate((msg) => window.Aperio.streamRouter.dispatch(msg), message);
const frames = (page) => page.evaluate(() => window.sentFrames);

async function show(page, change = CHANGE) {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => window.ws?.readyState)).toBe(1);
  await expect(page.locator(".message.ai").first()).toBeVisible();
  await page.evaluate(() => { window.sentFrames = []; window.ws.send = (raw) => window.sentFrames.push(JSON.parse(raw)); });
  await dispatch(page, { type: "action_confirm_pending", token: "set_ab12", tool: "propose_setting", label: "x", summary: "x", change });
  return page.locator(".setting-card");
}

for (const [button, decision] of [["Yes, change it", "approve"], ["No", "reject"]]) {
  test(`${button}: sends one decision, and the card goes away when the server answers`, async ({ page }) => {
    const card = await show(page);
    await expect(card).toContainText("Change “Text size”?");
    await expect(card.locator(".setting-card-value")).toHaveText(["Now100%", "New120%"]);
    await expect(card).toContainText("Works at once.");
    await card.getByRole("button", { name: button, exact: true }).click();
    expect(await frames(page)).toEqual([{ type: "interrupt_decision", id: "set_ab12", decision }]);
    await expect(card.getByRole("button", { name: "No", exact: true })).toBeDisabled();
    await dispatch(page, { type: "interrupt_decided", interrupt: { id: "set_ab12" }, decision });
    await expect(card).toHaveCount(0);
  });
}

test("the replay after a page reload shows the same card once", async ({ page }) => {
  const card = await show(page);
  const replay = { type: "interrupts", interrupts: [{ id: "set_ab12", tool: "propose_setting", arguments: CHANGE, allowedDecisions: ["approve", "reject"] }] };
  await dispatch(page, replay);
  await expect(card).toHaveCount(1);
  await card.getByRole("button", { name: "Yes, change it" }).click();
  await dispatch(page, replay);
  await expect(card.getByRole("button", { name: "Yes, change it" })).toBeEnabled();
  await dispatch(page, { type: "interrupts", interrupts: [] });
  await expect(card).toHaveCount(0);
  await dispatch(page, replay);
  await expect(card).toContainText("120%");
});

test("the restart button waits for the user, and asks before it stops a running chat", async ({ page }) => {
  const posts = [];
  await page.route("**/api/restart", (route) => { posts.push(route.request().method()); return route.fulfill({ status: 500, json: { error: "stop here" } }); });
  await show(page);
  await dispatch(page, { type: "setting_applied", setting: "text-size", value: "1.2", screen: { key: "aperio-font-scale", value: "1.2" }, needsRestart: false });
  const card = page.locator(".setting-card[data-restart]");
  await expect(card).toHaveCount(0);
  const saved = { type: "setting_applied", setting: "APERIO_DOCGRAPH", value: "on", screen: null, needsRestart: true };
  await dispatch(page, saved);
  await dispatch(page, saved);
  await expect(card).toHaveCount(1);
  expect(posts).toEqual([]);
  await card.getByRole("button", { name: "Restart now" }).click();
  await expect(page.locator(".confirm-modal, #confirmModal").first()).toContainText("Any in-progress chat");
  expect(posts).toEqual([]);
  await page.locator("#confirmOkBtn").click();
  await expect.poll(() => posts).toEqual(["POST"]);
});

test("a change after outside text shows a warning, and a normal one does not", async ({ page }) => {
  const card = await show(page, { ...CHANGE, outside: "notes.md" });
  await expect(card.locator(".is-warning")).toContainText("Aperio read notes.md just before. Did you ask for this change?");
  await dispatch(page, { type: "interrupts", interrupts: [] });
  await dispatch(page, { type: "action_confirm_pending", token: "set_cd34", tool: "propose_setting", change: { ...CHANGE, outside: null } });
  await expect(card.locator(".is-warning")).toHaveCount(0);
});

test("Later closes the restart card", async ({ page }) => {
  await show(page);
  await dispatch(page, { type: "setting_applied", setting: "APERIO_DOCGRAPH", value: "on", screen: null, needsRestart: true });
  const card = page.locator(".setting-card[data-restart]");
  await card.getByRole("button", { name: "Later" }).click();
  await expect(card).toHaveCount(0);
});

test("a cloud provider and a restart are said on the card, and HTML stays text", async ({ page }) => {
  const evil = "<img src=x onerror=window.hacked=1>";
  const card = await show(page, { ...CHANGE, setting: "AI_PROVIDER", label: "Ai Provider", from: evil, to: "deepseek-" + "x".repeat(120), needsRestart: true, cloud: "deepseek" });
  await expect(card).toContainText("go to DeepSeek in the cloud");
  await expect(card).toContainText("Works after a restart");
  await expect(card).toContainText(evil);
  await expect(card.locator("img")).toHaveCount(0);
  expect(await page.evaluate(() => window.hacked)).toBeUndefined();
  const overflow = await card.evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(overflow).toBe(false);
});
