import { NextRequest, NextResponse } from "next/server";
import { readJsonBody } from "./read-json-body";
import { pool, query } from "./db";
import { ownsAnonymousSession, sessionProofCookieName } from "./session-proof";
import { requireAccount } from "./auth/require-account";
import { handleError, jsonError } from "./http";
import { consumeLimit, CapacityError } from "./request-limits";
import { logEvent, countMetric, observeDuration, collectAssistantMetrics } from "./observe";
import { persistAssistantMetrics } from "./assistant-monitor";
import { recoverExpiredAssistantLeases } from "./assistant-lease-recovery";
import { readAssistantRetentionDays } from "./assistant-retention";
import { assistantAccessAllowed, assistantAccessBlock } from "./assistant-access";
import { safetyConcern, SAFETY_SUPPORT } from "./assistant-safety";
import { loadRuntimeCatalog } from "./runtime-catalog";
import { OpenAICompatibleClient } from "./ai/llm/openaiCompatible";
import { classifyAssistant } from "./assistant-ai";
import { ASSISTANT_HISTORY_TURNS, assistantInput, positiveSetting, sourceType } from "./assistant-policy";
import { answerProfessionQuestion } from "./assistant-workshop";
import { configuredAssistantSearch } from "./assistant-search";


export async function assistantPost(request: NextRequest) {
 try {
  const {result,metrics}=await collectAssistantMetrics(()=>assistantPostCore(request));
  // Do not write to DB for unauthenticated/invalid requests or disclosures.
  const response=result??jsonError("assistant_internal_error",500);
  if(metrics["assistant.request.owned"]) {
   metrics["assistant.http."+response.status]=1;
   await persistAssistantMetrics(metrics).catch(()=>logEvent("assistant_metrics_write_failed",{}));
  }
  return response;
 } catch(error) {return handleError(error);}
}

