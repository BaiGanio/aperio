import { test, expect } from "../fixtures/aperio.js";

test("the certificate box shows only for SQL Server, is off at first, and is sent", async ({ page }) => {
  let sent;
  await page.route("**/api/database/connections", (route) => {
    if (route.request().method() !== "POST") return route.fulfill({ json: { connections: [] } });
    sent = route.request().postDataJSON();
    return route.fulfill({ json: { ok: true, connections: [] } });
  });
  await page.goto("/");
  await page.click("#configBtn");
  await page.locator("#stovNav").getByText("Database connections").click();
  const box = page.locator("#dbcTrustCertificate");
  await page.selectOption("#dbcEngine", "postgres");
  await expect(box).toBeHidden();
  await page.selectOption("#dbcEngine", "mssql");
  await expect(box).toBeVisible();
  await expect(box).not.toBeChecked();
  await box.check();
  await page.fill("#dbcName", "shop");
  await page.fill("#dbcHost", "db.test");
  await page.click("#dbcSave");
  await expect.poll(() => sent?.trustServerCertificate).toBe(true);
});
