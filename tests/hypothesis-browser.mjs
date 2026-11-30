// Run against a local frontend started with npm run start.
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";

const reason = "Если тебе интересно разбирать механизмы, попробуй разобраться, как движение передаётся между деталями машины.";
const titles = ["Инженер-механик", "Инженер-электроник", "Инженер-робототехник", "Инженер по автоматизации", "Инженер-технолог машиностроения"];
const summary = "Тебе интересно разбираться в устройстве машин и проверять свои идеи на практике.";
const sessionId = "11111111-1111-4111-8111-111111111111";
const requestId = "55555555-5555-4555-8555-555555555555";
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? "/usr/bin/chromium",
});
try {
  for (const [grade, mode] of [[8, "llm"], [8, "retrieval_only"], [5, "llm"]]) {
    const page = await browser.newPage();
    await page.addInitScript(({ sessionId, requestId, grade }) => {
      sessionStorage.setItem("vector-active-context", JSON.stringify({ mode:"own", grade, studentId:4 }));
      localStorage.setItem("X-Session-ID", sessionId);
      localStorage.setItem("vector-generation-request-own", JSON.stringify({ requestId, state:"open" }));
    }, { sessionId, requestId, grade });
    await page.route("**/api/**", (route) => {
      const url = new URL(route.request().url());
      const json = url.pathname === "/api/session"
        ? { recommendation:null, activeJob:{ requestId, jobStatus:"running", retryAfterMs:1 } }
        : url.pathname.endsWith(requestId)
          ? { status:"generated", summary, recommendationId:requestId, generation:{ mode },
              interestTags: grade === 5 ? [{ tag: "Техника", why: "Тебе нравится собирать модели машин." }] : [],
              hypotheses: grade === 5 ? [] : titles.slice(0, mode === "llm" ? 5 : 1).map((title, index) => ({
                professionId: `prof_${index + 1}`, title, reason: index === 0 ? reason : "Описание для проверки отображения.",
              })) }
          : {};
      return route.fulfill({ json });
    });
    await page.goto(process.env.TEST_BASE_URL ?? "http://127.0.0.1:3001");
    await page.getByText(summary, { exact:true }).waitFor();
    const notice = page.getByText(/ответ модели сейчас не использован/i);
    assert.equal(await notice.count(), mode === "llm" ? 0 : 1);
    if (grade === 5) {
      await page.getByText("Тебе нравится собирать модели машин.", { exact: true }).waitFor();
      assert.equal(await page.getByText("Основная гипотеза", { exact: true }).count(), 0);
      await page.close();
      continue;
    }
    await page.getByRole("button", { name:/Посмотреть профессиональные гипотезы/ }).click();
    await page.getByText(reason, { exact:true }).waitFor();
    assert.equal(await page.getByText(reason, { exact:true }).count(), 1);
    assert.equal(await page.getByText("Основная гипотеза", { exact: true }).count(), mode === "llm" ? 3 : 1);
    assert.equal(await page.getByText("Альтернативная гипотеза", { exact: true }).count(), mode === "llm" ? 2 : 0);
    await page.close();
  }
  console.log("PASS: stored summary and exact reason render on fresh pages in llm and retrieval_only modes");
} finally {
  await browser.close();
}
