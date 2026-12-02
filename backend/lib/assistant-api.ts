import { NextRequest, NextResponse } from "next/server";
import { readJsonBody } from "./read-json-body";
import { pool, query } from "./db";
import { ownsAnonymousSession, sessionProofCookieName } from "./session-proof";
import { requireAccount } from "./auth/require-account";
import { handleError, jsonError } from "./http";
import { consumeLimit, CapacityError } from "./request-limits";
import { loadRuntimeCatalog } from "./runtime-catalog";
import { OpenAICompatibleClient } from "./ai/llm/openaiCompatible";
import { classifyAssistant } from "./assistant-ai";
import { ASSISTANT_HISTORY_TURNS, assistantInput, positiveSetting, sourceType } from "./assistant-policy";
import { answerProfessionQuestion } from "./assistant-workshop";
import { configuredAssistantSearch } from "./assistant-search";


export async function assistantPost(request: NextRequest) {
 let lease: { ownerKey:string; requestId:string; sessionId:string; professionId:string; accountId:string|null; day:string } | undefined;
 let charged=false;
 try {
  const auth = request.cookies.get("vector_auth_session")?.value ? await requireAccount(request, true) : null;
  if (auth && "error" in auth) return auth.error;
  const accountId=auth?.accountId ?? null;
  if (!accountId && !request.headers.get('x-session-id')) return jsonError("not_authenticated",401);
  if (process.env.ASSISTANT_ENABLED !== "true") return jsonError("assistant_not_enabled",503);
  const body = assistantInput.parse(await readJsonBody(request));
  if (!accountId && !ownsAnonymousSession(body.session_id,request.cookies.get(sessionProofCookieName(body.session_id))?.value)) return jsonError("not_authenticated",401);
  if (!accountId && request.headers.get('x-session-id')!==body.session_id) return jsonError("session_mismatch",403);
  const proofOwned=ownsAnonymousSession(body.session_id,request.cookies.get(sessionProofCookieName(body.session_id))?.value);
  const ownerKey=accountId ? `account:${accountId}` : `session:${body.session_id}`;
  const owned = await query(`SELECT p.school_grade FROM sessions s JOIN profiles p ON p.session_id=s.id
    WHERE s.id=$1 AND (s.account_id=$2::uuid OR (s.account_id IS NULL AND $3)) AND (s.expires_at IS NULL OR s.expires_at>now())`,[body.session_id,accountId,proofOwned]);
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
  const conversationId = body.conversation_id ?? body.request_id;
  {
   const found = await query("SELECT id FROM assistant_conversations WHERE id=$1 AND account_id IS NOT DISTINCT FROM $2::uuid AND profession_id=$3 AND (session_id=$4 OR session_id IS NULL)",[conversationId,accountId,body.profession_id,body.session_id]);
   if (!found.rowCount && body.conversation_id) return jsonError("conversation_not_found",404);
   const collision = await query("SELECT id FROM assistant_conversations WHERE id=$1",[conversationId]);
   if(collision.rowCount && !found.rowCount) return jsonError("conversation_not_found",404);
   const previous = await query("SELECT question,answer,sources,status FROM assistant_messages WHERE conversation_id=$1 AND request_id=$2",[conversationId,body.request_id]);
   if (previous.rowCount) {
    if (previous.rows[0].question !== body.question) return jsonError("request_id_conflict",409);
    return NextResponse.json({conversation_id:conversationId,...previous.rows[0],source_type:sourceType(previous.rows[0].sources),replayed:true});
   }
  }
  const daily = positiveSetting(process.env,"ASSISTANT_DAILY_LIMIT",60,60);
  const concurrent = positiveSetting(process.env,"ASSISTANT_MAX_CONCURRENT",5,20);
  const retention = positiveSetting(process.env,"ASSISTANT_RETENTION_DAYS",30,365);
  if (!process.env.ASSISTANT_RETENTION_DAYS) return jsonError("assistant_policy_not_configured",503);
  const client=await pool.connect();
  try {
   await client.query("BEGIN");
   await client.query("SELECT pg_advisory_xact_lock(714113,1)");
   const replay=await client.query('SELECT question,answer,sources,status FROM assistant_messages WHERE conversation_id=$1 AND request_id=$2',[conversationId,body.request_id]);
   if(replay.rowCount) {
    await client.query('COMMIT');
    if(replay.rows[0].question!==body.question)return jsonError('request_id_conflict',409);
    return NextResponse.json({conversation_id:conversationId,...replay.rows[0],source_type:sourceType(replay.rows[0].sources),replayed:true});
   }
   await client.query("DELETE FROM assistant_request_leases WHERE expires_at<=now()");
   const active=await client.query("SELECT count(*)::int AS count, bool_or(owner_key=$1) AS owned FROM assistant_request_leases",[ownerKey]);
   if(active.rows[0].count>=concurrent || active.rows[0].owned) throw new CapacityError(10);
   const q = (sql:string,args?:unknown[])=>client.query(sql,args);
   await consumeLimit(q,`assistant:minute:${ownerKey}`,60,6);
   const usage=await q(`INSERT INTO assistant_profession_usage(session_id,profession_id,used) VALUES($1,$2,1)
    ON CONFLICT(session_id,profession_id) DO UPDATE SET used=assistant_profession_usage.used+1 WHERE assistant_profession_usage.used<$3 RETURNING used`,[body.session_id,body.profession_id,accountId?15:3]);
   if(!usage.rowCount) throw new CapacityError(86400);
   const day=String((await q("SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date::text AS day")).rows[0].day);
   if(accountId) {
    const dailyUsage=await q(`INSERT INTO assistant_daily_usage(account_id,day,used) VALUES($1,$2,1)
     ON CONFLICT(account_id,day) DO UPDATE SET used=assistant_daily_usage.used+1 WHERE assistant_daily_usage.used<$3 RETURNING used`,[accountId,day,daily]);
    if(!dailyUsage.rowCount) throw new CapacityError(86400);
   }
   await client.query("INSERT INTO assistant_request_leases(owner_key,request_id,expires_at) VALUES($1,$2,now()+interval '60 seconds')",[ownerKey,body.request_id]);
   if(!body.conversation_id) await client.query("INSERT INTO assistant_conversations(id,account_id,profession_id,session_id) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING",[conversationId,accountId,body.profession_id,body.session_id]);
   await client.query("COMMIT");
   lease={ownerKey,requestId:body.request_id,sessionId:body.session_id,professionId:body.profession_id,accountId,day};
  } catch(error) {await client.query("ROLLBACK");throw error;} finally {client.release();}
  const history=await query(`SELECT question,answer FROM assistant_messages WHERE conversation_id=$1
   AND created_at>now()-($2*interval '1 day') ORDER BY created_at DESC,id DESC LIMIT $3`,[conversationId,retention,ASSISTANT_HISTORY_TURNS]);
  const turns = history.rows.reverse().map(({ question, answer }) => ({ question: String(question), answer: String(answer) }));
  const classification = await classifyAssistant({question: body.question, profession_id: body.profession_id, grade, history: turns}, process.env, fetch, profession.name);
  let response;
  try {
   response = await answerProfessionQuestion({
    profession, catalog, grade, question: body.question, history: turns, classification,
    enableAn04Demo: process.env.ASSISTANT_AN04_DEMO === "true",
    getClient: () => new OpenAICompatibleClient(), search: configuredAssistantSearch(),
   });
  } catch { return jsonError("assistant_provider_unavailable", 502); }
  await query("INSERT INTO assistant_messages(conversation_id,request_id,question,answer,sources,status) VALUES($1,$2,$3,$4,$5::jsonb,$6)",
   [conversationId,body.request_id,body.question,response.answer,JSON.stringify(response.sources),response.status]);
  await query("UPDATE assistant_conversations SET updated_at=now() WHERE id=$1",[conversationId]);
  charged=response.status!=='needs_clarification';
  return NextResponse.json({conversation_id:conversationId,...response});
 } catch(error) {if(error instanceof SyntaxError) return jsonError("invalid_json",400); return handleError(error);}
 finally {if(lease) {
  const client=await pool.connect();
  try {
   await client.query('BEGIN');
   if(!charged) {
    await client.query('UPDATE assistant_profession_usage SET used=GREATEST(used-1,0) WHERE session_id=$1 AND profession_id=$2',[lease.sessionId,lease.professionId]);
    if(lease.accountId) await client.query('UPDATE assistant_daily_usage SET used=GREATEST(used-1,0) WHERE account_id=$1 AND day=$2',[lease.accountId,lease.day]);
   }
   await client.query('DELETE FROM assistant_request_leases WHERE owner_key=$1 AND request_id=$2',[lease.ownerKey,lease.requestId]);
   await client.query('COMMIT');
  } catch {await client.query('ROLLBACK');} finally {client.release();}
 }}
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
  const id=request.nextUrl.searchParams.get('conversation_id');
  if(id && !/^[0-9a-f-]{36}$/i.test(id))return jsonError('invalid_conversation_id',400);
  const ownerSql='account_id IS NOT DISTINCT FROM $2::uuid AND ($2::uuid IS NOT NULL OR session_id=$3)';
  if(remove) {
   if(!id)return jsonError('conversation_id_required',400);
   const result=await query(`DELETE FROM assistant_conversations WHERE id=$1 AND ${ownerSql} RETURNING id`,[id,accountId,sessionId]);
   return result.rowCount?new NextResponse(null,{status:204}):jsonError('conversation_not_found',404);
  }
  if(!id) return NextResponse.json({data:(await query('SELECT id,profession_id,created_at,updated_at FROM assistant_conversations WHERE account_id IS NOT DISTINCT FROM $1::uuid AND ($1::uuid IS NOT NULL OR session_id=$2) ORDER BY updated_at DESC LIMIT 50',[accountId,sessionId])).rows});
  const found=await query(`SELECT id FROM assistant_conversations WHERE id=$1 AND ${ownerSql}`,[id,accountId,sessionId]);
  if(!found.rowCount)return jsonError('conversation_not_found',404);
  return NextResponse.json({data:(await query('SELECT id,question,answer,sources,status,created_at FROM assistant_messages WHERE conversation_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100',[id])).rows.reverse()});
 }catch(error){return handleError(error);}
}
