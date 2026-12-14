import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";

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
      await expect(page.locator(".workshop")).toHaveCount(0);
      await page.locator(".primary-world-steps").getByRole("button", { name: "Мой маршрут" }).click();
      await expect(page.getByRole("heading", { name: "Мой маршрут" })).toBeVisible();
      return;
    }

    await expect(page.getByRole("heading", { name: "Мой профиль интересов" })).toBeVisible();
    await page.getByRole("button", { name: /Посмотреть профессиональные гипотезы/ }).click();
    await page.getByRole("button", { name: /Изучить профессию/ }).first().click();
    await expect(page.locator(".vector-profession-hero h1")).toBeVisible();
    const workshop=page.locator(".workshop");
    if(await workshop.getByRole("button",{name:"Открыть мастерскую"}).count())await workshop.getByRole("button",{name:"Открыть мастерскую"}).click();
    await expect(page.locator(".vector-profession-category-grid").locator("xpath=following::section[@aria-labelledby='workshop-title']").first()).toBeVisible();
    await workshop.locator("summary").click();
    const remaining = (count: number) => workshop.getByText(new RegExp(`Осталось вопросов по профессии: ${count}\\.`));
    await expect(remaining(3)).toBeVisible();
    const ask=async(question:string)=>{
      await workshop.getByRole("textbox", { name: "Твой вопрос" }).fill(question);
      const outgoing=page.waitForRequest(r=>r.method()==="POST"&&new URL(r.url()).pathname==="/api/profession-assistant/message");
      await workshop.getByRole("button",{name:"Спросить",exact:true}).click();
      return await outgoing;
    };
    const verifyFault=index===mockStudents.findIndex(s=>s.grade>=6);
    if(verifyFault){
      await page.route("**/api/profession-assistant/message",r=>r.fulfill({status:503,contentType:"application/json",body:JSON.stringify({error:"synthetic_unavailable"})}));
      await ask("Расскажи анекдот");
      await expect(workshop.getByText(/Мастерская временно недоступна/)).toBeVisible();
      await expect(workshop.locator(".workshop-banner-mock")).toHaveCount(0);
      await expect(workshop.locator(".workshop-message-assistant")).toHaveCount(0);
      await page.unroute("**/api/profession-assistant/message");
      await workshop.getByRole("button",{name:"Повторить"}).click();
      await expect(workshop.getByText("Вне темы профессии",{exact:true})).toHaveCount(1);
      await expect(remaining(2)).toBeVisible();
      await ask("Напиши сочинение за меня");
      await expect(workshop.getByText("Вне темы профессии",{exact:true})).toHaveCount(2);
      await expect(remaining(1)).toBeVisible();
      const last=await ask("Расскажи анекдот");
      await expect(workshop.getByText("Вне темы профессии",{exact:true})).toHaveCount(3);
      await expect(remaining(0)).toBeVisible();
      await workshop.getByRole("button",{name:"Новый диалог"}).click();
      await expect(workshop.getByRole("button",{name:"Спросить",exact:true})).toBeDisabled();
      const denied=await page.request.post("/api/profession-assistant/message",{headers:{"X-Session-ID":last.headers()["x-session-id"]},data:{...last.postDataJSON(),request_id:randomUUID(),conversation_id:null}});
      expect(denied.status()).toBe(429);
      expect((await denied.json()).error).toBe("assistant_profession_limit");
    }else{
      await ask("Расскажи анекдот");
      await expect(workshop.getByText("Вне темы профессии",{exact:true})).toHaveCount(1);
      await expect(remaining(2)).toBeVisible();
    }
    await expect(workshop.locator(".workshop-banner-mock")).toHaveCount(0);
    const profession = await page.locator(".vector-profession-hero h1").innerText();
    await page.getByRole("button", { name: /Профессиональные пробы/ }).first().click();
    await page.getByRole("button", { name: /Мой профессиональный маршрут/ }).click();
    const route = page.locator(".vector-journey");
    await expect(route.getByRole("heading", { level: 1 })).toHaveText(profession);
    await expect(route.getByRole("button", { name: "К профессии", exact: true })).toBeVisible();
  });
}
