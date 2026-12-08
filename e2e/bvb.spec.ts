import { expect, test } from "@playwright/test";
import path from "node:path";

// All requests are against the isolated Playwright backend and synthetic test database.
// The real anonymized PDFs are checked into the repository; no external AI or email.
for (const grade of [6,7,8,9,10,11]) {
  test("BvB PDF "+grade+": real upload, return, six clarifications and saved result",async({page})=>{
    let uploads=0;
    page.on("request",r=>{
      const u=new URL(r.url());
      if(!["localhost","127.0.0.1"].includes(u.hostname)) throw new Error("Non-local request");
      if(r.method()==="POST"&&u.pathname==="/api/diagnostics/import")uploads++;
    });
    await page.goto("/");
    await page.locator("main > .hero").getByRole("button",{name:"Начать исследование →"}).click();
    await page.getByRole("button",{name:/Загрузить PDF/}).click();
    await page.locator("#import-grade").selectOption(String(grade));
    await page.locator("#import-file").setInputFiles(path.join("public","assets","pdf_bvb","BVB_grade_"+grade+"_sample_redacted.pdf"));
    const imported=page.waitForResponse(r=>r.request().method()==="POST"&&new URL(r.url()).pathname==="/api/diagnostics/import");
    await page.getByRole("button",{name:/Прочитать документ/}).click();
    const response=await imported;expect(response.status()).toBe(201);
    const payload=await response.json();
    expect(payload.profile.student_context.grade).toBe(grade);
    expect(payload.profileReadiness).toBe("needs_clarification");
    expect(payload.extractionStatus).toBe(grade===10?"partial":"parsed");
    const id=String(payload.importId);
    await page.getByRole("button",{name:/Продолжить к уточняющим вопросам/}).click();
    await expect(page.locator(".illustrated-option").first()).toBeVisible();
    const restored=page.waitForResponse(r=>r.request().method()==="GET"&&new URL(r.url()).pathname==="/api/diagnostics/import/"+id);
    await page.getByRole("button",{name:/К импортированному PDF/}).click();
    const read=await restored;expect(read.status()).toBe(200);expect((await read.json()).importId).toBe(id);
    await expect(page.getByRole("button",{name:/Продолжить к уточняющим вопросам/})).toBeVisible();
    await page.getByRole("button",{name:/Продолжить к уточняющим вопросам/}).click();
    for(let n=0;n<6;n++){
      const option=page.locator(".illustrated-option").first();
      await expect(option).toBeVisible();await option.click();
      await page.locator(".demo-quiz-actions").getByRole("button",{name:/Завершить опрос|Далее/}).click();
    }
    await expect(page.getByRole("heading",{name:"Мой профиль интересов"})).toBeVisible({timeout:90000});
    expect(uploads).toBe(1);
    await page.reload();
    await expect(page.getByRole("heading",{name:"Мой профиль интересов"})).toBeVisible({timeout:90000});
    console.log("BVB_BROWSER_ACCEPTANCE",JSON.stringify({grade,extraction:payload.extractionStatus,uploads,restored:true,clarifications:6,savedResult:true,ai:"isolated-no-gateway"}));
  });
}
