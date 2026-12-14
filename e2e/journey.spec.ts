import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";

function guardLocal(page: Page) {
  page.on("request", (request) => {
    const hostname = new URL(request.url()).hostname;
    if (hostname !== "127.0.0.1" && hostname !== "localhost") {
      throw new Error(`Blocked a non-local browser request to ${hostname}`);
    }
  });
}

async function answerOwnJourney(page: Page, grade: number) {
  guardLocal(page);
  await page.goto("/");
  const card = grade <= 5 ? /1–5 классы/ : grade <= 8 ? /6–8 классы/ : /9–11 классы/;
  await page.getByRole("button", { name: card }).click();
  await page.locator("#grade").selectOption(String(grade));
  // Тиры SA-01 v1.1: выбор трека появляется с 6 класса (5 класс без профгипотез).
  if (grade > 5) await page.getByRole("button", { name: "Не знаю, с чего начать" }).click();
  await page.getByRole("button", { name: "Продолжить" }).click();
  for (let step = 0; step < 40; step += 1) {
    const panel = page.locator(".diagnostic-panel");
    await expect(panel).toBeVisible();
    const option = panel.locator(".option-list button").first();
    const input = panel.getByLabel("Твой ответ");
    if (await option.count()) await option.click();
    else await input.fill("синтетический ответ стенда");
    const next = panel.getByRole("button", { name: /Перейти к 6 уточнениям|Далее/ });
    await expect(next).toBeEnabled();
    const label = await next.innerText();
    await next.click();
    if (label.includes("уточнениям")) break;
    if (step === 39) throw new Error("Diagnostic did not finish");
  }
  for (let step = 0; step < 6; step += 1) {
    const choice = page.locator(".illustrated-option").first();
    await expect(choice).toBeVisible();
    await choice.click();
    const next = page.locator(".demo-quiz-actions").getByRole("button", { name: /Завершить опрос|Далее/ });
    await expect(next).toBeEnabled();
    await next.click();
  }
}

async function expectResult(page: Page, grade: number) {
  if (grade <= 5) await expect(page.getByRole("heading", { name: "Тебе интересно многое!" })).toBeVisible({ timeout: 90_000 });
  else await expect(page.getByRole("heading", { name: "Мой профиль интересов" })).toBeVisible({ timeout: 90_000 });
}

test("grades 1–5 save a catalog result, reflection and cookie without a second generation", async ({ page }) => {
  let generations = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/recommendations/generate")) generations += 1;
  });
  await answerOwnJourney(page, 5);
  await expectResult(page, 5);
  await expect(page.getByText("Рекомендации собраны по каталогу")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Мои профессиональные гипотезы" })).toHaveCount(0);
  const steps = page.locator(".primary-world-steps");
  await steps.getByRole("button", { name: "Что попробовать" }).click();
  const activity = page.locator(".primary-activity-card").filter({has:page.getByRole("link",{name:/Условия у организатора/})}).first();
  const activityTitle = await activity.getByRole("heading").innerText();
  await activity.getByRole("button",{name:/Добавить в маршрут/}).click();
  await steps.getByRole("button", { name: "Мой маршрут" }).click();
  const saved = page.locator(".primary-route-item").filter({hasText:activityTitle});
  await saved.getByRole("checkbox",{name:"Выполнено"}).click();
  await expect(saved.getByRole("checkbox",{name:"Выполнено"})).toBeChecked();
  const fromServer = async () => {
    const id = await page.evaluate(()=>localStorage.getItem("X-Session-ID"));
    const response = await page.request.get("/api/education-route/unified",{headers:{"X-Session-ID":id??""}});
    if (!response.ok()) return [];
    return (await response.json()).items.filter((item:{title:string;progress:{status:string}})=>item.title===activityTitle)
      .map((item:{progress:{status:string}})=>item.progress.status);
  };
  await expect.poll(fromServer).toEqual(["done"]);
  await page.evaluate(()=>{
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("vector:primary:journey:") || key.startsWith("vector-route-v3-")) localStorage.removeItem(key);
    }
  });
  await page.reload();
  await expectResult(page,2);
  await steps.getByRole("button",{name:"Мой маршрут"}).click();
  await expect(saved.getByRole("checkbox",{name:"Выполнено"})).toBeChecked();
  await steps.getByRole("button", { name: "Дневник открытий" }).click();
  await page.getByRole("button", { name: "Завершить путешествие" }).click();
  await expect(page.getByText("Рефлексия сохранена на сервере.")).toBeVisible();
  const proof = (await page.context().cookies()).filter((cookie) => cookie.name.startsWith("vector_session_proof_"));
  expect(proof.length).toBeGreaterThan(0);
  expect(proof.every((cookie) => cookie.httpOnly && cookie.sameSite === "Strict")).toBe(true);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Моя карта открытий" })).toBeVisible();
  await expect(page.getByText("Рефлексия сохранена на сервере.")).toBeVisible();
  expect(generations).toBe(1);

  const withoutCookie = await page.evaluate(async () => {
    const session = localStorage.getItem("X-Session-ID");
    const response = await fetch("/api/session", {
      headers: session ? { "X-Session-ID": session } : {},
      credentials: "omit",
    });
    return response.status;
  });
  expect(withoutCookie).toBe(403);
  const withCookie = await page.evaluate(async () => {
    const session = localStorage.getItem("X-Session-ID");
    const response = await fetch("/api/session", {
      headers: session ? { "X-Session-ID": session } : {},
      credentials: "include",
    });
    return response.status;
  });
  expect(withCookie).toBe(200);
});

