import { test, expect } from "@playwright/test";

for (const width of [320,360,375,390,414,430,768,1024,1280,1440,1920]) {
  test("Главная: адаптивность и переход, ширина " + width, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const hero = page.locator("main > .hero");
    await expect(hero.getByRole("heading", { level: 1 })).toHaveText(/Один сервис.*несколько путей.*к твоему будущему/);
    const start = hero.getByRole("button", { name: "Начать маршрут →" });
    await expect(start).toBeEnabled();
    await expect(start).toHaveCSS("background-image", /linear-gradient/);
    await expect(hero).toHaveCSS("background-image", /linear-gradient/);
    await expect(start).toHaveCSS("color", "rgb(255, 255, 255)");
    await expect(page.locator(".feature-row li")).toHaveCount(4);
    await expect(page.locator(".logo b").first()).toHaveCSS("color", "rgb(8, 115, 206)");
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

test("Справка меняет карту пути по классу с клавиатуры", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/how-it-works");
  const map = page.locator("#route");
  const younger = map.getByRole("radio", { name: "1–4 классы" });
  await expect(younger).toBeChecked();
  await expect(map.getByRole("heading", { name: "Открой подходящие направления" })).toBeVisible();
  await younger.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(map.getByRole("radio", { name: "9–11 классы" })).toBeChecked();
  await expect(map.getByRole("heading", { name: "Открой профессиональные гипотезы" })).toBeVisible();
  await expect(map.getByText("Подбери кружки, курсы и программы в колледжах и вузах.")).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await page.getByRole("link", { name: "Выбрать свой класс →" }).click();
  await expect(page).toHaveURL(/#ages$/);
});

test("Фирменная авторизация сохраняет доступность и отдельную вторичную навигацию", async ({ page }, testInfo) => {
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/account");
    const shell = page.locator(".account-shell");
    await expect(shell).toBeVisible();
    const cta = shell.locator(".pill.primary").first();
    await expect(cta).toBeVisible();
    await expect(cta).toHaveCSS("background-image", /linear-gradient/);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({path:testInfo.outputPath("brand-account-"+width+".png"),fullPage:true,animations:"disabled"});
  }
});
