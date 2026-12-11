import { test, expect } from "../fixtures/aperio.js";

const rightEdge = (locator) => locator.evaluate((node) => node.getBoundingClientRect().right);

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("the chat fills the screen and nothing sticks out", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#chatInput")).toBeVisible();
    expect(await page.locator(".chat-area").evaluate((node) => node.clientWidth)).toBe(390);
    const outside = await page.evaluate(() => [...document.querySelectorAll("header *, .chat-area *")]
      .filter((node) => node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().right > innerWidth + 1)
      .map((node) => node.id || node.className));
    expect(outside).toEqual([]);
    await page.fill("#chatInput", "hello from a phone");
    await page.tap("#sendBtn");
    await expect(page.locator(".message.user")).toContainText("hello from a phone");
  });

  test("the side list opens, holds the theme buttons, and closes on a tap outside", async ({ page }) => {
    await page.goto("/");
    const sidebar = page.locator(".sidebar");
    await expect(sidebar).toBeHidden();
    await page.tap("#sidebarToggle");
    await expect(sidebar).toBeVisible();
    await expect(sidebar.locator(".theme-switcher").first()).toBeVisible();
    await page.touchscreen.tap(380, 500);
    await expect(sidebar).toBeHidden();
    await page.tap("#sidebarToggle");
    await page.tap("#historyBtn");
    await expect(page.locator(".sessions-panel")).toBeVisible();
    await expect(sidebar).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem("aperio-sidebar"))).toBeNull();
  });

  test("Sign out is in the power menu, and only when the login is on", async ({ page }) => {
    await page.goto("/");
    await page.tap("#powerBtn");
    await expect(page.getByRole("menuitem", { name: "Restart server" })).toBeVisible();
    await expect(page.locator("#powerSignOutBtn")).toBeHidden();

    await page.route("**/api/config/client", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ json: { ...(await response.json()), login: true } });
    });
    await page.route("**/auth/logout", (route) => route.fulfill({ body: "signed out" }));
    await page.reload();
    await page.tap("#powerBtn");
    await expect(page.locator("#powerSignOutBtn")).toBeVisible();
    expect(await rightEdge(page.locator("#powerPopover"))).toBeLessThanOrEqual(390);
    await page.tap("#powerSignOutBtn");
    await expect(page).toHaveURL(/\/auth\/logout$/);
  });
});

test("on a computer the side list and the theme buttons stay in place", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".sidebar")).toBeVisible();
  expect(await page.locator(".sidebar").evaluate((node) => node.getBoundingClientRect().width)).toBe(280);
  await expect(page.locator("header .theme-switcher")).toHaveCount(2);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".sidebar .theme-switcher")).toHaveCount(2);
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(page.locator("header .theme-switcher")).toHaveCount(2);
});
