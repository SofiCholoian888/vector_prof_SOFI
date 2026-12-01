import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const fixtures = process.env.BVB_FIXTURES_DIR;
test.skip(!fixtures, "Set BVB_FIXTURES_DIR to the redacted team fixtures");

async function upload(page: Page, grade: number) {
  await page.goto("/");
  await page.getByRole("button", { name: /Начать маршрут/ }).click();
  await page.getByRole("button", { name: /Загрузить PDF/ }).click();
  await page.getByLabel("В каком ты классе?").selectOption(String(grade));
  await page.locator("#import-file").setInputFiles(path.join(fixtures!, `BVB_grade_${grade}_sample_redacted.pdf`));
  const pending = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/diagnostics/import" && response.request().method() === "POST");
  await page.getByRole("button", { name: /Прочитать документ/ }).click();
  const response = await pending;
  expect(response.status()).toBe(201);
  return response.json();
}

test("BvB PDF continues through six answers to saved recommendations", async ({ page }) => {
  const ordinaryPosts: string[] = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (request.method() === "POST" && ["/api/diagnostic/submit", "/api/clarification/submit"].includes(pathname)) ordinaryPosts.push(pathname);
  });
  const result = await upload(page, 8);
  expect(result.profileReadiness).toBe("needs_clarification");
  expect(result.profile.riasec).toBeNull();
  await page.getByRole("button", { name: /Продолжить к уточняющим вопросам/ }).click();
  for (let index = 0; index < 6; index++) {
    await page.locator(".illustrated-option").first().click();
    if (index < 5) await page.getByRole("button", { name: /Далее/ }).click();
  }
  const submitted = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith(`/import/${result.importId}/clarifications`) && response.request().method() === "POST");
  const generation = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/recommendations/generate" && response.request().method() === "POST");
  await page.getByRole("button", { name: /Завершить опрос/ }).click();
  const savedClarifications = await submitted;
  expect(savedClarifications.status()).toBe(200);
  expect((await savedClarifications.json()).profileReadiness).toBe("ready");
  const generated = await generation;
  expect(generated.status()).toBe(201);
  const body = await generated.json();
  expect(body.hypotheses.length).toBeGreaterThan(0);
  expect(ordinaryPosts).toEqual([]);
  await expect(page.getByRole("heading", { name: "Мой профиль интересов" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: /Твои профессиональные гипотезы|Мой профиль интересов/ }).first()).toBeVisible();
});

test("BvB PDF with one unreadable score saves six answers and waits for review", async ({ page }) => {
  const generated: string[] = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (request.method() === "POST" && pathname === "/api/recommendations/generate") generated.push(pathname);
  });
  const result = await upload(page, 10);
  expect(result.extractionStatus).toBe("partial");
  expect(result.profileReadiness).toBe("needs_clarification");
  expect(result.profile.learning_profiles.humanities).toBeNull();
  await expect(page.getByText(/Не удалось прочитать один балл.*Гуманитарный профиль.*Остальные результаты сохранены/)).toBeVisible();
  await page.getByRole("button", { name: /Продолжить к уточняющим вопросам/ }).click();
  for (let index = 0; index < 6; index++) {
    await page.locator(".illustrated-option").first().click();
    if (index < 5) await page.getByRole("button", { name: /Далее/ }).click();
  }
  const submitted = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith(`/import/${result.importId}/clarifications`) && response.request().method() === "POST");
  await page.getByRole("button", { name: /Завершить опрос/ }).click();
  const response = await submitted;
  expect(response.status()).toBe(200);
  expect((await response.json()).profileReadiness).toBe("ready_limited");
  await expect(page.getByRole("heading", { name: "Результаты и уточнения сохранены" })).toBeVisible();
  expect(generated).toEqual([]);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Результаты и уточнения сохранены" })).toBeVisible();
  const sessionId = (await response.request().allHeaders())["x-session-id"];
  const stored = await page.request.get(`/api/diagnostics/import/${result.importId}`, { headers: { "X-Session-ID": sessionId! } });
  const profile = (await stored.json()).profile;
  expect(profile.clarification_answers).toHaveLength(6);
  expect(profile.learning_profiles.humanities).toBeNull();
  const direct = await page.request.post("/api/recommendations/generate", { headers: { "X-Session-ID": sessionId! }, data: {} });
  expect(direct.status()).toBe(409);
  expect((await direct.json()).details.profileReadiness).toBe("ready_limited");
});
