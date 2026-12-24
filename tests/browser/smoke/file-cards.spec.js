import { expect, test } from "../fixtures/aperio.js";

for (const width of [1290, 1500, 700, 390]) {
  test(`four file cards keep their buttons inside at ${width} px with large text`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    await expect(page.locator(".message.ai .bubble").first()).toBeVisible();
    await page.evaluate(() => {
      document.documentElement.style.setProperty("--font-scale", 1.25);
      const bubble = document.querySelector(".message.ai .bubble");
      for (const filename of ["expenses.csv", "category_totals.json", "expenses_totals.xlsx", "summary.md"]) {
        _appendGeneratedFileCard(bubble, { filename, url: `/scratch/x/${filename}`, sizeKb: "1.0", path: `/x/${filename}` });
      }
    });
    await expect(page.locator(".generated-file-card")).toHaveCount(4);
    const outside = await page.locator(".generated-file-card").evaluateAll((cards) => cards.filter((card) => {
      const box = card.getBoundingClientRect();
      return [...card.querySelectorAll(".gfc-btn")].some((button) => {
        const { left, right } = button.getBoundingClientRect();
        return left < box.left || right > box.right;
      });
    }).length);
    expect(outside).toBe(0);
  });
}
