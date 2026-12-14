import { expect, test } from "@playwright/test";
import { categories, first, second, fixture, goCategory } from "./navigation-fixture";

test("NAV-01: every category is reversible and every available category can reach the others",async({page,baseURL})=>{
  await fixture(page,baseURL!,10);
  for(const name of categories){
    await goCategory(page,name);
    const nav=page.getByRole("navigation",{name:"Категории возможностей"});
    for(const target of categories.filter(x=>x!==name)){
      await nav.getByRole("button",{name:target,exact:true}).click();
      await expect(page.locator(".vector-opportunities h1")).toHaveText(target);
      await expect(page.locator(".vector-opportunities-hero")).toContainText(first.title);
      await nav.getByRole("button",{name:name,exact:true}).click();
      await expect(page.locator(".vector-opportunities h1")).toHaveText(name);
    }
    await page.getByRole("button",{name:"← К профессии",exact:true}).click();
    await expect(page.getByRole("heading",{name:first.title,exact:true})).toBeVisible();
  }
  await page.getByRole("button",{name:"← Все гипотезы",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Мои профессиональные гипотезы"})).toBeVisible();
  await page.locator(".vector-direction").filter({hasText:second.title}).getByRole("button",{name:"Изучить профессию"}).click();
  await expect(page.getByRole("heading",{name:second.title,exact:true})).toBeVisible();
});

test("NAV-02: trial origin, self-guided link, workshop and route navigation preserve the profession",async({page,baseURL})=>{
  await fixture(page,baseURL!,10);
  await goCategory(page,categories[0]);
  await page.getByRole("button",{name:"Подробнее о пробе"}).click();
  await expect(page.getByRole("heading",{name:"Учебная профпроба",exact:true})).toBeVisible();
  await page.getByRole("button",{name:"← К профессиональным пробам",exact:true}).click();
  await expect(page.locator(".vector-opportunities h1")).toHaveText(categories[0]);
  await page.getByRole("button",{name:"← К профессии",exact:true}).click();
  await page.getByRole("button",{name:"Похожая проба с организатором"}).click();
  await expect(page.getByRole("heading",{name:"Учебная профпроба",exact:true})).toBeVisible();
  await page.getByRole("button",{name:"← К профессии",exact:true}).click();
  await expect(page.getByRole("heading",{name:first.title,exact:true})).toBeVisible();
  const workshop=page.locator(".workshop");
  await expect(workshop).toBeVisible();
  const toggle=workshop.getByRole("button",{name:"Свернуть",exact:true});
  await toggle.click();
  await workshop.getByRole("button",{name:"Открыть мастерскую"}).click();
  await expect(workshop.getByRole("button",{name:"Свернуть",exact:true})).toBeVisible();
  await page.locator(".vector-profession-route-action").getByRole("button",{name:"Мой профессиональный маршрут"}).click();
  await expect(page.locator(".vector-journey")).toBeVisible();
  await page.getByRole("button",{name:"Все возможности",exact:false}).first().click();
  await expect(page.getByRole("heading",{name:first.title,exact:true})).toBeVisible();
  await page.locator(".vector-profession-route-action").getByRole("button",{name:"Мой профессиональный маршрут"}).click();
  await page.locator(".vector-journey-nav-actions").getByRole("button",{name:"Все гипотезы",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Мои профессиональные гипотезы"})).toBeVisible();
});

test("NAV-03: saved trial and route progress stay isolated when switching hypotheses",async({page,baseURL})=>{
  const {routes}=await fixture(page,baseURL!,10);
  await goCategory(page,categories[0]);
  await page.getByRole("button",{name:"Сохранить в план"}).click();
  await expect.poll(()=>routes.get("prof_001")?.saved).toEqual(["trial_001"]);
  await page.getByRole("button",{name:"Мой профессиональный маршрут"}).click();
  await page.getByRole("button",{name:"Открыть этап"}).first().click();
  await expect(page.locator("#route-stage-0").getByRole("button",{name:first.title,exact:true})).toBeVisible();
  await expect(page.locator("#route-stage-0").getByRole("button",{name:second.title,exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Отметить как пройденный"}).click();
  await expect.poll(()=>routes.get("prof_001")?.completed).toEqual([0]);
  await page.locator(".vector-alternatives-list").getByRole("button",{name:new RegExp(second.title)}).click();
  await expect(page.getByText("0 / 5",{exact:true})).toBeVisible();
  await page.locator(".vector-alternatives-list").getByRole("button",{name:new RegExp(first.title)}).click();
  await expect(page.getByText("1 / 5",{exact:true})).toBeVisible();
  await page.locator(".vector-journey-nav-actions").getByRole("button",{name:"К профессии",exact:true}).click();
  await goCategory(page,categories[0]);
  await expect(page.getByRole("button",{name:"Сохранено в план"})).toBeVisible();
});

test("NAV-04: 6–8 grade cannot enter professional education categories",async({page,baseURL})=>{
  await fixture(page,baseURL!,7);
  const grid=page.locator(".vector-profession-category-grid");
  await expect(grid.getByRole("button")).toHaveCount(2);
  await goCategory(page,categories[1]);
  const nav=page.getByRole("navigation",{name:"Категории возможностей"});
  await expect(nav.getByRole("button")).toHaveCount(2);
  await nav.getByRole("button",{name:categories[0],exact:true}).click();
  await expect(page.locator(".vector-opportunities h1")).toHaveText(categories[0]);
  await page.getByRole("button",{name:"← К профессии",exact:true}).click();
  await expect(page.getByRole("heading",{name:first.title,exact:true})).toBeVisible();
});


test("NAV-05: сохраняется самостоятельное задание и отображается в маршруте; проба без визуальных заглушек",async({page,baseURL})=>{
  const {routes}=await fixture(page,baseURL!,10);
  const step=page.locator(".self-guided-card");
  await step.getByRole("button",{name:"Сохранить задание в маршрут"}).click();
  await expect.poll(()=>routes.get("prof_001")?.saved).toEqual(["step_001"]);
  await expect(step.getByRole("button",{name:/Задание в маршруте/})).toHaveAttribute("aria-pressed","true");
  await step.getByRole("button",{name:"К моему маршруту"}).click();
  await expect(page.locator(".vector-journey .self-guided-saved")).toContainText("Учебное самостоятельное задание");
  await page.locator(".vector-journey-nav-actions").getByRole("button",{name:"К профессии",exact:true}).click();
  await goCategory(page,categories[0]);
  await page.getByRole("button",{name:"Подробнее о пробе"}).click();
  const illustration=page.locator(".vector-trial-art img");
  await expect(illustration).toBeVisible();
  await expect.poll(()=>illustration.evaluate((img:HTMLImageElement)=>img.complete&&img.naturalWidth>0)).toBe(true);
  await expect(page.getByText("Иллюстрация профессиональной пробы появится здесь")).toHaveCount(0);
  const tabs=page.getByRole("group",{name:"Разделы профессиональной пробы"});
  await tabs.getByRole("button",{name:"Расписание"}).click();
  await expect(tabs.getByRole("button",{name:"Расписание"})).toHaveAttribute("aria-pressed","true");
  await expect(tabs.getByRole("button",{name:"О программе"})).toHaveAttribute("aria-pressed","false");
  await page.getByRole("button",{name:"← К профессиональным пробам",exact:true}).click();
  await page.getByRole("button",{name:"← К профессии",exact:true}).click();
  await step.getByRole("button",{name:/Задание в маршруте/}).click();
  await expect.poll(()=>routes.get("prof_001")?.saved).toEqual([]);
});


test("NAV-06: все задания доступны, второе сохраняется и отдельно отображается в маршруте", async ({page,baseURL}) => {
  const {routes}=await fixture(page,baseURL!,10,[],[{step_id:"step_002",title:"Второе самостоятельное задание",profession_id:"prof_001",grade_band:"9-11",task:"Вторая синтетическая задача"}]);
  const cards=page.locator(".self-guided-card");
  await expect(cards).toHaveCount(2);
  const firstCard=cards.filter({hasText:"Учебное самостоятельное задание"});
  const secondCard=cards.filter({hasText:"Второе самостоятельное задание"});
  await expect(firstCard).toBeVisible();
  await expect(secondCard).toBeVisible();
  await secondCard.getByRole("button",{name:"Сохранить задание в маршрут"}).click();
  await expect.poll(()=>routes.get("prof_001")?.saved).toEqual(["step_002"]);
  await expect(firstCard.getByRole("button",{name:"Сохранить задание в маршрут"})).toHaveAttribute("aria-pressed","false");
  await secondCard.getByRole("button",{name:"К моему маршруту"}).click();
  const saved=page.locator(".vector-journey .self-guided-saved");
  await expect(saved).toHaveCount(1);
  await expect(saved).toContainText("Второе самостоятельное задание");
  await saved.getByRole("button",{name:/Задание в маршруте/}).click();
  await expect.poll(()=>routes.get("prof_001")?.saved).toEqual([]);
  await expect(saved).toHaveCount(0);
});
