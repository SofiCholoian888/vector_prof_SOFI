import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const source=readFileSync(new URL("../lib/demo-backend.ts",import.meta.url),"utf8");
const page=readFileSync(new URL("../app/page.tsx",import.meta.url),"utf8");

test("demo and own sessions stay stable and separate",()=>{
  assert.match(source,/browserSessionId\(scope\)/);
  assert.doesNotMatch(source.slice(source.indexOf("export async function generateDemoWithBackend")),/crypto\.randomUUID\(\)/);
});
const DIAGNOSTIC_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
function responseFor(path,response){
  if(typeof response==="function")return response(path);
  if(path.endsWith("/api/diagnostic/submit")) return {status:201,body:JSON.stringify({diagnosticId:DIAGNOSTIC_ID,status:"submitted"})};
  return path.endsWith("/api/recommendations/generate")
    ?{status:201,body:JSON.stringify({summary:"ok",hypotheses:[],generation:{mode:"llm"}})}
    :{status:200,body:JSON.stringify({ok:true})};
}
function installBrowser(responses){
  const values=new Map(responses.stored??[]);
  const storage={
    getItem:(key)=>values.get(key)??null,
    setItem:(key,value)=>{values.set(key,value);},
    removeItem:(key)=>values.delete(key),
  };
  const sessionValues=new Map();
  const tabStorage={
    getItem:(key)=>sessionValues.get(key)??null,
    setItem:(key,value)=>{sessionValues.set(key,value);},
    removeItem:(key)=>sessionValues.delete(key),
  };
  const previousWindow=globalThis.window;
  const previousFetch=globalThis.fetch;
  const calls=[];
  Object.defineProperty(globalThis,"window",{value:{localStorage:storage,sessionStorage:tabStorage},configurable:true});
  globalThis.fetch=async(url,init)=>{
    calls.push({url:String(url),init});
    const path=String(url);
    const response=responseFor(path,responses.handler);
    return new Response(response.body,{status:response.status,headers:{"Content-Type":response.type??"application/json"}});
  };
  return {storage,tabStorage,calls,restore(){
    if(previousWindow===undefined)delete globalThis.window;
    else Object.defineProperty(globalThis,"window",{value:previousWindow,configurable:true});
    globalThis.fetch=previousFetch;
  }};
}
const six=(values)=>values.map((value,index)=>({questionId:`c${index}`,answer:[value]}));
const dossier=(studentId,grade,answers)=>({
  studentId,grade,city:"Екатеринбург",questionnaireName:"Билет",answers,
});