async function assistantPostCore(request:NextRequest) {
 let lease: { ownerKey:string; requestId:string; sessionId:string; professionId:string; accountId:string|null; day:string; nonce:string } | undefined;
 let charged=false;
 const started=Date.now();
 try {
  const body = assistantInput.parse(await readJsonBody(request));
  // Static support is intentionally independent of account, quota, DB and provider.
  // Never create a conversation or persist the disclosure on this path.
  if(safetyConcern(body.question)) {
   countMetric("assistant.safety.support");
   logEvent("assistant_safety_support",{});
   return NextResponse.json({conversation_id:body.request_id,status:"safety_support",answer:SAFETY_SUPPORT,sources:[],source_type:"internal"},{headers:{"Cache-Control":"no-store"}});
  }
  const auth = request.cookies.get("vector_auth_session")?.value ? await requireAccount(request, true) : null;
  if (auth && "error" in auth) return auth.error;
  const accountId=auth?.accountId ?? null;
  if (!accountId && !request.headers.get('x-session-id')) return jsonError("not_authenticated",401);
  const accessBlock = process.env.ASSISTANT_ENABLED !== "true" ? "feature_disabled" : assistantAccessBlock(accountId);
  if (accessBlock) { logEvent("assistant_access_blocked", {reason:accessBlock,operation:"message"}); return jsonError("assistant_not_enabled",503); }
  const retention = readAssistantRetentionDays(process.env.ASSISTANT_RETENTION_DAYS);
  if (retention === null) { logEvent("assistant_access_blocked",{reason:"retention_not_configured",operation:"message"}); return jsonError("assistant_policy_not_configured",503); }
  if (!accountId && !ownsAnonymousSession(body.session_id,request.cookies.get(sessionProofCookieName(body.session_id))?.value)) return jsonError("not_authenticated",401);
  if (!accountId && request.headers.get('x-session-id')!==body.session_id) return jsonError("session_mismatch",403);
  const proofOwned=ownsAnonymousSession(body.session_id,request.cookies.get(sessionProofCookieName(body.session_id))?.value);
  const ownerKey=accountId ? `account:${accountId}` : `session:${body.session_id}`;
  const owned = await query(`SELECT p.school_grade FROM sessions s JOIN profiles p ON p.session_id=s.id
    WHERE s.id=$1 AND (s.account_id=$2::uuid OR (s.account_id IS NULL AND $3)) AND (s.account_id IS NOT NULL OR s.expires_at IS NULL OR s.expires_at>now())`,[body.session_id,accountId,proofOwned]);
  const grade = owned.rows[0]?.school_grade;
  if (!Number.isInteger(grade) || grade<1 || grade>11) return jsonError("profile_not_found",404);
  if (grade < 6) return jsonError("assistant_age_restricted", 403);
  if(!body.profession_id.startsWith('prof_')) {
   const mapped=await query('SELECT graph_profession_id FROM professions WHERE id=$1',[body.profession_id]);
   if(!mapped.rows[0]?.graph_profession_id)return jsonError('profession_not_found',404);
   body.profession_id=String(mapped.rows[0].graph_profession_id);
  }
  const catalog = loadRuntimeCatalog().catalog;
  const profession = catalog.professions.find(p=>p.profession_id===body.profession_id);
  if (!profession) return jsonError("profession_not_found",404);
  countMetric("assistant.request.owned");
  const conversationId = body.conversation_id ?? body.request_id;
  {
   const found = await query("SELECT id FROM assistant_conversations WHERE id=$1 AND account_id IS NOT DISTINCT FROM $2::uuid AND profession_id=$3 AND ($2::uuid IS NOT NULL OR session_id=$4)",[conversationId,accountId,body.profession_id,body.session_id]);
   if (!found.rowCount && body.conversation_id) return jsonError("conversation_not_found",404);
   const collision = await query("SELECT id FROM assistant_conversations WHERE id=$1",[conversationId]);
   if(collision.rowCount && !found.rowCount) return jsonError("conversation_not_found",404);
   const previous = await query("SELECT question,answer,sources,status,created_at > now()-($3::int*interval '1 day') AS retained FROM assistant_messages WHERE conversation_id=$1 AND request_id=$2",[conversationId,body.request_id,retention]);
   if (previous.rowCount) {
    const {retained, ...saved}=previous.rows[0];
    if (!retained) return jsonError("conversation_expired",410);
    if (saved.question !== body.question) return jsonError("request_id_conflict",409);
    return NextResponse.json({conversation_id:conversationId,...saved,source_type:sourceType(saved.sources),replayed:true});
   }
  }
  await consumeLimit(query,`assistant:minute:${ownerKey}`,60,6);
  // Aggregate anonymous traffic independently of a school NAT; session creation has its own global/IP budgets.
  if(!accountId) await consumeLimit(query,"assistant:anonymous:global",60,600);
  const daily = positiveSetting(process.env,"ASSISTANT_DAILY_LIMIT",60,60);
  const concurrent = positiveSetting(process.env,"ASSISTANT_MAX_CONCURRENT",5,20);
  const client=await pool.connect();
  try {
   await client.query("BEGIN");
   await client.query("SELECT pg_advisory_xact_lock(714113,1)");
   const lockedOwner=await client.query("SELECT id FROM assistant_conversations WHERE id=$1 AND account_id IS NOT DISTINCT FROM $2::uuid AND profession_id=$3 AND ($2::uuid IS NOT NULL OR session_id=$4)",[conversationId,accountId,body.profession_id,body.session_id]);
   const existingId=await client.query("SELECT id FROM assistant_conversations WHERE id=$1",[conversationId]);
   if((existingId.rowCount || body.conversation_id) && !lockedOwner.rowCount) {
    await client.query("ROLLBACK");
    return jsonError("conversation_not_found",404);
   }
   const replay=await client.query("SELECT question,answer,sources,status,created_at > now()-($3::int*interval '1 day') AS retained FROM assistant_messages WHERE conversation_id=$1 AND request_id=$2",[conversationId,body.request_id,retention]);
   if(replay.rowCount) {
    await client.query('COMMIT');
    const {retained,...saved}=replay.rows[0];
    if(!retained)return jsonError('conversation_expired',410);
    if(saved.question!==body.question)return jsonError('request_id_conflict',409);
    return NextResponse.json({conversation_id:conversationId,...saved,source_type:sourceType(saved.sources),replayed:true});
   }
   const recovered=await recoverExpiredAssistantLeases((sql,args)=>client.query(sql,args));
   if(recovered.refunded||recovered.legacy)logEvent("assistant_lease_recovery",recovered);
   const active=await client.query("SELECT count(*)::int AS count, bool_or(owner_key=$1) AS owned FROM assistant_request_leases",[ownerKey]);
   if(active.rows[0].count>=concurrent || active.rows[0].owned) throw new CapacityError(10);
   const q = (sql:string,args?:unknown[])=>client.query(sql,args);
   const usage=await q(`INSERT INTO assistant_profession_usage(session_id,profession_id,used) VALUES($1,$2,1)
    ON CONFLICT(session_id,profession_id) DO UPDATE SET used=assistant_profession_usage.used+1 WHERE assistant_profession_usage.used<$3 RETURNING used`,[body.session_id,body.profession_id,accountId?15:3]);
   if(!usage.rowCount) { countMetric("assistant.quota.profession");await client.query("ROLLBACK"); return jsonError("assistant_profession_limit",429); }
   const day=String((await q("SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date::text AS day")).rows[0].day);
   if(accountId) {
    const accountUsage=await q(`INSERT INTO assistant_account_profession_usage(account_id,profession_id,used) VALUES($1,$2,1)
     ON CONFLICT(account_id,profession_id) DO UPDATE SET used=assistant_account_profession_usage.used+1 WHERE assistant_account_profession_usage.used<15 RETURNING used`,[accountId,body.profession_id]);
    if(!accountUsage.rowCount) { countMetric("assistant.quota.profession");await client.query("ROLLBACK"); return jsonError("assistant_profession_limit",429); }
    const dailyUsage=await q(`INSERT INTO assistant_daily_usage(account_id,day,used) VALUES($1,$2,1)
     ON CONFLICT(account_id,day) DO UPDATE SET used=assistant_daily_usage.used+1 WHERE assistant_daily_usage.used<$3 RETURNING used`,[accountId,day,daily]);
    if(!dailyUsage.rowCount) {
     countMetric("assistant.quota.daily");
     const next=await q("SELECT GREATEST(1,ceil(extract(epoch FROM (((date_trunc('day',now() AT TIME ZONE 'UTC')+interval '1 day') AT TIME ZONE 'UTC')-now()))))::int AS seconds");
     await client.query("ROLLBACK");
     return NextResponse.json({error:"assistant_daily_limit"},{status:429,headers:{"Retry-After":String(next.rows[0].seconds)}});
    }
   }
   const reserved=await client.query("INSERT INTO assistant_request_leases(owner_key,request_id,expires_at,session_id,profession_id,account_id,quota_day) VALUES($1,$2,now()+interval '60 seconds',$3,$4,$5,$6) RETURNING lease_nonce",[ownerKey,body.request_id,body.session_id,body.profession_id,accountId,day]);
   if(!body.conversation_id) await client.query("INSERT INTO assistant_conversations(id,account_id,profession_id,session_id) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING",[conversationId,accountId,body.profession_id,body.session_id]);
   await client.query("COMMIT");
   lease={ownerKey,requestId:body.request_id,sessionId:body.session_id,professionId:body.profession_id,accountId,day,nonce:String(reserved.rows[0].lease_nonce)};
  } catch(error) {await client.query("ROLLBACK");throw error;} finally {client.release();}
  const history=await query(`SELECT question,answer FROM assistant_messages WHERE conversation_id=$1
   AND status IN ('success','insufficient_data') AND created_at>now()-($2*interval '1 day') ORDER BY created_at DESC,id DESC LIMIT $3`,[conversationId,retention,ASSISTANT_HISTORY_TURNS]);
  const turns = history.rows.reverse().map(({ question, answer }) => ({ question: String(question), answer: String(answer) }));
  const classification = await classifyAssistant({question: body.question, profession_id: body.profession_id, grade, history: turns, professionName: profession.name, ownerKey});
  let response;
  try {
   response = await answerProfessionQuestion({
    profession, catalog, grade, question: body.question, history: turns, classification,
    reviewModelAnswer: true,
    enableAn04Demo: process.env.ASSISTANT_AN04_DEMO === "true",
    getClient: () => new OpenAICompatibleClient(), search: configuredAssistantSearch(),
   });
  } catch {
   countMetric("assistant.generation_or_guard_error");
   return jsonError("assistant_provider_unavailable", 502);
  }
  const { status, answer, sources } = response;
  const finalClient=await pool.connect();
  try {
   await finalClient.query("BEGIN");
   const fence=await finalClient.query("SELECT owner_key FROM assistant_request_leases WHERE owner_key=$1 AND request_id=$2 AND lease_nonce=$3 AND expires_at>now() FOR UPDATE",[ownerKey,body.request_id,lease!.nonce]);
   if(!fence.rowCount) { await finalClient.query("ROLLBACK"); return jsonError("assistant_request_expired",503); }
   await finalClient.query("INSERT INTO assistant_messages(conversation_id,request_id,question,answer,sources,status) VALUES($1,$2,$3,$4,$5::jsonb,$6)",[conversationId,body.request_id,body.question,answer,JSON.stringify(sources),status]);
   await finalClient.query("UPDATE assistant_conversations SET updated_at=now() WHERE id=$1",[conversationId]);
   if(status==='needs_clarification') {
    const free=await finalClient.query(`INSERT INTO request_budgets(key,window_start,used)
     VALUES($1,date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',1)
     ON CONFLICT(key) DO UPDATE SET window_start=EXCLUDED.window_start,used=1
     WHERE request_budgets.window_start<>EXCLUDED.window_start RETURNING used`,[`assistant:clarify:${ownerKey}:${body.profession_id}`]);
    if(free.rowCount) {
     await finalClient.query('UPDATE assistant_profession_usage SET used=GREATEST(used-1,0) WHERE session_id=$1 AND profession_id=$2',[body.session_id,body.profession_id]);
     if(accountId) {
      await finalClient.query('UPDATE assistant_account_profession_usage SET used=GREATEST(used-1,0) WHERE account_id=$1 AND profession_id=$2',[accountId,body.profession_id]);
      await finalClient.query('UPDATE assistant_daily_usage SET used=GREATEST(used-1,0) WHERE account_id=$1 AND day=$2',[accountId,lease!.day]);
     }
    }
   }
   await finalClient.query("DELETE FROM assistant_request_leases WHERE owner_key=$1 AND request_id=$2 AND lease_nonce=$3",[ownerKey,body.request_id,lease!.nonce]);
   await finalClient.query("COMMIT");
   charged=true;lease=undefined;
  } catch(error) {await finalClient.query("ROLLBACK");throw error;} finally {finalClient.release();}
  countMetric("assistant.status."+status);
  logEvent("assistant_completed",{status});
  return NextResponse.json({conversation_id:conversationId,status,answer,sources,source_type:sourceType(sources)});
 } catch(error) {if(error instanceof SyntaxError) return jsonError("invalid_json",400); return handleError(error);}
 finally {observeDuration("assistant.total",Date.now()-started);if(lease) {
  const client=await pool.connect();
  try {
   await client.query('BEGIN');
   const current=await client.query("SELECT owner_key FROM assistant_request_leases WHERE owner_key=$1 AND request_id=$2 AND lease_nonce=$3 FOR UPDATE",[lease.ownerKey,lease.requestId,lease.nonce]);
   if(!charged && current.rowCount) {
    await client.query('UPDATE assistant_profession_usage SET used=GREATEST(used-1,0) WHERE session_id=$1 AND profession_id=$2',[lease.sessionId,lease.professionId]);
    if(lease.accountId) await client.query('UPDATE assistant_account_profession_usage SET used=GREATEST(used-1,0) WHERE account_id=$1 AND profession_id=$2',[lease.accountId,lease.professionId]);
    if(lease.accountId) await client.query('UPDATE assistant_daily_usage SET used=GREATEST(used-1,0) WHERE account_id=$1 AND day=$2',[lease.accountId,lease.day]);
   }
   await client.query('DELETE FROM assistant_request_leases WHERE owner_key=$1 AND request_id=$2 AND lease_nonce=$3',[lease.ownerKey,lease.requestId,lease.nonce]);
   await client.query('COMMIT');
  } catch {await client.query('ROLLBACK');} finally {client.release();}
 }}
}

