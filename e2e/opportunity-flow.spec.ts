import { expect, test } from "@playwright/test";
import { categories, first, second, fixture, goCategory } from "./navigation-fixture";

test("organization links filter associated programs and preserve filters on return", async ({ page, baseURL }) => {
  const extra = Array.from({ length: 10 }, (_, index) => ({
    id: `test-program-${index}`, title: `Синтетическая программа ${index}`, organization: "Учебный вуз", org_type: "вуз",
  }));
  await fixture(page, baseURL!, 10, extra);
  await goCategory(page, categories[2]);
  await page.getByRole("button", { name: /Программы организации/ }).click();
  await expect(page.getByRole("heading", { name: categories[3], exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Сбросить фильтр «Учебный вуз»/ })).toBeVisible();
  await expect(page.getByText("Страница 1 из 2")).toBeVisible();
  await page.getByRole("button", { name: /Следующая/ }).click();
  await expect(page.getByText("Страница 2 из 2")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Синтетическая программа 9" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Учебная программа", exact: true })).toHaveCount(0);

  await page.getByRole("searchbox", { name: "Поиск в разделе" }).fill("программа 9");
  await expect(page.getByText("Найдено 1", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "← К профессии", exact: true }).click();
  await goCategory(page, categories[3]);
  await expect(page.getByRole("searchbox")).toHaveValue("программа 9");
  await page.getByRole("button", { name: "Сохранить в план", exact: true }).click();
  await page.getByRole("button", { name: /Мой профессиональный маршрут/ }).click();
  await expect(page.locator(".vector-journey-saved-programs")).toContainText("Синтетическая программа 9");
  await page.getByRole("button", { name: /К возможностям/ }).click();
  await expect(page.getByRole("searchbox")).toHaveValue("программа 9");
  await page.getByRole("searchbox").fill("нет такого названия");
  await expect(page.getByRole("heading", { name: "По запросу ничего не нашлось" })).toBeVisible();
  await page.getByRole("button", { name: "Сбросить поиск" }).click();
  await expect(page.getByText("Страница 1 из 2")).toBeVisible();
});

test("a saved hypothesis returns after reload and can be found by the saved filter", async ({ page, baseURL }) => {
  await fixture(page, baseURL!, 10);
  await page.getByRole("button", { name: "← Все гипотезы", exact: true }).click();
  const firstItem = page.locator(".vector-direction").filter({ hasText: first.title });
  await firstItem.getByRole("button", { name: "Добавить в избранное" }).click();
  await expect(firstItem.getByRole("button", { name: "Убрать из избранного" })).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await page.getByRole("button", { name: "Посмотреть профессиональные гипотезы" }).click();
  await page.getByRole("button", { name: "Сохранённые гипотезы (1)" }).click();
  await expect(firstItem.getByRole("heading", { name: first.title })).toBeVisible();
  await expect(page.locator(".vector-direction").filter({ hasText: second.title })).toHaveCount(0);
});

test("a trial opens the profession workshop with a question and the route practice step", async ({ page, baseURL }) => {
  await fixture(page, baseURL!, 7);
  await goCategory(page, categories[0]);
  await page.getByRole("button", { name: /Подробнее о пробе/ }).click();
  await page.getByRole("button", { name: "Обсудить пробу в примерочной" }).click();
  const workshop = page.locator(".workshop");
  await expect(workshop.getByRole("heading", { level: 2 })).toBeFocused();
  await expect(workshop.getByRole("button", { name: /Что стоит обсудить после пробы «Учебная профпроба»/ })).toBeVisible();
  await goCategory(page, categories[0]);
  await page.getByRole("button", { name: /Подробнее о пробе/ }).click();
  await page.getByRole("button", { name: "Отметить практику в маршруте" }).click();
  await expect(page.locator(".vector-journey-stage-detail")).toContainText("Попробуй на практике");
  await expect(page.getByRole("button", { name: "Отметить как пройденный" })).toBeVisible();
});

test("a closed workshop offers a return to the profession's opportunities without a question form", async ({ page, baseURL }) => {
  await page.route("**/api/profession-assistant/conversations?profession_id=*", route =>
    route.fulfill({ status: 503, json: { error: "assistant_policy_not_configured" } }),
  );
  await fixture(page, baseURL!, 10);
  const workshop = page.locator(".workshop");
  await expect(workshop.getByRole("status")).toContainText("Мастерская профессий пока недоступна");
  await expect(workshop.getByRole("textbox")).toHaveCount(0);
  await expect(workshop.getByRole("button", { name: "Повторить" })).toHaveCount(0);
  await goCategory(page, categories[0]);
});