test("grade 5 opens the younger result without profession hypotheses", async ({ page }) => {
  await answerOwnJourney(page, 5);
  await expectResult(page, 5);
  await expect(page.locator(".primary-world")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Мои профессиональные гипотезы" })).toHaveCount(0);
});

test("grades 6–8 recover a 202 result after reload without another generation", async ({ page }) => {
  let generations = 0;
  const jobGate: { release: () => void } = { release() {} };
  const jobHeld = new Promise<void>((resolve) => {
    jobGate.release = resolve;
  });
  let heldJob = false;
  let serverAccepted = false;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/recommendations/generate")) generations += 1;
  });
  await page.route("**/api/recommendations/generate", async (route) => {
    const real = await route.fetch();
    const body = await real.json();
    serverAccepted = true;
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({
        requestId: body.requestId,
        jobStatus: "running",
        status: "in_progress",
        retryAfterMs: 300,
      }),
    });
  });
  await page.route("**/api/recommendations/jobs/**", async (route) => {
    if (!heldJob) {
      heldJob = true;
      await jobHeld;
    }
    await route.continue();
  });
  await answerOwnJourney(page, 6);
  await expect.poll(() => serverAccepted, { timeout: 90_000 }).toBe(true);
  await expect(page.getByRole("progressbar", { name: /Подготовка запроса|Ожидание в очереди|Подбор рекомендаций/ })).toBeVisible();
  await page.reload({ waitUntil: "domcontentloaded" });
  jobGate.release();
  await expectResult(page, 6);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Мой профиль интересов" })).toBeVisible();
  expect(generations).toBe(1);
});