async function assistantQuota(request:NextRequest,accountId:string|null,sessionId:string|null,requested:string) {
 if(!sessionId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId))return jsonError("session_not_found",404);
 const accessBlock=process.env.ASSISTANT_ENABLED!=="true"?"feature_disabled":assistantAccessBlock(accountId)??(readAssistantRetentionDays(process.env.ASSISTANT_RETENTION_DAYS)===null?"retention_not_configured":null);
 if(accessBlock){logEvent("assistant_access_blocked",{reason:accessBlock,operation:"quota"});return jsonError("assistant_policy_not_configured",503);}
 const proof=ownsAnonymousSession(sessionId,request.cookies.get(sessionProofCookieName(sessionId))?.value);
 const owned=await query(`SELECT p.school_grade FROM sessions s JOIN profiles p ON p.session_id=s.id
   WHERE s.id=$1 AND (s.account_id=$2::uuid OR (s.account_id IS NULL AND $3)) AND (s.account_id IS NOT NULL OR s.expires_at IS NULL OR s.expires_at>now())`,[sessionId,accountId,proof]);
 const grade=owned.rows[0]?.school_grade;
 if(!Number.isInteger(grade) || grade<1 || grade>11)return jsonError("profile_not_found",404);
 if(grade<6)return jsonError("assistant_age_restricted",403);
 let professionId=requested;
 if(!/^prof_\d{3,4}$/.test(professionId)) {
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(professionId))return jsonError("profession_not_found",404);
  const mapped=await query("SELECT graph_profession_id FROM professions WHERE id=$1",[professionId]);
  professionId=String(mapped.rows[0]?.graph_profession_id??"");
 }
 if(!loadRuntimeCatalog().catalog.professions.some(p=>p.profession_id===professionId))return jsonError("profession_not_found",404);
 const daily=positiveSetting(process.env,"ASSISTANT_DAILY_LIMIT",60,60);
 await consumeLimit(query,`assistant:read:${accountId?"account:"+accountId:"session:"+sessionId}`,60,240);
 const key=accountId?"account:"+accountId:"session:"+sessionId;
 if((await query("SELECT 1 FROM assistant_request_leases WHERE owner_key=$1 AND expires_at<=now()",[key])).rowCount){
  const client=await pool.connect();
  try{await client.query("BEGIN");await client.query("SELECT pg_advisory_xact_lock(714113,1)");await recoverExpiredAssistantLeases((sql,args)=>client.query(sql,args),key);await client.query("COMMIT");}
  catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
 }
 const usage=await query(`SELECT COALESCE((SELECT used FROM assistant_profession_usage WHERE session_id=$1 AND profession_id=$2),0) AS session_used,
   COALESCE((SELECT used FROM assistant_account_profession_usage WHERE account_id=$3::uuid AND profession_id=$2),0) AS account_used,
   COALESCE((SELECT used FROM assistant_daily_usage WHERE account_id=$3::uuid AND day=(now() AT TIME ZONE 'UTC')::date),0) AS daily_used`,[sessionId,professionId,accountId]);
 const row=usage.rows[0];
 const limit=accountId?15:3;
 return NextResponse.json({quota:{profession_limit:limit,profession_remaining:Math.max(0,limit-Math.max(Number(row.session_used),Number(row.account_used))),
  daily_limit:accountId?daily:null,daily_remaining:accountId?Math.max(0,daily-Number(row.daily_used)):null}},{headers:{"Cache-Control":"no-store"}});
}

