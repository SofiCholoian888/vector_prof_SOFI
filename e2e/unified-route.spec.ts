import {expect,test} from "@playwright/test";
import {categories,first,second,fixture,goCategory} from "./navigation-fixture";

test("T-07 a shared program and a trial stay in sync across professions and the plan",async({page,baseURL})=>{
  const secondWithTrial={...second,programs:[first.programs[0]],trials:[{id:"trial_002",title:"Вторая учебная профпроба",description:"Синтетическая проба"}]};
  await page.route("**/api/session",route=>route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({recommendation:{summary:"Синтетический профиль",hypotheses:[first,secondWithTrial],interestTags:["техника"],activities:[]}})}));
  const {routes}=await fixture(page,baseURL!,10);
  const progressByKey=new Map<string,{status:string;reflection:string|null;completedAt:string|null;updatedAt:string|null}>();
  await page.route("**/api/education-route/unified",route=>{
    if(route.request().method()==="PATCH"){
      const body=route.request().postDataJSON();
      for(const source of body.sources){const current=routes.get(source.professionKey)!;if(current.version!==source.version)return route.fulfill({status:409,contentType:"application/json",body:JSON.stringify({error:"conflict"})});}
      for(const source of body.sources){const current=routes.get(source.professionKey)!;routes.set(source.professionKey,{...current,version:current.version+1});}
      progressByKey.set(body.key,{...body.progress,completedAt:body.progress.status==="done"?"2026-12-08T09:00:00Z":null,updatedAt:"2026-12-08T09:00:00Z"});
      return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({updated:true})});
    }
    if(route.request().method()==="DELETE"){
      const body=route.request().postDataJSON();
      for(const source of body.sources){const current=routes.get(source.professionKey)!;if(current.version!==source.version)return route.fulfill({status:409,contentType:"application/json",body:JSON.stringify({error:"conflict"})});}
      for(const source of body.sources){const current=routes.get(source.professionKey)!;routes.set(source.professionKey,{...current,saved:current.saved.filter(id=>id!==source.savedId),version:current.version+1});}
      progressByKey.delete(body.key);
      return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({removed:true})});
    }
    const items=[...routes.values()].flatMap(value=>value.saved.map(savedId=>{
      const program=savedId.startsWith("program:");
      const key=program?savedId:`trial:${savedId}`;
      return {key,progress:progressByKey.get(key),kind:program?"program":"trial",id:program?savedId.slice(8):savedId,sources:[{professionKey:value.professionKey,savedId,version:value.version}]};
    }));
    return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({items})});
  });
  await goCategory(page,categories[1]);
  await page.getByRole("button",{name:"Сохранить в план",exact:true}).click();
  await expect.poll(()=>routes.get("prof_001")?.saved).toEqual(["program:prog_001"]);
  await page.getByRole("button",{name:"← К профессии",exact:true}).click();
  await page.getByRole("button",{name:"← Все гипотезы",exact:true}).click();
  await page.locator(".vector-direction").filter({hasText:second.title}).getByRole("button",{name:"Изучить профессию"}).click();
  await page.locator(".vector-profession-category-grid").getByRole("button",{name:/Кружки и курсы/}).click();
  await expect(page.getByRole("button",{name:/Сохранено в план/})).toHaveAttribute("aria-pressed","true");
  await page.getByRole("button",{name:"← К профессии",exact:true}).click();
  await page.locator(".vector-profession-category-grid").getByRole("button",{name:/Профессиональные пробы/}).click();
  await page.getByRole("button",{name:"Сохранить в план",exact:true}).click();
  await expect.poll(()=>routes.get("prof_002")?.saved).toEqual(["trial_002"]);
  await page.getByRole("button",{name:"Мой профессиональный маршрут"}).click();
  const unified=page.getByRole("region",{name:"Единый список сохранённых возможностей"});
  await expect(unified.getByRole("heading",{name:"Учебный кружок",exact:true})).toBeVisible();
  await expect(unified.getByRole("heading",{name:"Вторая учебная профпроба",exact:true})).toBeVisible();
  await expect(unified.getByText(first.title,{exact:true})).toBeVisible();
  await expect(unified.getByText(second.title,{exact:true})).toBeVisible();
  await page.locator(".vector-journey-stage-list > div").nth(2).getByRole("button").first().click();
  const skills = page.locator("#route-stage-2");
  const savedCourse = skills.locator('a[href^="#route-item-"]').filter({hasText:"Учебный кружок"});
  await expect(savedCourse).toBeVisible();
  await expect(skills).toContainText("Запланировано");
  await expect(skills).toContainText("Выполнено: 0 из 1");
  await savedCourse.click();
  await expect(unified.locator('article[id^="route-item-"]').filter({hasText:"Учебный кружок"})).toBeVisible();
  await unified.getByRole("combobox",{name:"Статус: Учебный кружок"}).selectOption("done");
  await expect(skills).toContainText("Выполнено: 1 из 1");
  await expect(unified.getByRole("combobox",{name:"Статус: Учебный кружок"})).toHaveValue("done");
  await expect(unified.locator("article").filter({hasText:"Учебный кружок"})).toContainText("Выполнено: 08.12.2026");
  await unified.getByRole("combobox",{name:"Рефлексия: Учебный кружок"}).selectOption("useful");
  await expect(unified.getByRole("combobox",{name:"Рефлексия: Учебный кружок"})).toHaveValue("useful");
  await page.locator(".vector-journey-stage-list > div").nth(3).getByRole("button").first().click();
  const experience = page.locator("#route-stage-3");
  await expect(experience).toContainText("Учебный кружок");
  await expect(experience).toContainText("Полезно");
  await expect(experience).not.toContainText("Вторая учебная профпроба");
  await page.locator(".vector-journey-stage-list > div").nth(4).getByRole("button").first().click();
  const choice = page.locator("#route-stage-4");
  await expect(choice).toContainText(first.title);
  await expect(choice).toContainText("Выполнено действий: 1. Полезных по твоей оценке: 1.");
  await expect(choice.getByRole("button",{name:"Посмотреть колледжи и вузы"})).toBeVisible();
  await unified.locator("article").filter({hasText:"Учебный кружок"}).getByRole("button",{name:"Убрать из общего маршрута"}).click();
  await expect.poll(()=>routes.get("prof_001")?.saved).toEqual([]);
  await expect(unified.getByRole("heading",{name:"Учебный кружок",exact:true})).toHaveCount(0);
  await expect(unified.getByRole("heading",{name:"Вторая учебная профпроба",exact:true})).toBeVisible();
  await expect.poll(()=>routes.get("prof_002")?.saved).toEqual(["trial_002"]);
  await page.getByRole("button",{name:"К профессии",exact:true}).click();
  await page.locator(".vector-profession-category-grid").getByRole("button",{name:/Кружки и курсы/}).click();
  await expect(page.getByRole("button",{name:"Сохранить в план",exact:true})).toHaveAttribute("aria-pressed","false");
});
