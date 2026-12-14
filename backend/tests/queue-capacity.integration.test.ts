import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { enqueueGenerationJob, READ_JOB_SQL } from '../lib/generation-jobs.ts';
test('PGlite admission: 20 running + 180 waiting by default; overflow rejected; refresh reuses the stored job',async t=>{
 const previousLimit=process.env.GENERATION_QUEUE_LIMIT;
 delete process.env.GENERATION_QUEUE_LIMIT;
 t.after(()=>{
  if(previousLimit!==undefined)process.env.GENERATION_QUEUE_LIMIT=previousLimit;
 });
 const waiting=180;
 const db=new PGlite();
 const query=async(sql:string,args:unknown[]=[])=>{const r=await db.query<Record<string,unknown>>(sql,args);return {rows:r.rows,rowCount:r.affectedRows??r.rows.length};};
 try {
  for(const name of (await fs.readdir('migrations')).filter(x=>x.endsWith('.sql')).sort())await db.exec((await fs.readFile(`migrations/${name}`,'utf8')).replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;',''));
  const session=randomUUID();await query("INSERT INTO sessions(id,track_type) VALUES($1,'explore')",[session]);
  for(let i=0;i<20;i++)await query("INSERT INTO generation_jobs(session_id,client_request_id,input_hash,input_snapshot,status,attempt_count,locked_by,locked_until) VALUES($1,$2,'seed','{}','running',1,'stand',now()+interval '1 minute')",[session,randomUUID()]);
  const connect=async()=>({query,release(){}});
  const inputs=Array.from({length:waiting+1},()=>({sessionId:session,clientRequestId:randomUUID(),inputHash:'queue-test',snapshot:{schemaVersion:1 as const,schoolGrade:9,municipality:'Стенд',trackType:'explore',diagnosticId:randomUUID(),diagnosticSubmittedAt:'2026-11-29T00:00:00Z',clarificationId:'',clarificationSubmittedAt:'',diagnosticAnswers:[],clarificationAnswers:[],professionIds:[]}}));
  for(const input of inputs.slice(0,waiting))assert.equal((await enqueueGenerationJob(connect,query,input)).kind,'owned');
  assert.equal((await enqueueGenerationJob(connect,query,inputs[waiting])).kind,'full');
  assert.equal((await enqueueGenerationJob(connect,query,inputs[0])).kind,'in_progress');
  const reloaded=await query(READ_JOB_SQL,[session,inputs[0].clientRequestId]);assert.equal(reloaded.rows[0].status,'pending');
  const counts=await query("SELECT status,count(*)::int AS n FROM generation_jobs GROUP BY status");
  assert.deepEqual(Object.fromEntries(counts.rows.map(x=>[x.status,x.n])),{pending:waiting,running:20});
 }finally{await db.close();}
});