export async function assistantHistory(request:NextRequest, remove=false) {
 try {
  const auth=request.cookies.get('vector_auth_session')?.value ? await requireAccount(request,remove) : null;
  if(auth && 'error' in auth)return auth.error;
  const accountId=auth?.accountId??null;
  const sessionId=request.headers.get('x-session-id');
  if(!accountId && (!sessionId || !/^[0-9a-f-]{36}$/i.test(sessionId) || !ownsAnonymousSession(sessionId,request.cookies.get(sessionProofCookieName(sessionId))?.value)))return jsonError('not_authenticated',401);
  if(!accountId) {
   const live=await query('SELECT id FROM sessions WHERE id=$1 AND account_id IS NULL AND (expires_at IS NULL OR expires_at>now())',[sessionId]);
   if(!live.rowCount)return jsonError('session_not_found',404);
  }
  const requestedProfession=request.nextUrl.searchParams.get('profession_id');
  if(!remove && requestedProfession!==null)return await assistantQuota(request,accountId,sessionId,requestedProfession);
  const id=request.nextUrl.searchParams.get('conversation_id');
  if(id && !/^[0-9a-f-]{36}$/i.test(id))return jsonError('invalid_conversation_id',400);
  const ownerSql='account_id IS NOT DISTINCT FROM $2::uuid AND ($2::uuid IS NOT NULL OR session_id=$3)';
  if(remove) {
   if(!id)return jsonError('conversation_id_required',400);
   const result=await query(`DELETE FROM assistant_conversations WHERE id=$1 AND ${ownerSql} RETURNING id`,[id,accountId,sessionId]);
   return result.rowCount?new NextResponse(null,{status:204}):jsonError('conversation_not_found',404);
  }
  if(process.env.ASSISTANT_ACCESS_SCOPE==='demo' && !assistantAccessAllowed(accountId))return jsonError('assistant_not_enabled',503);
  const retention=readAssistantRetentionDays(process.env.ASSISTANT_RETENTION_DAYS);
  if(retention===null)return jsonError('assistant_policy_not_configured',503);
  if(!id) return NextResponse.json({data:(await query("SELECT id,profession_id,created_at,updated_at FROM assistant_conversations WHERE account_id IS NOT DISTINCT FROM $1::uuid AND ($1::uuid IS NOT NULL OR session_id=$2) AND updated_at > now()-($3::int*interval '1 day') ORDER BY updated_at DESC LIMIT 50",[accountId,sessionId,retention])).rows});
  const found=await query(`SELECT id FROM assistant_conversations WHERE id=$1 AND ${ownerSql}`,[id,accountId,sessionId]);
  if(!found.rowCount)return jsonError('conversation_not_found',404);
  return NextResponse.json({data:(await query("SELECT id,question,answer,sources,status,created_at FROM assistant_messages WHERE conversation_id=$1 AND created_at > now()-($2::int*interval '1 day') ORDER BY created_at DESC,id DESC LIMIT 100",[id,retention])).rows.reverse()});
 }catch(error){return handleError(error);}
}
