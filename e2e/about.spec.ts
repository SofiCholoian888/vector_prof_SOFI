import { expect, test } from "@playwright/test";

test("the project page is linked on mobile and supports direct anchors and keyboard disclosure", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/");

  const primary = page.getByRole("navigation", { name: "Основная навигация" });
  await expect(primary.getByRole("link", { name: "О проекте" })).toBeVisible();
  await expect(page.getByRole("contentinfo").getByRole("link", { name: "О проекте" })).toHaveAttribute("href", "/about");
  await primary.getByRole("link", { name: "О проекте" }).click();
  await expect(page.getByRole("heading", { name: "О проекте «Вектор»", level: 1 })).toBeVisible();

  const contents = page.getByRole("navigation", { name: "Разделы страницы" });
  await expect(contents.getByRole("link")).toHaveCount(8);
  for (const id of ["purpose", "user-journey", "architecture", "recommendations", "data", "safety", "testing", "team"]) {
    await page.goto(`/about#${id}`);
    await expect(page.locator(`#${id}-title`)).toBeInViewport();
  }
  await contents.getByRole("link", { name: "Архитектура", exact: true }).click();
  await expect(page).toHaveURL(/\/about#architecture$/);
  await expect(page.getByRole("heading", { name: "Архитектура", exact: true })).toBeInViewport();

  const summary = page.getByText("Почему архитектура устроена так", { exact: true });
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Очередь в PostgreSQL", { exact: true })).toBeVisible();

  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  await primary.getByRole("link", { name: "Как это работает" }).click();
  await expect(page.getByRole("heading", { name: "Как работает «Вектор»", level: 1 })).toBeVisible();
});

test("the defense follows the project story, completes a demo and returns to the technical sections", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/about");
  const contents = page.getByRole("navigation", { name: "Разделы страницы" });
  await contents.getByRole("link", { name: "Задача проекта", exact: true }).click();
  await expect(page.locator("#purpose-title")).toBeInViewport();
  await contents.getByRole("link", { name: "Путь школьника", exact: true }).click();
  await expect(page.locator("#user-journey-title")).toBeInViewport();
  await page.getByRole("link", { name: "Посмотреть пример" }).click();
  await expect(page.getByRole("heading", { name: "Демо: выбери профиль ученика" })).toBeVisible();
  await expect(page.locator(".demo-card")).toHaveCount(15);

  await page.reload();
  await expect(page.locator(".demo-card")).toHaveCount(15);
  await page.getByRole("button", { name: /^9–11 классы/ }).click();
  await page.locator(".demo-card").first().click();
  await page.getByRole("button", { name: /Пройти 6 вопросов/ }).click();
  for (let question = 0; question < 6; question += 1) {
    await page.locator(".illustrated-option").first().click({ timeout: 15_000 });
    await page.locator(".demo-quiz-actions").getByRole("button", { name: /Завершить опрос|Далее/ }).click();
  }
  await expect(page.getByRole("heading", { name: "Мой профиль интересов" })).toBeVisible();
  await page.getByRole("button", { name: /Посмотреть профессиональные гипотезы/ }).click();
  await page.getByRole("button", { name: /Изучить профессию/ }).first().click();
  await expect(page.locator(".vector-profession-hero h1")).toBeVisible();

  await page.getByRole("link", { name: "Вернуться к рассказу о проекте" }).click();
  await expect(page).toHaveURL(/\/about#user-journey$/);
  await expect(page.getByRole("heading", { name: "Путь школьника", exact: true })).toBeInViewport();

  for (const id of ["architecture", "recommendations", "data", "safety", "testing", "team"]) {
    await contents.locator(`a[href="#${id}"]`).click();
    await expect(page.locator(`#${id}-title`)).toBeInViewport();
  }
  await page.getByText("Что происходит при недоступности ИИ?", { exact: true }).click();
  await expect(page.getByRole("link", { name: "Режимы рекомендаций" })).toBeVisible();
});
