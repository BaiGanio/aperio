import { test, expect } from "../fixtures/aperio.js";

async function openApp(page) {
  await page.goto("/");
  await page.waitForFunction(() => typeof window.toggleSettingsPanel === "function");
}

test("Escape does not open the Settings panel when it was never opened", async ({ page }) => {
  await openApp(page);
  const panel = page.locator("#settings-panel");
  await expect(panel).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});

test("Escape closes the Settings panel when it is open", async ({ page }) => {
  await openApp(page);
  const panel = page.locator("#settings-panel");
  await page.evaluate(() => window.toggleSettingsPanel());
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});
