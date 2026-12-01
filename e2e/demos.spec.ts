import { expect, test } from "@playwright/test";

import mockStudents from "../backend/data/mock_students_data.json";

for (const [index, student] of mockStudents.entries()) {
  test(`demo profile ${student.student_id} · grade ${student.grade}`, async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: /Демо-версия/ }).click();
    const cards = page.locator(".demo-card");
    await expect(cards).toHaveCount(15);
    if (index === 0) {
      await page.getByRole("button", { name: "9–11 классы (7)" }).click();
      await expect(cards).toHaveCount(7);
      await page.getByRole("button", { name: "Все 15" }).click();
    }
    await cards.nth(index).click();
    await page.getByRole("button", { name: /Пройти 6 вопросов/ }).click();
    for (let step = 0; step < 6; step += 1) {
      await page.locator(".illustrated-option").first().click();
      await page.locator(".demo-quiz-actions").getByRole("button", { name: /Завершить опрос|Далее/ }).click();
    }

    if (student.grade <= 5) {
      await expect(page.getByRole("heading", { name: "Тебе интересно многое!" })).toBeVisible();
      await page.locator(".primary-world-steps").getByRole("button", { name: "Мой маршрут" }).click();
      await expect(page.getByRole("heading", { name: "Мой маршрут" })).toBeVisible();
      return;
    }

    await expect(page.getByRole("heading", { name: "Мой профиль интересов" })).toBeVisible();
    await page.getByRole("button", { name: /Посмотреть профессиональные гипотезы/ }).click();
    await page.getByRole("button", { name: /Изучить профессию/ }).first().click();
    await expect(page.locator(".vector-profession-hero h1")).toBeVisible();
    await page.getByRole("button", { name: /Профессиональные пробы/ }).first().click();
    await page.getByRole("button", { name: /Мой профессиональный маршрут/ }).click();
    await expect(page.getByText(/Этап 5 из 5 · Мой профессиональный маршрут/)).toBeVisible();
  });
}
