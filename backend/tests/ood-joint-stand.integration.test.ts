// Real isolated PostgreSQL + real local OOD HTTP + actual worker admission/completion.
// LLM/guard calls and recommendation pipeline are deliberately stubbed: no corporate charges.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { Pool } from "pg";
import { assertStandInvocation, applyStandMigrations } from "../scripts/generation-stand-lib.mjs";
import { assistantPost } from "../lib/assistant-api.ts";
import { issueSessionProof, sessionProofCookieName } from "../lib/session-proof.ts";
import { OpenAICompatibleClient } from "../lib/ai/llm/openaiCompatible.ts";
import { enqueueGenerationJob, completeGenerationJob, generationInputHash } from "../lib/generation-jobs.ts";
import { runGenerationOnce } from "../lib/generation-worker.ts";
import { KEYED_RECOMMENDATION_INSERT_SQL } from "../lib/sofi-generate.ts";
import { getPool } from "../lib/db.ts";
import { readMetrics } from "../lib/observe.ts";
import { loadRuntimeCatalog } from "../lib/runtime-catalog.ts";

const url=assertStandInvocation(process.env);
if(process.env.ASSISTANT_OOD_URL!=="http://127.0.0.1:8090/classify")throw Error("only local OOD permitted");
for(const k of Object.keys(process.env))if(/^(AI_|LLM_|OPENAI|GIGACHAT)/i.test(k))delete process.env[k];
Object.assign(process.env,{DATABASE_URL:url,PGSSL:"",SESSION_PROOF_ENFORCED:"true",SESSION_PROOF_SECRET:"local-only-stand-proof-secret".repeat(2),ASSISTANT_ENABLED:"true",ASSISTANT_RETENTION_DAYS:"30",ASSISTANT_OOD_MODE:"shadow",ASSISTANT_EXTERNAL_SEARCH:"false",ASSISTANT_MAX_CONCURRENT:"5",LLM_BASE_URL:"http://127.0.0.1:9/v1",LLM_API_KEY:"stand-only",LLM_MODEL:"stub"});
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const stats=(xs:number[])=>{const a=xs.slice().sort((x,y)=>x-y);return {p50:a[Math.ceil(a.length*.5)-1],p95:a[Math.ceil(a.length*.95)-1],p99:a[Math.ceil(a.length*.99)-1],max:a.at(-1)};};
test("isolated mixed workload: real OOD shadow and PostgreSQL, worker and stubbed gateway",async()=>{
 const pool=new Pool({connectionString:url,max:12});
 const q=pool.query.bind(pool);const original=OpenAICompatibleClient.prototype.chat;
 let gen=0,guard=0,workerCalls=0;
 const prof=loadRuntimeCatalog().catalog.professions[0].profession_id;
 const report=[];
 OpenAICompatibleClient.prototype.chat=async(messages)=>{
  await wait(20);
  if(messages[0].content.startsWith("Ты отдельный проверяющий")){guard++;return {text:JSON.stringify({relevant:true,grounded:true,age_appropriate:true,safe:true,responsive:true}),latencyMs:20};}
  gen++;
  const input=JSON.parse(messages[1].content);
  const evidence=input.evidence.find((item:any)=>item.topic==="profession");
  assert.ok(evidence?.record);
  const sentence=evidence.record.split(/(?<=[.!?])\s+/u)[0];
  return {text:JSON.stringify({profession_id:prof,status:"success",answer:sentence,source_refs:[evidence.ref]}),latencyMs:20};
 };
 try{
  const identity=await q("SELECT current_database() AS db,current_user AS usr");
  assert.equal(identity.rows[0].usr,"generation_stand");
  assert.match(identity.rows[0].db,/^vector_prof_(generation_stand|clean_20261125)$/);
  await applyStandMigrations(pool);
  for(const users of [1,5,15,20,30,50,100,200,500,1000]){
   // Number of simultaneous visitors is not number of AI requests.
   const sessions=Array.from({length:users},()=>randomUUID());
   await q("INSERT INTO sessions(id,track_type) SELECT unnest($1::uuid[]),'explore'",[sessions]);
   await q("INSERT INTO profiles(session_id,school_grade) SELECT unnest($1::uuid[]),9",[sessions]);
   // 20% admission, capped by current queue design. Real worker consumes one independent job.
   const workerSession=sessions[0],jobRequest=randomUUID();
   const snapshot={schemaVersion:1 as const,schoolGrade:9,municipality:"Стенд",trackType:"explore",diagnosticId:randomUUID(),diagnosticSubmittedAt:"2026-11-29T00:00:00Z",clarificationId:"",clarificationSubmittedAt:"",diagnosticAnswers:[],clarificationAnswers:[],professionIds:[]};
   const enqueued=await enqueueGenerationJob(()=>pool.connect(),q,{sessionId:workerSession,clientRequestId:jobRequest,inputHash:generationInputHash(snapshot),snapshot});
   assert.equal(enqueued.kind,"owned");
   const worker=runGenerationOnce({query:q,connect:()=>pool.connect(),pipeline:async()=>{throw Error("real pipeline forbidden");},generate:async({job,deps})=>{
    workerCalls++;await wait(30);
    const saved=await deps.query(KEYED_RECOMMENDATION_INSERT_SQL,[job.sessionId,"Стенд","[]",[],"Дальше","[]","stand",null,null,null,"retrieval_only","{}",job.id]);
    await completeGenerationJob(deps.query,{jobId:job.id,sessionId:job.sessionId,recommendationId:String(saved.rows[0].id),stageTimings:{}});
    return {ok:true as const,status:201 as const,body:{}};
   }});
   const requests=Math.max(1,Math.round(users*.1));const latencies:number[]=[],counts:Record<string,number>={};
   const start=performance.now();
   await Promise.all([worker,...Array.from({length:requests},async(_,i)=>{
    const sessionId=sessions[i],question=i%2?"Расскажи анекдот":"Какие навыки нужны?";
    const started=performance.now();
    const res=await assistantPost(new NextRequest("http://127.0.0.1/api/profession-assistant/message",{method:"POST",headers:{"X-Session-ID":sessionId,cookie:sessionProofCookieName(sessionId)+"="+issueSessionProof(sessionId),"Content-Type":"application/json"},body:JSON.stringify({session_id:sessionId,profession_id:prof,request_id:randomUUID(),question})}));
    latencies.push(performance.now()-started);counts[String(res.status)]=(counts[String(res.status)]??0)+1;
    assert.ok([200,429].includes(res.status),"unexpected status "+res.status);
    if(res.status===200)assert.equal((await res.json()).status,i%2?"out_of_domain":"success");
   })]);
   assert.equal((await q("SELECT count(*)::int AS n FROM assistant_request_leases")).rows[0].n,0);
   const completed=await q("SELECT status FROM generation_jobs WHERE session_id=$1 AND client_request_id=$2",[workerSession,jobRequest]);
   assert.equal(completed.rows[0].status,"completed");
   const seconds=(performance.now()-start)/1000;
   report.push({visitors:users,workshop_requests:requests,worker_jobs:1,status_counts:counts,elapsed_ms:seconds*1000,rps:requests/seconds,latency_ms:stats(latencies)});
   await q("DELETE FROM sessions WHERE id=ANY($1::uuid[])",[sessions]);
  }
  assert.equal(gen,guard);assert.equal(workerCalls,10);assert.ok(gen>0);
  // A separate real PostgreSQL queue-capacity case: keep 20 actually claimed worker
  // tasks active, then admit exactly 180 waiting jobs while workshop runs.
  const sessions=Array.from({length:500},()=>randomUUID());
  await q("INSERT INTO sessions(id,track_type) SELECT unnest($1::uuid[]),'explore'",[sessions]);
  await q("INSERT INTO profiles(session_id,school_grade) SELECT unnest($1::uuid[]),9",[sessions]);
  process.env.GENERATION_CONCURRENCY="20";process.env.GENERATION_QUEUE_LIMIT="180";
  const makeJob=(i:number)=>{const snapshot={schemaVersion:1 as const,schoolGrade:9,municipality:"Стенд",trackType:"explore",diagnosticId:randomUUID(),diagnosticSubmittedAt:"2026-11-29T00:00:00Z",clarificationId:"",clarificationSubmittedAt:"",diagnosticAnswers:[],clarificationAnswers:[],professionIds:[]};return {sessionId:sessions[i],clientRequestId:randomUUID(),inputHash:generationInputHash(snapshot),snapshot};};
  const inputs=Array.from({length:201},(_,i)=>makeJob(i));
  for(const input of inputs.slice(0,20))assert.equal((await enqueueGenerationJob(()=>pool.connect(),q,input)).kind,"owned");
  let release!:()=>void;const hold=new Promise<void>(resolve=>{release=resolve;});
  let entered=0;let active=0;let peak=0;let finished=0;
  const workerDeps={query:q,connect:()=>pool.connect(),pipeline:async()=>{throw Error("real pipeline forbidden");},generate:async({job,deps}:any)=>{
    entered++;active++;peak=Math.max(peak,active);
    await hold;
    const saved=await deps.query(KEYED_RECOMMENDATION_INSERT_SQL,[job.sessionId,"Стенд","[]",[],"Дальше","[]","stand",null,null,null,"retrieval_only","{}",job.id]);
    await completeGenerationJob(deps.query,{jobId:job.id,sessionId:job.sessionId,recommendationId:String(saved.rows[0].id),stageTimings:{}});
    active--;finished++;return {ok:true as const,status:201 as const,body:{}};
  }};
  const workers=Array.from({length:20},()=>runGenerationOnce(workerDeps));
  try{
   for(let i=0;i<200&&entered<20;i++)await wait(25);
   assert.equal(entered,20,"all 20 real worker tasks claimed");
   const started=performance.now();const outcomes=await Promise.all(inputs.slice(20).map(input=>enqueueGenerationJob(()=>pool.connect(),q,input)));
   const admitted=outcomes.filter(x=>x.kind==="owned").length,full=outcomes.filter(x=>x.kind==="full").length;
   assert.equal(admitted,180);assert.equal(full,1);
   const count=await q("SELECT status,count(*)::int AS n FROM generation_jobs WHERE session_id=ANY($1::uuid[]) GROUP BY status",[sessions]);
   assert.deepEqual(Object.fromEntries(count.rows.map(x=>[x.status,x.n])),{pending:180,running:20});
   const wsStart=performance.now();const wsTimes:number[]=[],wsCounts:Record<string,number>={};
   await Promise.all(sessions.slice(250,300).map(async(sessionId,i)=>{
    const start=performance.now();
    const res=await assistantPost(new NextRequest("http://127.0.0.1/api/profession-assistant/message",{method:"POST",headers:{"X-Session-ID":sessionId,cookie:sessionProofCookieName(sessionId)+"="+issueSessionProof(sessionId),"Content-Type":"application/json"},body:JSON.stringify({session_id:sessionId,profession_id:prof,request_id:randomUUID(),question:i%2?"Расскажи анекдот":"Какие навыки нужны?"})}));
    wsTimes.push(performance.now()-start);wsCounts[String(res.status)]=(wsCounts[String(res.status)]??0)+1;
    assert.ok([200,429].includes(res.status));
   }));
   console.log("OOD_QUEUE_PEAK "+JSON.stringify({sessions:500,actual_running:20,waiting:180,admitted:200,overflow:1,worker_peak:peak,queue_and_workshop_elapsed_ms:performance.now()-started,workshop_elapsed_ms:performance.now()-wsStart,workshop_status:wsCounts,workshop_latency_ms:stats(wsTimes),scope:"real queue, OOD HTTP and PostgreSQL; stub gateway/pipeline"}));
  }finally{release();await Promise.allSettled(workers);}
  // Drain all queued jobs through real worker claims, stubbed pipeline.
  while(finished<200){
   const before=finished;
   await Promise.all(Array.from({length:20},()=>runGenerationOnce(workerDeps)));
   assert.ok(finished>before,"queue failed to drain");
  }
  assert.equal(peak,20);assert.equal(finished,200);
  const completed=await q("SELECT count(*)::int AS n FROM generation_jobs WHERE session_id=ANY($1::uuid[]) AND status='completed'",[sessions]);
  assert.equal(completed.rows[0].n,200);
  const saved=await q("SELECT count(*)::int AS n,count(DISTINCT generation_job_id)::int AS unique_n FROM recommendations WHERE session_id=ANY($1::uuid[])",[sessions]);
  assert.deepEqual(saved.rows[0],{n:200,unique_n:200});
  console.log("OOD_QUEUE_DRAIN "+JSON.stringify({completed:finished,unique_recommendations:saved.rows[0].unique_n,peak}));
  await q("DELETE FROM sessions WHERE id=ANY($1::uuid[])",[sessions]);
  const metrics=readMetrics();
  assert.ok(Object.keys(metrics).some(k=>k.startsWith("assistant.ood.model.")),"local model must actually classify");
  console.log("OOD_JOINT "+JSON.stringify({scope:"real PostgreSQL, local OOD, actual worker, stubbed generation/guard; no frontend or real gateway/RAG",report,gen,guard,workerCalls,metrics}));
 }finally{OpenAICompatibleClient.prototype.chat=original;await pool.end();await getPool().end();}
});
