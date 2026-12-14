// Explicitly authorized synthetic production test; no credentials, mocks or real pupil data.
// A fresh browser context is used for each demo. Never print request/response bodies or cookies.
import { chromium } from "playwright";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const origin="https://vector-app.up.railway.app";
if(process.env.VECTOR_CONFIRM_LIVE_AI!=="true")throw Error("Explicit authorization required");
const students=JSON.parse(await readFile(new URL("../backend/data/mock_students_data.json",import.meta.url),"utf8"));
assert.ok(Array.isArray(students)&&students.length===15);
const out="test-results/p0-live-ai";
await mkdir(out,{recursive:true});
const browser=await chromium.launch();
const rows=[];
const report={origin,workflowSha:process.env.GITHUB_SHA??null,health:null,rows,workshop:null,complete:false};
let stop=false;
const safeCode=x=>typeof x==="string"&&/^[a-zA-Z0-9_.-]{1,80}$/.test(x)?x:null;
try{
 const health=await fetch(origin+"/api/health",{redirect:"error",signal:AbortSignal.timeout(15000)});
 const h=await health.json();
 report.health={status:health.status,revision:safeCode(h.revision),database:safeCode(h.database),aiConfigured:h.aiConfigured===true,worker:safeCode(h.readiness?.generationWorker)};
 assert.ok(health.ok&&h.database==="connected"&&h.aiConfigured===true,"Production AI configuration or database unavailable");
 for(const [index,student] of students.entries()){
  if(stop)break;
  const row={demo:index+1,grade:student.grade,status:"started",generation:null,history:null};
  rows.push(row);
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:1});
  await context.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const page=await context.newPage();
  let phase="navigation";
  try{
   await page.goto(origin+"/",{waitUntil:"domcontentloaded",timeout:30000});
   await page.getByRole("button",{name:/Демо-версия/}).click({timeout:20000});
   const card=page.locator(".demo-card");
   await card.nth(index).click({timeout:20000});
   await page.getByRole("button",{name:/Пройти 6 вопросов/}).click({timeout:20000});
   phase="clarification";
   for(let step=0;step<6;step++){
    await page.locator(".illustrated-option").first().click({timeout:15000});
    if(step<5)await page.locator(".demo-quiz-actions").getByRole("button",{name:/Завершить опрос|Далее/}).click();
   }
   phase="generation";
   const completed=page.waitForResponse(async r=>{
     const path=new URL(r.url()).pathname;
     if(path!=="/api/recommendations/generate"&&!path.startsWith("/api/recommendations/jobs/"))return false;
     if(r.status()>=400||r.status()===201)return true;
     if(r.status()!==200)return false;
     const j=await r.json().catch(()=>null);
     return j?.status==="generated";
   },{timeout:100000});
   await page.locator(".demo-quiz-actions").getByRole("button",{name:/Завершить опрос|Далее/}).click();
   const response=await completed;
   const body=await response.json().catch(()=>null),g=body?.generation,d=g?.diagnostics;
   row.generation={http:response.status(),mode:safeCode(g?.mode),model:safeCode(body?.model),jobStatus:safeCode(body?.jobStatus),fallbackReason:safeCode(d?.fallbackReason),requests:d?.requests??null,responses:d?.responses??null,validationErrors:d?.validationErrors??null,cacheHit:d?.cacheHit===true,retrievalMode:safeCode(g?.retrievalMode),retrievalCandidates:d?.retrievalCandidates??null,signalAnswers:d?.signalAnswers??null,finalHypotheses:d?.finalHypotheses??null,pipelineDurationMs:d?.pipelineDurationMs??null,elapsedMs:d?.pipelineDurationMs??null};
   if(response.status()>=400){row.status="http_failed";stop=response.status()===429||response.status()>=500;continue;}
   const session=response.request().headers()["x-session-id"];
   if(session){
    const read=await context.request.get(origin+"/api/recommendations",{headers:{"X-Session-ID":session},timeout:15000});
    const saved=await read.json().catch(()=>null);
    row.saved=read.ok()&&saved?.recommendationId===body?.recommendationId&&saved?.generation?.mode===g?.mode;
   }
   row.status=g?.mode==="llm"&&d?.responses>0&&!d?.cacheHit&&row.saved?"live_llm":g?.mode==="llm"&&d?.cacheHit?"cached_llm":g?.mode==="retrieval_only"&&d?.fallbackReason==="low_signal"?"expected_low_signal":"not_verified";
   if(student.grade>=9&&!report.workshop){
    phase="workshop";
    try{
     await page.getByRole("heading",{name:"Мой профиль интересов"}).waitFor({timeout:15000});
     await page.getByRole("button",{name:/Посмотреть .*гипотезы/}).first().click();
     await page.screenshot({path:out+"/diagnostic-senior.png",fullPage:true,animations:"disabled",timeout:15000});
     await page.getByRole("button",{name:/Изучить профессию/}).first().click({timeout:15000});
     const workshop=page.locator(".workshop");
     if(await workshop.getByRole("button",{name:"Открыть мастерскую"}).count())await workshop.getByRole("button",{name:"Открыть мастерскую"}).click();
     await workshop.waitFor();
     const quota=await context.request.get(origin+"/api/profession-assistant/conversations?profession_id="+encodeURIComponent(String(body?.hypotheses?.[0]?.catalogProfessionId??body?.hypotheses?.[0]?.professionId??"")),{headers:{"X-Session-ID":session??""},timeout:15000});
     const q=await quota.json().catch(()=>null);
     report.workshop={quotaHttp:quota.status(),error:safeCode(q?.error),turns:[],history:false,verified:false};
     if(quota.ok()&&await workshop.getByRole("textbox",{name:"Твой вопрос"}).isVisible()){
      for(const question of ["Чем занимается специалист?","Какие навыки мне пригодятся?"]){
       await workshop.getByRole("textbox",{name:"Твой вопрос"}).fill(question);
       const pending=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/profession-assistant/message"&&r.request().method()==="POST",{timeout:65000});
       await workshop.getByRole("button",{name:"Спросить",exact:true}).click();
       const reply=await pending,j=await reply.json().catch(()=>null);
       report.workshop.turns.push({http:reply.status(),status:safeCode(j?.status),source:safeCode(j?.source_type),hasAnswer:typeof j?.answer==="string"&&j.answer.length>0,sourceCount:Array.isArray(j?.sources)?j.sources.length:0});
       if(!reply.ok()||j?.status!=="success")break;
       await workshop.locator(".workshop-message-assistant").last().waitFor({timeout:12000});
       if(j?.conversation_id){
        const history=await context.request.get(origin+"/api/profession-assistant/conversations?conversation_id="+encodeURIComponent(j.conversation_id),{headers:{"X-Session-ID":session??""},timeout:15000});
        const data=await history.json().catch(()=>null);
        report.workshop.history=history.ok()&&Array.isArray(data?.data)&&data.data.length>=report.workshop.turns.length;
       }
      }
      report.workshop.verified=report.workshop.turns.length===2&&report.workshop.turns.every(t=>t.http===200&&t.status==="success"&&t.hasAnswer&&t.sourceCount>0)&&report.workshop.history;
     }
     await page.screenshot({path:out+"/workshop.png",fullPage:true,animations:"disabled",timeout:15000});
    }catch{report.workshop??={verified:false,phase:"browser"};}
   }
  }catch{row.status="failed_"+phase;if(phase==="generation")stop=true;}
  finally{await context.close();await writeFile(out+"/report.json",JSON.stringify(report,null,2));}
  if(!stop)await new Promise(r=>setTimeout(r,4000));
 }
 report.complete=rows.length===15;
}finally{await browser.close();await writeFile(out+"/report.json",JSON.stringify(report,null,2));}
console.log(JSON.stringify(report));
assert.ok(report.complete&&rows.every(r=>["live_llm","expected_low_signal"].includes(r.status))&&report.workshop?.verified,"Live AI acceptance not complete; inspect sanitized report and screenshots");