test("profile grade is submitted to backend",async()=>{
  const {generateDemoWithBackend}=await import("../lib/demo-backend.ts");
  const ownId="11111111-1111-4111-8111-111111111111";
  const browser=installBrowser({
    stored:[["X-Session-ID",ownId],["vector-route-v2-own-none","{}"],["unrelated-note","keep"]],
  });
  try{
    await generateDemoWithBackend({grade:7,track:"interests",diagnosticAnswers:[{questionId:"q1",answer:"техника"}],clarificationAnswers:six(["1","2","3","4","5","6"])});
    const track=browser.calls.find((call)=>call.url.endsWith("/api/track/select"));
    assert.deepEqual(JSON.parse(track.init.body),{trackType:"interests",schoolGrade:7});
    assert.equal(browser.calls.every((call)=>call.init.headers["X-Session-ID"]===ownId),true);
    assert.equal(browser.calls.some((call)=>call.url.includes(ownId)),false);
    assert.equal(browser.storage.getItem("vector-route-v2-own-none"),"{}");
    assert.equal(browser.storage.getItem("unrelated-note"),"keep");
  }finally{browser.restore()}
});
test("profile interests and all six answers are sent to diagnostic",async()=>{
  const {generateDemoWithBackend}=await import("../lib/demo-backend.ts");
  const answers=[{questionId:"interest",answer:"животные",question:"Что нравится?"},{questionId:"q2",answer:false,question:"Второй"}];
  const clarification=six(["a","b","c","d","e","f"]);
  const browser=installBrowser({});
  try{
    await generateDemoWithBackend({dossier:dossier(2,2,answers),grade:10,track:"known_direction",clarificationAnswers:clarification});
    const track=browser.calls.find((call)=>call.url.endsWith("/api/track/select"));
    const diagnostic=browser.calls.find((call)=>call.url.endsWith("/api/diagnostic/submit"));
    const generation=browser.calls.find((call)=>call.url.endsWith("/api/recommendations/generate"));
    assert.deepEqual(JSON.parse(track.init.body),{trackType:"explore",schoolGrade:2,demoStudentId:2});
    assert.deepEqual(JSON.parse(diagnostic.init.body),{answers:[{questionId:"interest",answer:"животные"},{questionId:"q2",answer:false}],clarificationAnswers:clarification});
    assert.deepEqual(JSON.parse(generation.init.body),{diagnosticId:DIAGNOSTIC_ID});
    assert.equal(browser.calls.some(call=>call.url.endsWith("/api/clarification/submit")),false);
    assert.equal(browser.storage.getItem("X-Session-ID"),null);
    assert.equal(browser.storage.getItem("vector-session-demo-2"),null);
    assert.match(browser.tabStorage.getItem("vector-session-demo-2"),/^[0-9a-f-]{36}$/i);
  }finally{browser.restore()}
});
test("AI recommendations are requested after diagnostic",()=>assert.match(source,/api\/recommendations\/generate/));
test("UI keeps honest offline fallback when AI unavailable",async()=>{
  const {generateDemoWithBackend}=await import("../lib/demo-backend.ts");
  async function run(handler){
    const browser=installBrowser({handler});
    try{return await generateDemoWithBackend({grade:7,track:"explore",diagnosticAnswers:[{questionId:"q1",answer:"техника"}],clarificationAnswers:six(["1","2","3","4","5","6"])});}
    finally{browser.restore()}
  }
  const saved=await run((path)=>path.endsWith("/api/recommendations/generate")
    ?{status:201,body:JSON.stringify({summary:"Каталог",hypotheses:[{title:"Кружок"}],model:"retrieval_only",generation:{mode:"retrieval_only"}})}
    :responseFor(path));
  assert.equal(saved.result.summary,"Каталог");
  assert.match(saved.notice,/каталогу/);
  assert.doesNotMatch(saved.notice,/Предварительные рекомендации/);
  await assert.rejects(()=>run((path)=>path.endsWith("/api/recommendations/generate")
    ?{status:502,body:JSON.stringify({error:"AI service request failed"})}
    :responseFor(path)),/Не удалось собрать рекомендации/);
  await assert.rejects(()=>run((path)=>path.endsWith("/api/recommendations/generate")
    ?{status:502,body:"<html>bad gateway</html>",type:"text/html"}
    :responseFor(path)),/временно недоступен/);
  assert.equal(page.includes("Предварительные рекомендации (без AI)"),false);
  assert.match(page,/<GenerationStatus busy=\{demoAiBusy\} queue=\{queueDisplay\} error=\{demoAiError\} onRetry=\{requestDemoAi\}/);
  assert.match(page,/demoAiNotice/);
});

test("409/410 on track selection rotate only the affected session and retry once", async () => {
  const { generateDemoWithBackend } = await import("../lib/demo-backend.ts");
  for (const status of [409, 410]) {
    let selections = 0;
    const browser = installBrowser({
      handler: (path) => {
        if (path.endsWith("/api/track/select")) {
          selections += 1;
          return selections === 1
            ? { status, body: JSON.stringify({ error: "Session needs renewal" }) }
            : { status: 200, body: JSON.stringify({ ok: true }) };
        }
        return responseFor(path);
      },
    });
    try {
      const result = await generateDemoWithBackend({
        dossier: dossier(2, 7, [{ questionId: "q1", answer: "design", question: "Interest" }]),
        grade: 7, track: "explore", clarificationAnswers: six(["1","2","3","4","5","6"]),
      });
      assert.equal(result.result.summary, "ok");
      assert.equal(selections, 2);
      const tracks = browser.calls.filter(call => call.url.endsWith("/api/track/select"));
      assert.notEqual(tracks[0].init.headers["X-Session-ID"], tracks[1].init.headers["X-Session-ID"]);
      assert.equal(browser.calls.filter(call => call.url.endsWith("/api/diagnostic/submit")).length, 1);
      assert.equal(browser.calls.filter(call => call.url.endsWith("/api/recommendations/generate")).length, 1);
    } finally { browser.restore(); }
  }
});

