import {expect,test} from "@playwright/test";
import {categories,first,second,fixture,goCategory} from "./navigation-fixture";

test("T-07 read projection: program from A and trial from B appear together in the route",async({page,baseURL})=>{
  const secondWithTrial={...second,trials:[{id:"trial_002",title:"Вторая учебная профпроба",description:"Синтетическая проба"}]};
  await page.route("**/api/session",route=>route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({recommendation:{summary:"Синтетический профиль",hypotheses:[first,secondWithTrial],interestTags:["техника"],activities:[]}})}));
  const {routes}=await fixture(page,baseURL!,10);
  await page.route("**/api/education-route/unified",route=>{
    const items=[...routes.values()].flatMap(value=>value.saved.map(savedId=>{
      const program=savedId.startsWith("program:");
      return {key:program?savedId:`trial:${savedId}`,kind:program?"program":"trial",id:program?savedId.slice(8):savedId,sources:[{professionKey:value.professionKey,savedId,version:value.version}]};
    }));
    return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({items})});
  });
  await goCategory(page,categories[1]);
  await page.getByRole("button",{name:"Сохранить в план",exact:true}).click();
  await expect.poll(()=>routes.get("prof_001")?.saved).toEqual(["program:prog_001"]);
  await page.getByRole("button",{name:"← К профессии",exact:true}).click();
  await page.getByRole("button",{name:"← Все гипотезы",exact:true}).click();
  await page.locator(".vector-direction").filter({hasText:second.title}).getByRole("button",{name:"Изучить профессию"}).click();
  await page.locator(".vector-profession-category-grid").getByRole("button",{name:/Профессиональные пробы/}).click();
  await page.getByRole("button",{name:"Сохранить в план",exact:true}).click();
  await expect.poll(()=>routes.get("prof_002")?.saved).toEqual(["trial_002"]);
  await page.getByRole("button",{name:"Мой профессиональный маршрут"}).click();
  const unified=page.getByRole("region",{name:"Единый список сохранённых возможностей"});
  await expect(unified.getByRole("heading",{name:"Учебный кружок",exact:true})).toBeVisible();
  await expect(unified.getByRole("heading",{name:"Вторая учебная профпроба",exact:true})).toBeVisible();
  await expect(unified.getByText(first.title,{exact:true})).toBeVisible();
  await expect(unified.getByText(second.title,{exact:true})).toBeVisible();
});
