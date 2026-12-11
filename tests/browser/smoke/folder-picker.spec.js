import { test, expect } from "../fixtures/aperio.js";

const ROOT = { name: "/", path: "/" };
const HOME = { name: "home", path: "/home" };
const TREE = {
  "/": [{ ...HOME, canOpen: true }],
  "/home": [
    { name: "Documents", path: "/home/Documents", canOpen: true },
    { name: "Private", path: "/home/Private", canOpen: false },
  ],
  "/home/Documents": [],
};
const CRUMBS = {
  "/": [ROOT],
  "/home": [ROOT, HOME],
  "/home/Documents": [ROOT, HOME, { name: "Documents", path: "/home/Documents" }],
};

test.beforeEach(({ browserDiagnostics }) => browserDiagnostics.allowConsole(/status of (501|404)/));

async function openPicker(page, start = "/home") {
  await page.route("**/api/pick-folder", (route) => route.fulfill({ status: 501, json: { error: "no picker" } }));
  await page.route("**/api/folders**", (route) => {
    const path = new URL(route.request().url()).searchParams.get("path") ?? start;
    if (!TREE[path]) return route.fulfill({ status: 404, json: { error: "missing" } });
    return route.fulfill({ json: { path, crumbs: CRUMBS[path], folders: TREE[path], limitedTo: null } });
  });
  await page.goto("/");
  await page.click("#configBtn");
  await page.locator("#stovNav").getByText("Allowed folders").click();
  await page.click(".paths-pick-btn");
  const dialog = page.locator("#folderPicker");
  await expect(dialog).toBeVisible();
  return dialog;
}

test("a server without a screen shows its own folders, and the choice fills the box", async ({ page }) => {
  const dialog = await openPicker(page);
  await expect(dialog).toContainText("Pick a folder on 127.0.0.1");
  await expect(dialog.getByRole("button", { name: "Private" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Documents" }).click();
  await expect(dialog).toContainText("No folders in here");
  await dialog.locator("#folderPickerUse").click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("#path-input")).toHaveValue("/home/Documents");
});

test("the path on top goes back up", async ({ page }) => {
  const dialog = await openPicker(page, "/home/Documents");
  await dialog.locator(".folder-crumb", { hasText: "home" }).click();
  await expect(dialog.getByRole("button", { name: "Documents" })).toBeVisible();
});

test("Escape closes only the folder list and changes nothing", async ({ page }) => {
  const dialog = await openPicker(page);
  await dialog.getByRole("button", { name: "Documents" }).waitFor();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.locator(".paths-pick-btn")).toBeVisible();
  await expect(page.locator("#path-input")).toHaveValue("");
});

test("a folder that cannot be opened says so and cannot be used", async ({ page }) => {
  const dialog = await openPicker(page, "/gone");
  await expect(dialog).toContainText("This folder cannot be opened.");
  await expect(dialog.locator("#folderPickerUse")).toBeDisabled();
});

test("on a phone the list fits the screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.evaluate(() => document.getElementById("folderPicker").showModal());
  const box = await page.locator("#folderPicker").boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
});