test("repeated 410 does not trigger unbounded session retries", async () => {
  const { generateDemoWithBackend } = await import("../lib/demo-backend.ts");
  const browser = installBrowser({
    handler: path => path.endsWith("/api/track/select")
      ? { status: 410, body: JSON.stringify({ error: "Expired" }) }
      : responseFor(path),
  });
  try {
    await assert.rejects(
      () => generateDemoWithBackend({
        grade: 7, track: "explore",
        diagnosticAnswers: [{ questionId: "q1", answer: "tech" }],
        clarificationAnswers: six(["1","2","3","4","5","6"]),
      }),
      /Expired/
    );
    assert.equal(browser.calls.filter(call => call.url.endsWith("/api/track/select")).length, 2);
    assert.equal(browser.calls.some(call => call.url.endsWith("/api/diagnostic/submit")), false);
  } finally { browser.restore(); }
});

test("expiry during atomic diagnostic or generation restarts the complete flow once", async () => {
  const { generateDemoWithBackend } = await import("../lib/demo-backend.ts");
  for (const endpoint of ["/api/diagnostic/submit", "/api/recommendations/generate"]) {
    let failures = 0;
    const browser = installBrowser({ handler: path => {
      if (path.endsWith(endpoint) && failures++ === 0) {
        return { status: 410, body: JSON.stringify({ error: "Session expired" }) };
      }
      return responseFor(path);
    } });
    try {
      const result = await generateDemoWithBackend({
        grade: 7, track: "explore",
        diagnosticAnswers: [{ questionId: "q1", answer: "science" }],
        clarificationAnswers: six(["1","2","3","4","5","6"]),
      });
      assert.equal(result.result.summary, "ok");
      const selections = browser.calls.filter(call => call.url.endsWith("/api/track/select"));
      assert.equal(selections.length, 2);
      assert.notEqual(selections[0].init.headers["X-Session-ID"], selections[1].init.headers["X-Session-ID"]);
      const generated = browser.calls.filter(call => call.url.endsWith("/api/recommendations/generate"));
      assert.equal(generated.length, endpoint.endsWith("/generate") ? 2 : 1);
      if (generated.length === 2) {
        assert.notEqual(generated[0].init.headers["Idempotency-Key"], generated[1].init.headers["Idempotency-Key"]);
      }
    } finally { browser.restore(); }
  }
});

test("resume rotates an expired session without returning old recommendations", async () => {
  const { resumeStoredGeneration } = await import("../lib/demo-backend.ts");
  const browser = installBrowser({ handler: path => path.endsWith("/api/session")
    ? { status: 410, body: JSON.stringify({ error: "Session expired" }) }
    : responseFor(path) });
  try {
    const scope = { mode: "demo", studentId: 2 };
    const original = "11111111-1111-4111-8111-111111111111";
    browser.tabStorage.setItem("vector-session-demo-2", original);
    const restored = await resumeStoredGeneration(scope);
    assert.equal(restored.ok, false);
    assert.notEqual(browser.tabStorage.getItem("vector-session-demo-2"), original);
  } finally { browser.restore(); }
});


test("missing diagnostic ID stops generation instead of selecting another attempt", async () => {
  const {generateDemoWithBackend}=await import("../lib/demo-backend.ts");
  const browser=installBrowser({handler:path=>path.endsWith("/api/diagnostic/submit")
    ? {status:201,body:JSON.stringify({status:"submitted"})}
    : responseFor(path)});
  try {
    await assert.rejects(()=>generateDemoWithBackend({grade:7,track:"explore",diagnosticAnswers:[{questionId:"q1",answer:"science"}],clarificationAnswers:six(["1","2","3","4","5","6"])}),/не подтвердил сохранение диагностики/);
    assert.equal(browser.calls.some(call=>call.url.endsWith("/api/recommendations/generate")),false);
  } finally {browser.restore()}
});


test("logout detaches an account session without deleting its stored draft", async () => {
  const {adoptOwnSessionId, detachAccountSession}=await import("../lib/session-store.ts");
  const browser=installBrowser({});
  try {
    const id="11111111-1111-4111-8111-111111111111";
    const draft="vector-route-v3-own-"+id+"-none";
    adoptOwnSessionId(id,{grade:9});
    browser.storage.setItem(draft,"saved");
    detachAccountSession();
    assert.equal(browser.storage.getItem("X-Session-ID"),null);
    assert.equal(browser.storage.getItem(draft),"saved");
    assert.equal(browser.tabStorage.getItem("vector-active-context"),null);
    browser.storage.setItem("X-Session-ID",id);
    detachAccountSession();
    assert.equal(browser.storage.getItem("X-Session-ID"),id,"unlinked anonymous session remains available");
  } finally {browser.restore()}
});
