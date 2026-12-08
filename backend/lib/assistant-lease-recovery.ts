import type { DbQuery } from "./sofi-generate.ts";

// Must run in a transaction. The caller serializes admission/recovery. DELETE
// RETURNING is the ownership transfer: a competing finalizer cannot refund twice.
export async function recoverExpiredAssistantLeases(query:DbQuery,ownerKey:string|null=null) {
 const expired=await query("DELETE FROM assistant_request_leases WHERE expires_at<=now() AND ($1::text IS NULL OR owner_key=$1) RETURNING session_id,profession_id,account_id,quota_day",[ownerKey]);
 let refunded=0,legacy=0;
 for(const row of expired.rows){
  if(!row.session_id||!row.profession_id||!row.quota_day){legacy++;continue;}
  await query("UPDATE assistant_profession_usage SET used=GREATEST(used-1,0) WHERE session_id=$1 AND profession_id=$2",[row.session_id,row.profession_id]);
  if(row.account_id){
   await query("UPDATE assistant_account_profession_usage SET used=GREATEST(used-1,0) WHERE account_id=$1 AND profession_id=$2",[row.account_id,row.profession_id]);
   await query("UPDATE assistant_daily_usage SET used=GREATEST(used-1,0) WHERE account_id=$1 AND day=$2",[row.account_id,row.quota_day]);
  }
  refunded++;
 }
 return {refunded,legacy};
}
