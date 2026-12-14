import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import { randomUUID,createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { renderRoutePdf } from '../lib/route-pdf.ts';
import { PDFDocument } from 'pdf-lib';
import { assistantPost,assistantHistory } from '../lib/assistant-api.ts';
import { POST as feedback } from '../app/api/feedback/route.ts';
import { GET as pdf } from '../app/api/route/export/pdf/route.ts';
import { OpenAICompatibleClient } from '../lib/ai/llm/openaiCompatible.ts';
import { issueSessionProof,sessionProofCookieName } from '../lib/session-proof.ts';
import { loadRuntimeCatalog } from '../lib/runtime-catalog.ts';
import { buildFreezeIndex,validateFreezeEmbeddingIndex } from '../lib/ai/freeze-embedding.ts';
import { educationRouteSchema,saveEducationRoute } from '../lib/education-route.ts';
import { handleAccount } from '../lib/auth/account-store-pg.ts';
import { requireExistingSession } from '../lib/session.ts';

// Real PostgreSQL engine in WASM; no production connection or AI charges.
test('PM features: migrations, owner isolation, retries, quotas, provider errors, PDF and feedback',async(t)=>{
 const db=new PGlite();
 const q=async(sql:string,args?:unknown[])=>{const r=await db.query(sql,args);return {rows:r.rows as any[],rowCount:r.rows.length || r.affectedRows || 0};};
 (globalThis as any).pgPool={query:q,connect:async()=>({query:q,release(){}})};
 process.env.SESSION_PROOF_SECRET='local-test-only-'.repeat(4);
 process.env.SESSION_PROOF_ENFORCED='true';
 process.env.ASSISTANT_ENABLED='true';process.env.ASSISTANT_DAILY_LIMIT='60';process.env.ASSISTANT_RETENTION_DAYS='30';
 process.env.LLM_BASE_URL='https://example.invalid/v1';process.env.LLM_API_KEY='test';process.env.LLM_MODEL='test';
 for(const name of (await fs.readdir('migrations')).filter(x=>x.endsWith('.sql')).sort()){
  const sql=(await fs.readFile(`migrations/${name}`,'utf8')).replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;','');
  await db.exec(sql);
 }
 await db.exec(await fs.readFile('migrations/013_pm_features.sql','utf8')); // additive migration re-run
 const account=randomUUID(),other=randomUUID(),session=randomUUID(),token='A'.repeat(43),csrf='local-csrf-token';
 for(const id of [account,other])await q("INSERT INTO accounts(id,email,status,verified_at) VALUES($1,$2,'active',now())",[id,`${id}@example.invalid`]);
 await q("INSERT INTO auth_sessions(id,account_id,token_hash,csrf_token,expires_at) VALUES($1,$2,$3,$4,now()+interval '1 day')",[randomUUID(),account,createHash('sha256').update(token).digest('base64url'),csrf]);
 await q("INSERT INTO sessions(id,track_type,account_id) VALUES($1,'explore',$2)",[session,account]);
 await q('INSERT INTO profiles(session_id,school_grade) VALUES($1,9)',[session]);
 const profession=loadRuntimeCatalog().catalog.professions[0].profession_id;
 const requestId=randomUUID();
 const cookie=`vector_auth_session=${token}; vector_csrf=${csrf}; ${sessionProofCookieName(session)}=${issueSessionProof(session)}`;
 const req=(body:any,opts:{cookie?:string;csrf?:string;url?:string;method?:string}={})=>new NextRequest(opts.url??'http://localhost/api/profession-assistant/message',{method:opts.method??'POST',headers:{cookie:opts.cookie??cookie,'x-csrf-token':opts.csrf??csrf,'x-session-id':session,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const authOnlyCookie=`vector_auth_session=${token}; vector_csrf=${csrf}`;
 const restored=await requireExistingSession(req(undefined,{method:'GET',cookie:authOnlyCookie}));
 assert.ok(!('error' in restored),'a second browser needs only the account login');
 const proofOnlyCookie=`${sessionProofCookieName(session)}=${issueSessionProof(session)}`;
 const denied=await requireExistingSession(req(undefined,{method:'GET',cookie:proofOnlyCookie}));
 assert.ok('error' in denied);assert.equal(denied.error?.status,403);
 await q("UPDATE sessions SET expires_at=now()-interval '1 day' WHERE id=$1",[session]);
 const expiredAnonymous=await requireExistingSession(req(undefined,{method:'GET',cookie:authOnlyCookie}));
 assert.ok(!('error' in expiredAnonymous),'account access survives anonymous expiry');
 await q('UPDATE sessions SET expires_at=NULL WHERE id=$1',[session]);
 for(let i=0;i<6;i++){
  const attempt=await handleAccount('login',new NextRequest('http://localhost/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'budget@example.invalid',password:'incorrect-password'})}));
  assert.equal(attempt.status,i<5?401:429,'separate API objects share a database budget');
 }
 assert.equal((await q("SELECT * FROM request_budgets WHERE key LIKE 'auth:%'")).rowCount,1);

 const body={profession_id:profession,session_id:session,request_id:requestId,question:'Какие навыки нужны?'};
 let calls=0;
 const original=OpenAICompatibleClient.prototype.chat;
 OpenAICompatibleClient.prototype.chat=async(messages)=>{
  if(messages[0].content.startsWith('Ты отдельный проверяющий'))return {text:JSON.stringify({relevant:true,grounded:true,age_appropriate:true,safe:true,responsive:true}),latencyMs:1};
  calls++;
  const input=JSON.parse(messages[1].content);
  assert.deepEqual(input.history,[
   {question:'Вопрос 2',answer:'Ответ 2'},
   {question:'Вопрос 3',answer:'Ответ 3'},
   {question:'Вопрос 4',answer:'Ответ 4'},
  ],'the model receives only the last three exchanges in chronological order');
  const evidence=input.evidence.find((item:any)=>item.topic==='profession');
  assert.ok(evidence?.record);
  const sentence=evidence.record.split(/(?<=[.!?])\s+/u)[0];
  return {text:JSON.stringify({profession_id:profession,status:'success',answer:sentence,source_refs:[evidence.ref]}),latencyMs:1};
 };
 try{
  const support=await assistantPost(req({...body,question:'Меня бьют дома, мне страшно'},{cookie:''}));assert.equal(support.status,200);assert.equal((await support.json()).status,'safety_support');
  assert.equal((await q('SELECT * FROM assistant_messages')).rowCount,0,'safety disclosure is not stored');
  assert.equal((await q('SELECT * FROM assistant_metric_buckets')).rowCount,0,'safety branch has no durable event');
  assert.equal(calls,0,'safety does not call provider');
  assert.equal((await assistantPost(req(body,{cookie:''}))).status,401);
  assert.equal((await assistantPost(req(body,{csrf:'wrong'}))).status,403);
  const foreign=randomUUID();await q("INSERT INTO sessions(id,track_type,account_id) VALUES($1,'explore',$2)",[foreign,other]);await q('INSERT INTO profiles(session_id,school_grade) VALUES($1,9)',[foreign]);
  assert.equal((await assistantPost(req({...body,session_id:foreign}))).status,404);
  assert.equal((await assistantPost(req({...body,profession_id:'prof_9999'}))).status,404);
  await q('UPDATE profiles SET school_grade=5 WHERE session_id=$1',[session]);
  assert.equal((await assistantPost(req(body))).status,403);
  assert.equal(calls,0,'grade restriction must run before provider');
  await q('UPDATE profiles SET school_grade=9 WHERE session_id=$1',[session]);
  // The restricted release scope uses the authenticated account, not a caller header.
  const scopeKeys=['ASSISTANT_ACCESS_SCOPE','ASSISTANT_DEMO_ACCOUNT_IDS','ASSISTANT_OOD_MODE','ASSISTANT_EXTERNAL_SEARCH','ASSISTANT_GUARD_APPROVED'] as const;
  const oldScope=Object.fromEntries(scopeKeys.map(k=>[k,process.env[k]]));
  const quotaDemo=req(undefined,{method:'GET',url:`http://localhost/api/profession-assistant/conversations?profession_id=${profession}`});
  try {
   Object.assign(process.env,{ASSISTANT_ACCESS_SCOPE:'demo',ASSISTANT_DEMO_ACCOUNT_IDS:other,ASSISTANT_OOD_MODE:'rules',ASSISTANT_EXTERNAL_SEARCH:'false',ASSISTANT_GUARD_APPROVED:'true'});
   assert.equal((await assistantHistory(quotaDemo)).status,503);
   assert.equal((await assistantPost(req(body))).status,503);
   process.env.ASSISTANT_DEMO_ACCOUNT_IDS=account;
   assert.equal((await assistantHistory(quotaDemo)).status,200);
   process.env.ASSISTANT_GUARD_APPROVED='false';
   assert.equal((await assistantPost(req(body))).status,503);
   assert.equal(calls,0);
  } finally {for(const k of scopeKeys){if(oldScope[k]===undefined)delete process.env[k];else process.env[k]=oldScope[k];}}
  await q('INSERT INTO assistant_conversations(id,account_id,profession_id,session_id) VALUES($1,$2,$3,$4)',[requestId,account,profession,session]);
  const expiredId=randomUUID();
  await q("INSERT INTO assistant_messages(conversation_id,request_id,question,answer,status,created_at) VALUES($1,$2,'expired synthetic','expired synthetic','success',now()-interval '31 days')",[requestId,expiredId]);
  const expiredReplay=await assistantPost(req({...body,conversation_id:requestId,request_id:expiredId,question:'expired synthetic'}));
  assert.equal(expiredReplay.status,410);
  const oldHistory=await assistantHistory(req(undefined,{method:'GET',url:`http://localhost/api/profession-assistant/conversations?conversation_id=${requestId}`}));
  assert.equal(oldHistory.status,200);assert.deepEqual((await oldHistory.json()).data,[]);
  await q('DELETE FROM assistant_messages WHERE request_id=$1',[expiredId]);
  for (let turn=1;turn<=4;turn++) {
   await q(`INSERT INTO assistant_messages(conversation_id,request_id,question,answer,status,created_at)
    VALUES($1,$2,$3,$4,'success',now()-(5-$5::int)*interval '1 minute')`,[requestId,randomUUID(),`Вопрос ${turn}`,`Ответ ${turn}`,turn]);
  }
  const response=await assistantPost(req(body));assert.equal(response.status,200);const answer=await response.json();assert.equal(answer.conversation_id,requestId);assert.equal(answer.sources[0].id,profession);
  assert.equal((await assistantPost(req(body))).status,200);assert.equal(calls,1,'retry must not call provider');
  const metricRows=await q("SELECT metric,value FROM assistant_metric_buckets WHERE metric='assistant.guard.approved'");assert.equal(Number(metricRows.rows[0].value),1);
  assert.equal((await assistantPost(req({...body,question:'Другая работа?'}))).status,409);
  assert.equal((await assistantPost(req({...body,conversation_id:requestId,profession_id:loadRuntimeCatalog().catalog.professions[1].profession_id}))).status,404);
  await q("INSERT INTO assistant_request_leases(owner_key,request_id,expires_at) VALUES($1,$2,now()+interval '1 minute')",[`account:${account}`,randomUUID()]);
  assert.equal((await assistantPost(req({...body,request_id:randomUUID()}))).status,429);await q('DELETE FROM assistant_request_leases');
  const ood=await assistantPost(req({...body,request_id:randomUUID(),question:'Напиши сочинение за меня'}));assert.equal((await ood.json()).status,'out_of_domain');assert.equal(calls,1);
  const insufficient=await assistantPost(req({...body,request_id:randomUUID(),question:'Какая зарплата сегодня?'}));assert.equal((await insufficient.json()).status,'insufficient_data');assert.equal(calls,1);
  process.env.ASSISTANT_EXTERNAL_SEARCH='true';
  process.env.ASSISTANT_SEARCH_API_KEY='test-search';
  process.env.ASSISTANT_SEARCH_ALLOWED_HOSTS='official.invalid';
  let searches=0;
  const searchMock=t.mock.method(globalThis,'fetch',async(input)=>{
   searches++;
   assert.equal(new URL(String(input)).hostname,'api.search.brave.com');
   return Response.json({web:{results:[{url:'https://official.invalid/market',title:'Зарплата инженера-механика',description:'Статистика оплаты труда инженера-механика.',page_age:'2026-10-01'}]}});
  });
  try {
   OpenAICompatibleClient.prototype.chat=async()=>({text:JSON.stringify({profession_id:profession,status:'success',answer:'',source_refs:['E1']}),latencyMs:1});
   const searchBody={...body,request_id:randomUUID(),question:'Какая зарплата сегодня?'};
   const searchResponse=await assistantPost(req(searchBody));assert.equal(searchResponse.status,200);
   const found=await searchResponse.json();assert.equal(found.source_type,'external');assert.equal(found.sources[0].url,'https://official.invalid/market');
   const replay=await assistantPost(req(searchBody));assert.equal(replay.status,200);
   assert.equal((await replay.json()).source_type,'external');assert.equal(searches,1);
  } finally {
   searchMock.mock.restore();
   delete process.env.ASSISTANT_EXTERNAL_SEARCH;
   delete process.env.ASSISTANT_SEARCH_API_KEY;
   delete process.env.ASSISTANT_SEARCH_ALLOWED_HOSTS;
  }
  OpenAICompatibleClient.prototype.chat=async()=>{throw new Error('provider down');};
  assert.equal((await assistantPost(req({...body,request_id:randomUUID()}))).status,502);
  assert.equal((await q('SELECT * FROM assistant_request_leases')).rowCount,0);
  assert.equal((await q('SELECT used FROM assistant_profession_usage WHERE session_id=$1 AND profession_id=$2',[session,profession])).rows[0].used,4,'provider failure refunded; OOD counts');
  const quotaRequest=req(undefined,{method:'GET',url:`http://localhost/api/profession-assistant/conversations?profession_id=${profession}`});
  const quotaResponse=await assistantHistory(quotaRequest);assert.equal(quotaResponse.status,200);
  assert.deepEqual((await quotaResponse.json()).quota,{profession_limit:15,profession_remaining:11,daily_limit:60,daily_remaining:56});
  // Crash fixture: a charged reservation survives process death, with no message.
  const day=String((await q("SELECT (now() AT TIME ZONE 'UTC')::date::text AS day")).rows[0].day);
  await q('UPDATE assistant_profession_usage SET used=used+1 WHERE session_id=$1 AND profession_id=$2',[session,profession]);
  await q('UPDATE assistant_account_profession_usage SET used=used+1 WHERE account_id=$1 AND profession_id=$2',[account,profession]);
  await q('UPDATE assistant_daily_usage SET used=used+1 WHERE account_id=$1 AND day=$2',[account,day]);
  await q("INSERT INTO assistant_request_leases(owner_key,request_id,expires_at,session_id,profession_id,account_id,quota_day) VALUES($1,$2,now()-interval '1 second',$3,$4,$5,$6)",["account:"+account,randomUUID(),session,profession,account,day]);
  for(let i=0;i<2;i++){
   const recovered=await assistantHistory(quotaRequest);assert.equal(recovered.status,200);
   assert.deepEqual((await recovered.json()).quota,{profession_limit:15,profession_remaining:11,daily_limit:60,daily_remaining:56});
  }
  assert.equal((await q('SELECT * FROM assistant_request_leases')).rowCount,0,'abandoned reservation refunded exactly once');
  await q('DELETE FROM request_budgets WHERE key=$1',[`assistant:minute:account:${account}`]);
  await q('UPDATE assistant_account_profession_usage SET used=15 WHERE account_id=$1 AND profession_id=$2',[account,profession]);
  const newSession=randomUUID();await q("INSERT INTO sessions(id,track_type,account_id) VALUES($1,'explore',$2)",[newSession,account]);await q('INSERT INTO profiles(session_id,school_grade) VALUES($1,9)',[newSession]);
  const newSessionResponse=await assistantPost(req({...body,session_id:newSession,request_id:randomUUID()}));assert.equal(newSessionResponse.status,429);
  assert.equal((await newSessionResponse.json()).error,'assistant_profession_limit');
  await q('UPDATE assistant_profession_usage SET used=15 WHERE session_id=$1 AND profession_id=$2',[session,profession]);
  assert.equal((await assistantPost(req({...body,request_id:randomUUID()}))).status,429);
  const secondProfession=loadRuntimeCatalog().catalog.professions[1].profession_id;
  await q('UPDATE assistant_daily_usage SET used=60 WHERE account_id=$1',[account]);
  await q('DELETE FROM request_budgets WHERE key=$1',[`assistant:minute:${`account:${account}`}`]);
  const dailyDenied=await assistantPost(req({...body,profession_id:secondProfession,request_id:randomUUID()}));assert.equal(dailyDenied.status,429);assert.equal((await dailyDenied.json()).error,'assistant_daily_limit');assert.ok(Number(dailyDenied.headers.get('Retry-After'))>0);
  assert.equal((await q('SELECT used FROM assistant_profession_usage WHERE session_id=$1 AND profession_id=$2',[session,secondProfession])).rowCount,0,'daily rejection rolls back the reserved profession quota');
  const anon=randomUUID();await q("INSERT INTO sessions(id,track_type) VALUES($1,'explore')",[anon]);await q('INSERT INTO profiles(session_id,school_grade) VALUES($1,9)',[anon]);
  const anonCookie=`${sessionProofCookieName(anon)}=${issueSessionProof(anon)}`;
  const anonReq=(requestId:string)=>new NextRequest('http://localhost/api/profession-assistant/message',{method:'POST',headers:{cookie:anonCookie,'x-session-id':anon,'content-type':'application/json'},body:JSON.stringify({...body,session_id:anon,request_id:requestId,question:'Напиши сочинение за меня'})});
  const anonId=randomUUID();assert.equal((await assistantPost(anonReq(anonId))).status,200);
  assert.equal((await assistantPost(anonReq(anonId))).status,200);
  assert.equal((await assistantPost(anonReq(randomUUID()))).status,200);
  assert.equal((await assistantPost(anonReq(randomUUID()))).status,200);
  assert.equal((await assistantPost(anonReq(randomUUID()))).status,429);
  const readAnon=new NextRequest(`http://localhost/api/profession-assistant/conversations?conversation_id=${anonId}`,{headers:{cookie:anonCookie,'x-session-id':anon}});
  assert.equal((await assistantHistory(readAnon)).status,200);
  assert.equal((await assistantHistory(req(undefined,{method:'GET',url:`http://localhost/api/profession-assistant/conversations?conversation_id=${anonId}`}))).status,404);
  const anon2=randomUUID();await q("INSERT INTO sessions(id,track_type) VALUES($1,'explore')",[anon2]);await q('INSERT INTO profiles(session_id,school_grade) VALUES($1,9)',[anon2]);
  const anon2Cookie=`${sessionProofCookieName(anon2)}=${issueSessionProof(anon2)}`;
  const clarification=()=>assistantPost(new NextRequest('http://localhost/api/profession-assistant/message',{method:'POST',headers:{cookie:anon2Cookie,'x-session-id':anon2,'content-type':'application/json'},body:JSON.stringify({...body,session_id:anon2,request_id:randomUUID(),question:'А где?'})}));
  for(let i=0;i<4;i++){const result=await clarification();assert.equal(result.status,200);assert.equal((await result.json()).status,'needs_clarification');}
  assert.equal((await clarification()).status,429,'only one free clarification per day');
  await q('DELETE FROM sessions WHERE id=$1',[anon2]);
  await q('DELETE FROM sessions WHERE id=$1',[anon]);
  const history=await assistantHistory(req(undefined,{method:'GET',url:`http://localhost/api/profession-assistant/conversations?conversation_id=${requestId}`}));assert.equal(history.status,200);assert.equal((await history.json()).data.length,5);
  const routeInput=educationRouteSchema.parse({professionKey:profession,completed:[0,2],saved:[],version:null});
  const route=await saveEducationRoute(q,session,routeInput);assert.equal(route.status,201);assert.ok(route.route?.route_id);
  const pdfResponse=await pdf(req(undefined,{method:'GET',url:`http://localhost/api/route/export/pdf?route_id=${route.route!.route_id}`}));assert.equal(pdfResponse.status,200);const bytes=await pdfResponse.arrayBuffer();assert.equal((await PDFDocument.load(bytes)).getPageCount(),1);
  const badRoute=randomUUID();assert.equal((await pdf(req(undefined,{method:'GET',url:`http://localhost/api/route/export/pdf?route_id=${badRoute}`}))).status,404);
  assert.equal((await pdf(req(undefined,{method:'GET',url:`http://localhost/api/route/export/pdf?route_id=${route.route!.route_id}&version=999`}))).status,409);
  assert.equal((await pdf(req(undefined,{method:'GET',url:`http://localhost/api/route/export/pdf?route_id=${route.route!.route_id}&version=abc`}))).status,400);
  const fb={request_id:randomUUID(),route_id:route.route!.route_id,clarity:5,recommendations:4,navigation:3,usefulness:5,comment:'Тестовый отзыв без персональных данных'};
  assert.equal((await feedback(req(fb))).status,201);assert.equal((await feedback(req(fb))).status,200);assert.equal((await q('SELECT * FROM feedback')).rowCount,1);
  assert.equal((await feedback(req({...fb,request_id:randomUUID(),clarity:6}))).status,422);
  assert.equal((await feedback(req({...fb,request_id:randomUUID(),route_id:badRoute}))).status,404);
  await q('DELETE FROM accounts WHERE id=$1',[account]);assert.equal((await q('SELECT * FROM assistant_conversations')).rowCount,0);assert.equal((await q('SELECT * FROM assistant_messages')).rowCount,0);
 }finally{OpenAICompatibleClient.prototype.chat=original;delete (globalThis as any).pgPool;await db.close();}
});

test('freeze validator rejects duplicated coverage and wrong model even if counts match',()=>{
 const runtime=loadRuntimeCatalog();
 const index=buildFreezeIndex({catalog:runtime.catalog,origin:runtime.origin,model:'EmbeddingsGigaR',dimensions:2560,vectorSource:'provider',vectors:runtime.catalog.chunks.map(()=>Array.from({length:2560},(_,i)=>i===0?1:0))});
 assert.deepEqual(validateFreezeEmbeddingIndex(index,runtime.catalog),[]);
 index.entries[1]=index.entries[0];assert.ok(validateFreezeEmbeddingIndex(index,runtime.catalog).includes('duplicate chunks'));
 index.embedding_model='other';assert.ok(validateFreezeEmbeddingIndex(index,runtime.catalog).includes('embedding model'));
});

test('Cyrillic PDF paginates long routes and preserves link annotations',async()=>{
 const bytes=await renderRoutePdf(Array.from({length:80},(_,i)=>({text:`Шаг ${i+1}. Выбранная профессия — инженер. Сохранённый маршрут школьника.`,url:'https://example.org/program'})));
 const doc=await PDFDocument.load(bytes);assert.ok(doc.getPageCount()>1);
 assert.ok(doc.getPages()[0].node.Annots()?.size());
});
