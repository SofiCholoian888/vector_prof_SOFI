import { test, expect } from "@playwright/test";

for (const width of [320,375,390,430,768,1024,1280,1440,1920]) {
  test("Главная: адаптивность и переход, ширина " + width, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const hero = page.locator("main > .hero");
    await expect(hero.getByRole("heading", { level: 1 })).toHaveText(/Твоё будущее/);
    const start = hero.getByRole("button", { name: "Начать исследование →" });
    await expect(start).toBeEnabled();
    await expect(hero.getByRole("button", { name: /Демо-версия/ })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    if (width === 390 || width === 1440) {
      await page.evaluate(async () => { await document.fonts.ready; });
      const art = hero.locator("img").first();
      await expect.poll(() => art.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath("home-" + width + ".png"), fullPage: true, animations: "disabled", timeout: 30000 });
    }
    await start.click();
    await expect(page.getByRole("navigation", { name: "Хлебные крошки" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Как хочешь начать?" })).toBeVisible();
  });
}
