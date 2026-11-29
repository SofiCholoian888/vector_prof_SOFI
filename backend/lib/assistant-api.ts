import { NextRequest, NextResponse } from "next/server";
import { readJsonBody } from "./read-json-body";
import { pool, query } from "./db";
import { requireAccount } from "./auth/require-account";
import { handleError, jsonError } from "./http";
import { consumeLimit, CapacityError } from "./request-limits";
import { loadRuntimeCatalog } from "./runtime-catalog";
import { OpenAICompatibleClient } from "./ai/llm/openaiCompatible";
import { assistantInput, positiveSetting, sourceType } from "./assistant-policy";
import { configuredAssistantSearch } from "./assistant-search";
import { answerProfessionQuestion } from "./assistant-workshop";

export async function assistantPost(request: NextRequest) {
 let lease: { accountId:string; requestId:string } | undefined;
 try {
  const auth = await requireAccount(request, true);
  if ("error" in auth) return auth.error;
  // Closed until product quotas/retention and model acceptance are configured.
  if (process.env.ASSISTANT_ENABLED !== "true") return jsonError("assistant_not_enabled",503);
  const body = assistantInput.parse(await readJsonBody(request));
  const owned = await query(`SELECT p.school_grade FROM sessions s JOIN profiles p ON p.session_id=s.id
    WHERE s.id=$1 AND s.account_id=$2 AND (s.expires_at IS NULL OR s.expires_at>now())`,[body.session_id,auth.accountId]);
  const grade = owned.rows[0]?.school_grade;
  if (!Number.isInteger(grade) || grade<1 || grade>11) return jsonError("profile_not_found",404);
  const catalog = loadRuntimeCatalog().catalog;
  const profession = catalog.professions.find(p=>p.profession_id===body.profession_id);
  if (!profession) return jsonError("profession_not_found",404);
  const conversationId = body.conversation_id ?? body.request_id;
  {
   const found = await query("SELECT id FROM assistant_conversations WHERE id=$1 AND account_id=$2 AND profession_id=$3",[conversationId,auth.accountId,body.profession_id]);
   if (!found.rowCount && body.conversation_id) return jsonError("conversation_not_found",404);
   const collision = await query("SELECT id FROM assistant_conversations WHERE id=$1",[conversationId]);
   if(collision.rowCount && !found.rowCount) return jsonError("conversation_not_found",404);
   const previous = await query("SELECT question,answer,sources,status FROM assistant_messages WHERE conversation_id=$1 AND request_id=$2",[conversationId,body.request_id]);
   if (previous.rowCount) {
    if (previous.rows[0].question !== body.question) return jsonError("request_id_conflict",409);
    return NextResponse.json({conversation_id:conversationId,...previous.rows[0],source_type:sourceType(previous.rows[0].sources),replayed:true});
   }
  }
  const daily = positiveSetting(process.env,"ASSISTANT_DAILY_LIMIT",30,1000);
  const concurrent = positiveSetting(process.env,"ASSISTANT_MAX_CONCURRENT",5,20);
  const retention = positiveSetting(process.env,"ASSISTANT_RETENTION_DAYS",30,365);
  if (!process.env.ASSISTANT_DAILY_LIMIT || !process.env.ASSISTANT_RETENTION_DAYS) return jsonError("assistant_policy_not_configured",503);
  const client=await pool.connect();
  try {
   await client.query("BEGIN");
   await client.query("SELECT pg_advisory_xact_lock(714113,1)");
   await client.query("DELETE FROM assistant_leases WHERE expires_at<=now()");
   const active=await client.query("SELECT count(*)::int AS count, bool_or(account_id=$1) AS owned FROM assistant_leases",[auth.accountId]);
   if(active.rows[0].count>=concurrent || active.rows[0].owned) throw new CapacityError(10);
   const q = (sql:string,args?:unknown[])=>client.query(sql,args);
   await consumeLimit(q,`assistant:minute:${auth.accountId}`,60,6);
   await consumeLimit(q,`assistant:day:${auth.accountId}`,86400,daily);
   await client.query("INSERT INTO assistant_leases(account_id,request_id,expires_at) VALUES($1,$2,now()+interval '60 seconds')",[auth.accountId,body.request_id]);
   if(!body.conversation_id) await client.query("INSERT INTO assistant_conversations(id,account_id,profession_id) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING",[conversationId,auth.accountId,body.profession_id]);
   await client.query("COMMIT");
   lease={accountId:auth.accountId,requestId:body.request_id};
  } catch(error) {await client.query("ROLLBACK");throw error;} finally {client.release();}
  const history=await query(`SELECT question,answer FROM assistant_messages WHERE conversation_id=$1
   AND created_at>now()-($2*interval '1 day') ORDER BY created_at DESC,id DESC LIMIT 4`,[conversationId,retention]);
  let response;
  try {
   response = await answerProfessionQuestion({
    profession, catalog, grade, question: body.question,
    history: history.rows.reverse().map(({ question, answer }) => ({ question, answer })),
    search: configuredAssistantSearch(), getClient: () => new OpenAICompatibleClient(),
   });
  } catch {
   return jsonError("assistant_provider_unavailable",502);
  }
  await query("INSERT INTO assistant_messages(conversation_id,request_id,question,answer,sources,status) VALUES($1,$2,$3,$4,$5::jsonb,$6)",
    [conversationId,body.request_id,body.question,response.answer,JSON.stringify(response.sources),response.status]);
  await query("UPDATE assistant_conversations SET updated_at=now() WHERE id=$1",[conversationId]);
  return NextResponse.json({conversation_id:conversationId,...response});
 } catch(error) {if(error instanceof SyntaxError) return jsonError("invalid_json",400); return handleError(error);}
 finally {if(lease) await query("DELETE FROM assistant_leases WHERE account_id=$1 AND request_id=$2",[lease.accountId,lease.requestId]).catch(()=>{});}
}

export async function assistantHistory(request:NextRequest, remove=false) {
 try {
  const auth=await requireAccount(request,remove); if('error' in auth)return auth.error;
  const id=request.nextUrl.searchParams.get('conversation_id');
  if(id && !/^[0-9a-f-]{36}$/i.test(id))return jsonError('invalid_conversation_id',400);
  if(remove) {
   if(!id)return jsonError('conversation_id_required',400);
   const result=await query('DELETE FROM assistant_conversations WHERE id=$1 AND account_id=$2 RETURNING id',[id,auth.accountId]);
   return result.rowCount?new NextResponse(null,{status:204}):jsonError('conversation_not_found',404);
  }
  if(!id) return NextResponse.json({data:(await query('SELECT id,profession_id,created_at,updated_at FROM assistant_conversations WHERE account_id=$1 ORDER BY updated_at DESC LIMIT 50',[auth.accountId])).rows});
  const found=await query('SELECT id FROM assistant_conversations WHERE id=$1 AND account_id=$2',[id,auth.accountId]);
  if(!found.rowCount)return jsonError('conversation_not_found',404);
  return NextResponse.json({data:(await query('SELECT id,question,answer,sources,status,created_at FROM assistant_messages WHERE conversation_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100',[id])).rows.reverse()});
 }catch(error){return handleError(error);}
}
