import path from "node:path";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

const fixtures = process.env.BVB_FIXTURES_DIR ?? path.join("public", "assets", "pdf_bvb");

async function upload(page: Page, grade: number) {
  await page.goto("/");
  await page.locator("main > .hero").getByRole("button", { name: "Начать исследование →" }).click();
  await page.getByRole("button", { name: /Загрузить PDF/ }).click();
  await page.locator("#import-grade").selectOption(String(grade));
  await page.locator("#import-file").setInputFiles(path.join(fixtures, `BVB_grade_${grade}_sample_redacted.pdf`));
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
  const draftSession = await page.evaluate(() => localStorage.getItem("X-Session-ID"));
  const draftHeaders = { "X-Session-ID": draftSession! };
  const questions = (await (await page.request.get("/api/clarification/questions?grade=8")).json()).data;
  const draft = await page.request.post(`/api/diagnostics/import/${result.importId}/clarifications`, {
    headers: draftHeaders,
    data: { answers: questions.slice(0, 5).map((question: { question_id: string; options: { value: string }[] }) => ({
      questionId: question.question_id, answer: [question.options[0].value],
    })) },
  });
  expect(draft.ok()).toBe(true);
  expect((await draft.json()).clarificationStatus).toBe("pending");
  const early = await page.request.post("/api/recommendations/generate", { headers: draftHeaders, data: {} });
  expect(early.status()).toBe(409);
  expect((await early.json()).details.missingQuestionIds).toEqual(["agent_q6_constraints"]);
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

test("V3.1 gives a result for a PDF with one unreadable learning-profile score", async ({ page }) => {
  const result = await upload(page, 10);
  expect(result.extractionStatus).toBe("partial");
  expect(result.profileReadiness).toBe("needs_clarification");
  expect(result.profile.schema_version).toBe("0.3.1");
  expect(result.profile.learning_profiles.humanities).toBeNull();
  await expect(page.getByText(/Не удалось прочитать один балл.*Гуманитарный профиль.*Остальные результаты сохранены/)).toBeVisible();
  await page.getByRole("button", { name: /Продолжить к уточняющим вопросам/ }).click();
  for (let index = 0; index < 6; index++) {
    await page.locator(".illustrated-option").first().click();
    if (index < 5) await page.getByRole("button", { name: /Далее/ }).click();
  }
  const submitted = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith("/import/" + result.importId + "/clarifications") && response.request().method() === "POST");
  await page.route("**/api/recommendations/generate", (route) => route.fulfill({
    status: 502, json: { error: "Synthetic gateway failure" },
  }));
  await page.getByRole("button", { name: /Завершить опрос/ }).click();
  const response = await submitted;
  expect(response.status()).toBe(200);
  const completed = await response.json();
  expect(completed.profileReadiness).toBe("ready");
  expect(completed.preliminaryResult.unreadLearningProfile).toBe("Гуманитарный профиль");
  await expect(page.getByRole("heading", { name: "Твой предварительный профиль интересов" })).toBeVisible();
  await expect(page.getByText(completed.preliminaryResult.nextStep)).toBeVisible();
  await expect(page.getByRole("button", { name: "Получить рекомендации ещё раз" })).toBeEnabled();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Твой предварительный профиль интересов" })).toBeVisible();
  const sessionId = (await response.request().allHeaders())["x-session-id"];
  const stored = await page.request.get("/api/diagnostics/import/" + result.importId, { headers: { "X-Session-ID": sessionId! } });
  const body = await stored.json();
  expect(body.profile.profile_readiness).toBe("ready");
  expect(body.profile.clarification_answers).toHaveLength(6);
  expect(body.profile.learning_profiles.humanities).toBeNull();
  expect(body.preliminaryResult).toEqual(completed.preliminaryResult);

  const require = createRequire(path.resolve("backend/package.json"));
  const { Client } = require("pg");
  const database = new Client({ connectionString: "postgresql://generation_stand:generation_stand_local_only@127.0.0.1:55432/vector_prof_clean_20261125" });
  await database.connect();
  try {
    await database.query("UPDATE bvb_import_sources SET uploaded_at = clock_timestamp() - interval '61 minutes' WHERE import_id = $1", [result.importId]);
    const expired = await page.request.post(`/api/diagnostics/import/${result.importId}/retry-extraction`, { headers: { "X-Session-ID": sessionId! } });
    expect(expired.status()).toBe(409);
    expect((await expired.json()).code).toBe("source_file_expired");
    await database.query("DELETE FROM bvb_import_sources WHERE import_id = $1", [result.importId]);
  } finally {
    await database.end();
  }
  await page.unroute("**/api/recommendations/generate");
  await page.reload();
  const retryResponse = page.waitForResponse((response) => response.url().endsWith(`/import/${result.importId}/retry-analysis`));
  await page.getByRole("button", { name: "Получить рекомендации ещё раз" }).click();
  const retried = await retryResponse;
  expect(retried.status()).toBe(201);
  const { requestId } = await retried.json();
  await expect(page.getByRole("heading", { name: "Мой профиль интересов" })).toBeVisible();
  const replay = await page.request.post(`/api/diagnostics/import/${result.importId}/retry-analysis`, {
    headers: { "X-Session-ID": sessionId!, "Idempotency-Key": randomUUID() },
  });
  expect(replay.status()).toBe(201);
  expect((await replay.json()).requestId).toBe(requestId);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Мой профиль интересов" })).toBeVisible();
});

test("BvB retries interrupted PDF reading without uploading the file again", async ({ page }) => {
  const { readFile } = await import("node:fs/promises");
  const pdf = await readFile(path.join(fixtures, "BVB_grade_8_sample_redacted.pdf"));
  const { Client } = createRequire(path.resolve("backend/package.json"))("pg");
  const database = new Client({ connectionString: "postgresql://generation_stand:generation_stand_local_only@127.0.0.1:55432/vector_prof_clean_20261125" });
  await database.connect();
  let originalUploads = 0;
  await page.route("**/api/diagnostics/import", async (route) => {
    originalUploads++;
    const headers = await route.request().allHeaders();
    const importId = headers["idempotency-key"];
    const sessionId = headers["x-session-id"];
    // Persist the state left by an interrupted reader after the original upload was committed.
    await database.query(`INSERT INTO bvb_imports (id, session_id, confirmed_grade, grade_provenance, extraction_status, profile, extraction_error)
      VALUES ($1, $2, 8, 'confirmed_by_user', 'failed', '{}', 'extraction_failed')`, [importId, sessionId]);
    await database.query("INSERT INTO bvb_import_sources (import_id,pdf) VALUES ($1,$2)", [importId, pdf]);
    const saved = await page.request.get(`/api/diagnostics/import/${importId}`, { headers: { "X-Session-ID": sessionId! } });
    await route.fulfill({ status: 201, json: await saved.json() });
  });
  try {
    const failed = await upload(page, 8);
    expect(failed.status).toBe("failed");
    const retry = page.waitForResponse((response) => response.url().endsWith(`/import/${failed.importId}/retry-extraction`));
    await page.getByRole("button", { name: "Повторить чтение файла" }).click();
    expect(await (await retry).json()).toEqual({ importId: failed.importId, status: "queued" });
    await expect(page.getByRole("button", { name: /Продолжить к уточняющим вопросам/ })).toBeVisible();
    expect(originalUploads).toBe(1);
  } finally {
    await database.end();
  }
});
