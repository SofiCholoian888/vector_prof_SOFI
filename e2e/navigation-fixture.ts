import { expect, type Page } from "@playwright/test";

const SESSION = "12345678-1234-4234-8234-123456789012";
export const first = { professionId:"prof_001", catalogProfessionId:"prof_001", title:"Учебная профессия А", reason:"Синтетическая гипотеза для теста", whatDoes:"Учебное описание", trials:[{id:"trial_001",title:"Учебная профпроба",description:"Тестовый пример"}], programs:[{id:"prog_001",title:"Учебный кружок",organization:"Учебный центр",org_type:"центр"},{id:"prog_002",title:"Учебный вуз",organization:"Учебный вуз",org_type:"вуз"},{id:"prog_003",title:"Учебная программа",organization:"Учебный организатор",org_type:"иная"}] };
export const second = { ...first, professionId:"prof_002", catalogProfessionId:"prof_002", title:"Учебная профессия Б", trials:[], programs:[] };
export const categories=["Профессиональные пробы","Кружки и курсы","Вузы и колледжи","Образовательные программы"];

// Tests the actual browser bundle, using ONLY synthetic API replies. No API
// request, session UUID, cookie, AI request or database write reaches production.
export async function fixture(page:Page, baseURL:string, grade:number, extraPrograms: unknown[] = [], extraSteps: unknown[] = []) {
  const origin=new URL(baseURL).origin;
  const routes=new Map<string,{professionKey:string;completed:number[];saved:string[];version:number;updatedAt:string}>();
  const writes:string[]=[];
  await page.context().route("**/*",async route=>{
    const req=route.request(), url=new URL(req.url()), path=url.pathname;
    if(path.startsWith("/api/")){
      const json=(data:unknown,status=200)=>route.fulfill({status,contentType:"application/json",body:JSON.stringify(data)});
      if(path==="/api/session")return json({recommendation:{summary:"Синтетический профиль",hypotheses:[{...first,programs:[...first.programs,...extraPrograms]},second],interestTags:["техника"],activities:[]}});
      if(path==="/api/auth/me")return json({authenticated:false,user:null});
      if(path==="/api/education-route"){
        if(req.method()==="GET"){
          const saved=routes.get(url.searchParams.get("professionKey")||"");
          return saved?json(saved):json({error:"Not found"},404);
        }
        if(req.method()==="PUT"){
          const body=req.postDataJSON();
          const saved={professionKey:body.professionKey,completed:body.completed,saved:body.saved,version:(routes.get(body.professionKey)?.version||0)+1,updatedAt:new Date().toISOString()};
          routes.set(body.professionKey,saved);writes.push(body.professionKey);return json(saved);
        }
      }
      if(path==="/api/self-guided-steps")return json({data:url.searchParams.get("professionId")==="prof_001"?[{step_id:"step_001",title:"Учебное самостоятельное задание",profession_id:"prof_001",grade_band:grade>=9?"9-11":"5-8",task:"Синтетическая задача",related_existing_trial_id:"trial_001"},...extraSteps]:[],count:url.searchParams.get("professionId")==="prof_001"?1+extraSteps.length:0,source:"freeze"});
      if(path==="/api/profession-assistant/conversations")return json({data:[],quota:{remaining:3,limit:3}});
      if(path==="/api/demo/students")return json({data:[]});
      if(path==="/api/clarification/questions")return json({data:[]});
      return json({error:"Blocked by navigation fixture"},503);
    }
    if(url.origin!==origin||!["GET","HEAD"].includes(req.method()))return route.abort();
    return route.continue();
  });
  await page.addInitScript(({grade,session})=>{
    sessionStorage.setItem("vector-active-context",JSON.stringify({mode:"own",grade,studentId:1}));
    localStorage.setItem("X-Session-ID",session);
  },{grade,session:SESSION});
  await page.goto("/?resume=1");
  await expect(page.getByRole("heading",{name:"Мой профиль интересов"})).toBeVisible();
  await page.getByRole("button",{name:"Посмотреть профессиональные гипотезы"}).click();
  await expect(page.getByRole("heading",{name:"Мои профессиональные гипотезы"})).toBeVisible();
  await page.locator(".vector-direction").filter({hasText:first.title}).getByRole("button",{name:"Изучить профессию"}).click();
  await expect(page.getByRole("heading",{name:first.title,exact:true})).toBeVisible();
  return {routes,writes};
}

export async function goCategory(page:Page,name:string){
  await page.locator(".vector-profession-category-grid").getByRole("button",{name:new RegExp(name)}).click();
  await expect(page.locator(".vector-opportunities h1")).toHaveText(name);
  await expect(page.locator(".vector-opportunities-hero")).toContainText(first.title);
}
