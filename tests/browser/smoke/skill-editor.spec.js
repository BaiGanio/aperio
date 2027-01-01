import { expect, test } from "../fixtures/aperio.js";

test("the skill editor has no keyword field and saves the rest", async ({ page }, testInfo) => {
  const saved = [];
  await page.route("**/api/skill", (route) => {
    saved.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true, skill: {} } });
  });
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => window.ws?.readyState)).toBe(1);
  await page.evaluate(() => window.openSkillEditor("", { isNew: true }));
  await expect(page.locator("#skEditName")).toBeVisible();
  await expect(page.locator("#skEditKeywords")).toHaveCount(0);
  await page.locator("#skEditName").fill("my-skill");
  await page.locator("#skEditDesc").fill("Use it for tests.");
  await page.locator("#skEditBody").fill("Do it.");
  await page.screenshot({ path: testInfo.outputPath("editor.png") });
  await page.locator("#skEditSave").click();
  await expect.poll(() => saved).toEqual([{ name: "my-skill", description: "Use it for tests.", load: "on-demand", body: "Do it." }]);
});