test("grades 9–11 keep an education route and show a 409 conflict", async ({ page }) => {
  let expiredOnce = false;
  await page.route("**/api/recommendations/generate", async (route) => {
    if (!expiredOnce) {
      expiredOnce = true;
      await route.fulfill({
        status: 410,
        contentType: "application/json",
        body: JSON.stringify({ error: "Session expired. Start a new session." }),
      });
      return;
    }
    await route.continue();
  });
  await answerOwnJourney(page, 10);
  await expectResult(page, 10);
  await page.getByRole("button", { name: "Посмотреть профессиональные гипотезы" }).click();
  await page.getByRole("button", { name: "Изучить профессию" }).first().click();
  await page.getByRole("button", { name: "Образовательные программы" }).click();
  await page.getByRole("button", { name: "Мой профессиональный маршрут" }).click();
  await page.getByRole("button", { name: "Открыть этап" }).first().click();
  await page.getByRole("button", { name: "Отметить как пройденный" }).click();
  await expect(page.getByText("1 / 5")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("region", { name: "Единый список сохранённых возможностей" })).toBeVisible();
  await expect(page.getByText("1 / 5")).toBeVisible();

  await page.route("**/api/education-route", async (route) => {
    if (route.request().method() === "PUT") {
      await route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          error: "Version conflict",
          details: {
            route: {
              professionKey: "none",
              completed: [4],
              saved: [],
              version: 3,
              updatedAt: "2026-11-11T12:00:00.000Z",
            },
          },
        }),
      });
      return;
    }
    await route.continue();
  });
  await page.getByRole("button", { name: "Открыть этап" }).nth(1).click();
  await page.getByRole("button", { name: "Отметить как пройденный" }).click();
  await expect(page.getByText("На сервере более новая версия маршрута")).toBeVisible();
  await expect(page.getByRole("button", { name: "Сохранить мою версию" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Оставить серверную версию" })).toBeVisible();
});

test("SA-04 restores choices on another device and delivers a route PDF", async ({ page, browser, baseURL }) => {
  page.setDefaultTimeout(15_000);
  const generationPath = "**/api/recommendations/generate";
  const program = {
    id: "prog_024", title: "Технология машиностроения",
    organization: { name: "УПК-МЦК (Уральский политехнический колледж)", org_type: "колледж" },
  };
  const trial = { id: "trial_024", title: "Конкурс «Юный инженер»" };
  await page.route(generationPath, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    expect(response.status()).toBe(201);
    expect(body.hypotheses.length).toBeGreaterThanOrEqual(2);
    body.hypotheses[0].programs = [program];
    body.hypotheses[1].trials = [trial];
    await route.fulfill({ response, json: body });
  });
  const generated = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/recommendations/generate" && response.request().method() === "POST", { timeout: 90_000 });
  await answerOwnJourney(page, 10);
  const sessionId = (await (await generated).request().allHeaders())["x-session-id"];
  const headers = { "X-Session-ID": sessionId! };
  await expectResult(page, 10);
  await page.getByRole("button", { name: "Посмотреть профессиональные гипотезы" }).click();
  await page.getByRole("button", { name: "Изучить профессию" }).first().click();
  await page.getByRole("button", { name: /Вузы и колледжи/ }).click();
  await page.getByRole("article").filter({ hasText: program.organization.name })
    .getByRole("button", { name: /Программы организации/ }).click();
  await page.getByRole("article").filter({ hasText: program.title })
    .getByRole("button", { name: "Сохранить в план" }).click();
  await page.getByRole("button", { name: "Мой профессиональный маршрут" }).click();
  await page.locator(".vector-alternatives-list button").nth(1).click();
  await page.getByRole("button", { name: /К возможностям/ }).click();
  await page.getByRole("button", { name: /К профессии/ }).click();
  await page.getByRole("button", { name: /Профессиональные пробы/ }).click();
  await page.getByRole("article").filter({ hasText: trial.title }).getByRole("button", { name: /Сохранить в план/ }).click();
  await page.getByRole("button", { name: "Мой профессиональный маршрут" }).evaluate((button) => (button as HTMLButtonElement).click());
  const saved = page.getByRole("region", { name: "Единый список сохранённых возможностей" });
  await expect(saved.getByRole("heading", { name: program.title })).toBeVisible();
  await expect(saved.getByRole("heading", { name: trial.title })).toBeVisible();
  const readSaved = async () => {
    const response = await page.request.get("/api/education-route/unified", { headers });
    return response.ok() ? (await response.json()).items.map((item: {key: string}) => item.key).sort() : [];
  };
  await expect.poll(readSaved).toEqual(["program:prog_024", "trial:trial_024"]);
  await page.unroute(generationPath);
  const regenerated = await page.request.post("/api/recommendations/generate", {
    headers: { ...headers, "Idempotency-Key": randomUUID() }, data: {},
  });
  expect(regenerated.status()).toBe(201);
  expect(await readSaved()).toEqual(["program:prog_024", "trial:trial_024"]);
  await page.goto("/?view=route");
  await expect(saved.getByRole("heading", { name: program.title })).toBeVisible();
  await expect(saved.getByRole("heading", { name: trial.title })).toBeVisible();

  const email = "route-e2e-" + randomUUID() + "@example.test";
  const password = "correct-horse-battery";
  expect((await page.request.post("/api/auth/register", { data: { email, password } })).status()).toBe(202);
  const name = createHash("sha256").update("verify:" + email).digest("hex").slice(0, 16);
  const code = fs.readFileSync("backend/.auth-dev-outbox/verify-" + name + ".txt", "utf8").trim();
  expect((await page.request.post("/api/auth/verify", { data: { email, code } })).ok()).toBe(true);
  expect((await page.request.post("/api/auth/login", { data: { email, password } })).ok()).toBe(true);
  await page.goto("/account");
  await page.getByRole("button", { name: "Привязать сессию", exact: true }).click();
  await expect(page.getByText("Сессия привязана к аккаунту", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Выйти из аккаунта" }).click();
  const otherDevice = await browser.newPage({ baseURL });
  try {
    guardLocal(otherDevice);
    await otherDevice.goto("/account");
    await otherDevice.locator("#account-login-email").fill(email);
    await otherDevice.locator("#account-login-password").fill(password);
    await otherDevice.getByRole("button", { name: "Войти", exact: true }).click();
    await otherDevice.locator(".account-session-main").first().click();
    await otherDevice.getByRole("button", { name: "Открыть маршрут" }).click();
    const restored = otherDevice.getByRole("region", { name: "Единый список сохранённых возможностей" });
    await expect(restored.getByRole("heading", { name: program.title })).toBeVisible();
    await expect(restored.getByRole("heading", { name: trial.title })).toBeVisible();

    const downloadPromise = otherDevice.waitForEvent("download", { timeout: 20_000 });
    await otherDevice.getByRole("button", { name: "Скачать маршрут PDF" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("vector-route.pdf");
    const savedFile = await download.path();
    expect(fs.readFileSync(savedFile).subarray(0, 5).toString()).toBe("%PDF-");

    await otherDevice.getByRole("button", { name: "Отправить PDF на почту" }).click();
    await expect(otherDevice.getByText("PDF отправлен на подтверждённую почту аккаунта.")).toBeVisible();
    const prefix = "report-" + createHash("sha256").update("report:" + email).digest("hex").slice(0, 16) + "-";
    const outbox = "backend/.auth-dev-outbox";
    const files = fs.readdirSync(outbox).filter((file) => file.startsWith(prefix) && file.endsWith(".pdf"));
    expect(files).toHaveLength(1);
    expect(fs.readFileSync(`${outbox}/${files[0]}`).subarray(0, 5).toString()).toBe("%PDF-");
  } finally {
    await otherDevice.close();
  }
});

test("the browser explains 429, 502 and a session that stays expired", async ({ page }) => {
  let mode: "429" | "502" | "410" = "429";
  await page.route("**/api/recommendations/generate", async (route) => {
    const status = mode === "429" ? 429 : mode === "502" ? 502 : 410;
    await route.fulfill({
      status,
      contentType: "application/json",
      headers: status === 429 ? { "Retry-After": "60" } : {},
      body: JSON.stringify({ error: "synthetic", details: { errorCode: "pipeline_failed" } }),
    });
  });
  await answerOwnJourney(page, 6);
  await expect(page.getByText("Сейчас слишком много запросов. Подожди минуту и повтори.")).toBeVisible();
  mode = "502";
  await page.getByRole("button", { name: "Повторить анализ" }).click();
  await expect(page.getByText("Не удалось собрать рекомендации. Попробуй ещё раз.")).toBeVisible();
  mode = "410";
  await page.getByRole("button", { name: "Повторить анализ" }).click();
  await expect(page.getByText("Срок действия сессии истёк. Начни диагностику заново.")).toBeVisible();
});

test("a foreign session is rejected and the stub log has no gateway call", async ({ request }) => {
  const response = await request.post("http://127.0.0.1:3100/api/recommendations/generate", {
    headers: {
      "X-Session-ID": "00000000-0000-4000-8000-000000000099",
      "Idempotency-Key": "00000000-0000-4000-8000-000000000098",
    },
    data: {},
  });
  expect(response.status()).toBe(403);
  const health = await request.get("http://127.0.0.1:3100/api/health");
  expect(health.status()).toBe(200);
  const body = await health.json();
  expect(body.database).toBe("connected");
  expect(body.generationWorker).toBe(false);
  const log = fs.readFileSync("e2e/logs/backend.log", "utf8");
  expect(log).not.toMatch(/chat\/completions|\/embeddings|Bearer /);
  // The missing gateway is now reported by an allowlisted code, not raw error text.
  expect(log).toContain("gateway_config");
  expect(log).not.toContain("Не заданы LLM_BASE_URL");
});


test("opening the plain homepage never automatically resumes a saved result or pending job", async ({ page }) => {
  guardLocal(page);
  await page.addInitScript(() => {
    sessionStorage.setItem("vector-active-context", JSON.stringify({mode:"own",grade:7,studentId:1}));
    localStorage.setItem("X-Session-ID","12345678-1234-4234-8234-123456789012");
    localStorage.setItem("vector-generation-request-own",JSON.stringify({requestId:"12345678-1234-4234-8234-123456789013",state:"open"}));
  });
  let resumes=0;
  await page.route("**/api/recommendations/jobs/**",route=>route.fulfill({status:404,json:{error:"not found"}}));
  await page.route("**/api/session",async route=>{
    resumes++;
    await route.fulfill({status:200,json:{recommendation:{summary:"saved result",hypotheses:[]}}});
  });
  await page.goto("/");
  await expect(page.getByRole("button",{name:"Продолжить диагностику →"})).toBeVisible();
  await expect(page.locator(".hero")).toBeVisible();
  expect(resumes).toBe(0);
  await page.getByRole("button",{name:"Продолжить диагностику →"}).click();
  await expect.poll(()=>resumes).toBe(1);
  await expect(page.getByRole("heading",{name:"Мой профиль интересов"})).toBeVisible();
  await page.getByRole("button",{name:"На главную",exact:false}).first().click();
  await expect(page.locator(".hero")).toBeVisible();
  expect(new URL(page.url()).searchParams.has("resume")).toBe(false);
  await page.reload();
  await expect(page.locator(".hero")).toBeVisible();
  expect(resumes).toBe(1);
});


test("clarifications stay readable and navigation remains reachable at 1366×768", async ({page},testInfo) => {
  guardLocal(page);
  await page.setViewportSize({width:1366,height:768});
  await page.goto("/");
  await page.locator(".age-card").first().scrollIntoViewIfNeeded();
  await page.getByRole("button",{name:/Демо: 15 профилей/}).click();
  await expect(page.getByRole("heading",{name:/выбери профиль ученика/})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBeLessThan(4);
  await page.getByRole("button",{name:/Пройти 6 вопросов/}).click();
  for(let n=0;n<6;n++){
    const heading=page.locator(".demo-quiz-heading h1");
    const options=page.locator(".illustrated-option");
    const next=page.locator(".demo-quiz-actions .primary");
    await expect(options.first()).toBeVisible();
    await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBeLessThan(4);
    await expect(heading).toBeInViewport();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1366);
    const last=await options.last().boundingBox();
    expect(last).not.toBeNull();
    expect(last!.x+last!.width).toBeLessThanOrEqual(1366);
    const caption=options.first().locator("strong");
    expect(await caption.evaluate(element=>parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
    await page.screenshot({path:testInfo.outputPath("question-"+(n+1)+"-1366.png"),fullPage:true});
    await options.first().click();
    await next.scrollIntoViewIfNeeded();
    await expect(next).toBeInViewport();
    await expect(next).toBeEnabled();
    if(n<5)await next.click();
  }
});


test("keyboard skip link and selected states are exposed without a mouse", async ({page}) => {
  guardLocal(page);
  await page.goto("/");
  await page.keyboard.press("Tab");
  const skip=page.getByRole("link",{name:"К основному содержанию"});
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main-content")).toBeFocused();
  await page.getByRole("button",{name:/Демо: 15 профилей/}).click();
  const cards=page.locator(".demo-card");
  await expect(cards.first()).toBeVisible();
  await cards.nth(1).focus();
  await page.keyboard.press("Space");
  await expect(cards.nth(1)).toHaveAttribute("aria-pressed","true");
  await expect(cards.first()).toHaveAttribute("aria-pressed","false");
  await page.getByRole("button",{name:/Пройти 6 вопросов/}).click();
  const option=page.locator(".illustrated-option").first();
  await option.focus();
  await page.keyboard.press("Space");
  await expect(option).toHaveAttribute("aria-pressed","true");
});

test("an unfinished questionnaire returns to the saved question and answers after reload", async ({ page }) => {
  guardLocal(page);
  await page.goto("/");
  await page.getByRole("button", { name: /1–5 классы/ }).click();
  await page.locator("#grade").selectOption("3");
  await page.getByRole("button", { name: "Продолжить" }).click();
  const panel = page.locator(".diagnostic-panel");
  const answer = panel.locator(".option-list button").first();
  await answer.click();
  await expect(answer).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await page.getByRole("button", { name: /Продолжить анкету/ }).click();
  await expect(page.locator("#grade")).toHaveCount(0);
  await expect(panel).toBeVisible();
  await expect(answer).toHaveAttribute("aria-pressed", "true");
  await expect(panel.getByRole("button", { name: /Далее/ })).toBeEnabled();
});

test("route feedback uses radio scales and restores a saved submission after reload", async ({ page }) => {
  await answerOwnJourney(page, 10);
  await expectResult(page, 10);
  async function openRoute() {
    await page.getByRole("button", { name: "Посмотреть профессиональные гипотезы" }).click();
    await page.getByRole("button", { name: "Изучить профессию" }).first().click();
    await page.getByRole("button", { name: "Образовательные программы" }).click();
    await page.getByRole("button", { name: "Мой профессиональный маршрут" }).click();
  }
  await openRoute();
  await expect(page.getByRole("heading", { name: "Сохрани свой маршрут" })).toBeVisible();
  const feedback = page.getByRole("region", { name: "Как тебе Вектор?" });
  for (const [question, low, high] of [
    ["Насколько понятна диагностика?", "Совсем непонятна", "Очень понятна"],
    ["Насколько подходят рекомендации?", "Совсем не подходят", "Полностью подходят"],
    ["Насколько удобно пользоваться сайтом?", "Очень неудобно", "Очень удобно"],
    ["Насколько полезен маршрут?", "Совсем не полезен", "Очень полезен"],
  ]) {
    const group = feedback.getByRole("group", { name: question, exact: true });
    await expect(group.getByText("1 — " + low, { exact: true })).toBeVisible();
    await expect(group.getByText("5 — " + high, { exact: true })).toBeVisible();
    await expect(group.getByRole("radio")).toHaveCount(5);
  }
  const ratings = feedback.getByRole("radio", { name: "4", exact: true });
  await expect(ratings).toHaveCount(4);
  for (const rating of await ratings.all()) {
    await rating.focus();
    await page.keyboard.press("Space");
    await expect(rating).toBeChecked();
  }
  const submit = page.waitForResponse(response => response.url().endsWith("/api/feedback") && response.request().method() === "POST");
  await feedback.getByRole("button", { name: "Отправить отзыв" }).click();
  const response = await submit;
  expect(response.status()).toBe(201);
  const original = response.request();
  const headers = await original.allHeaders();
  const repeat = await page.request.post("/api/feedback", { data: original.postDataJSON(),
    headers: { "X-Session-ID": headers["x-session-id"] } });
  expect(repeat.status()).toBe(200);
  expect(await repeat.json()).toMatchObject({ status: "saved", replayed: true });
  await expect(feedback.getByText("Спасибо! Твой отзыв сохранён.")).toBeVisible();
  await page.reload();
  await openRoute();
  await expect(feedback.getByText("Спасибо! Твой отзыв сохранён.")).toBeVisible();
});
