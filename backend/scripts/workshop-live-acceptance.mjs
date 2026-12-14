// Explicit operator-only live QA for one approved, verified test account.
// Never run against the old stand, never log credentials, cookies, or model text.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
// Domain verified on Railway project bf64a566-9e8c-4e05-8181-17f635d3084c.
const BASE='https://vector-app.up.railway.app';
const env=process.env;
if(env.E2E_CONFIRM_REMOTE_WRITES!=='true'||env.E2E_CONFIRM_GUARD_APPROVED!=='true')throw Error('Documented live QA and guard budget approval required');
if(!env.WORKSHOP_DEMO_EMAIL||!env.WORKSHOP_DEMO_PASSWORD||!env.WORKSHOP_DEMO_ACCOUNT_ID)throw Error('Set authorized test account credentials securely');
const jar=new Map(),session=randomUUID();
async function request(method,path,body,options={}) {
 const url=new URL(path,BASE);
 if(url.origin!==BASE)throw Error('Unexpected origin');
 const headers={'content-type':'application/json','x-session-id':session};
 const cookies=[...jar].filter(([key])=>!options.anonymous||key.startsWith('vector_session_proof_'));
 if(cookies.length)headers.cookie=cookies.map(([k,v])=>k+'='+v).join('; ');
 if(method!=='GET'&&!options.anonymous&&jar.has('vector_csrf'))headers['x-csrf-token']=decodeURIComponent(jar.get('vector_csrf'));
 const r=await fetch(url,{method,headers,redirect:'error',signal:AbortSignal.timeout(60000),...(method==='GET'||body===undefined?{}:{body:JSON.stringify(body)})});
 for(const line of r.headers.getSetCookie()){
  const pair=line.split(';')[0],i=pair.indexOf('=');
  if(i<1)continue;
  const k=pair.slice(0,i),v=pair.slice(i+1);
  if(['vector_auth_session','vector_csrf'].includes(k)||k==='vector_session_proof_'+session.replace(/-/g,'')){
   if(v)jar.set(k,v);else jar.delete(k);
  }
 }
 return {http:r.status,json:await r.json().catch(()=>null)};
}
function check(label,result,allowed=[200]){
 console.log(JSON.stringify({step:label,http:result.http,error:typeof result.json?.error==='string'&&/^[a-z_]+$/.test(result.json.error)?result.json.error:null}));
 if(!allowed.includes(result.http))throw Error(label+' failed');
}
const health=await request('GET','/api/health');check('current_release',health);
if(!env.WORKSHOP_EXPECTED_REVISION||health.json?.revision!==env.WORKSHOP_EXPECTED_REVISION)throw Error('Expected deployed revision required');
const login=await request('POST','/api/auth/login',{email:env.WORKSHOP_DEMO_EMAIL,password:env.WORKSHOP_DEMO_PASSWORD});
check('login',login);
try {
 const me=await request('GET','/api/auth/me');check('verified_account',me);
 if(!me.json?.authenticated||!me.json?.user?.verifiedAt||me.json.user.id!==env.WORKSHOP_DEMO_ACCOUNT_ID)throw Error('Unexpected or unverified demo account');
 const demo=await request('GET','/api/demo/students');check('demo_fixture',demo);
 const student=(demo.json?.data??[]).find(x=>x.grade===9);
 if(!student)throw Error('Approved grade 9 demo missing');
 check('track',await request('POST','/api/track/select',{trackType:'explore',schoolGrade:9,demoStudentId:student.studentId}));
 check('diagnostic',await request('POST','/api/diagnostic/submit',{answers:student.answers.map(({questionId,answer})=>({questionId,answer}))}),[201]);
 const catalog=await request('GET','/api/professions');check('catalog',catalog);
 const patterns=[/^биотехнолог$/iu,/программист|разработчик/iu,/инженер/iu,/^врач|медицинск/iu,/дизайнер|художник/iu];
 const professions=patterns.map(p=>(catalog.json?.data??[]).find(x=>p.test(x.name)));
 if(professions.some(x=>!x)||new Set(professions.map(x=>x.profession_id)).size!==5)throw Error('Five distinct catalog professions required');
 const anon=await request('GET','/api/profession-assistant/conversations?profession_id='+professions[0].profession_id,undefined,{anonymous:true});
 check('anonymous_demo_denied',anon,[401,403,503]);
 let sent=0;
 async function question(prof,question,conversation=null){
  if(sent>0&&sent%5===0)await sleep(65000);
  const body={profession_id:prof.profession_id,session_id:session,request_id:randomUUID(),conversation_id:conversation,question};
  const r=await request('POST','/api/profession-assistant/message',body);sent++;
  check('guarded_answer_'+prof.profession_id,r);
  const p=r.json;
  if(p?.status!=='success'||typeof p.answer!=='string'||!p.answer.trim()||p.source_type!=='internal'||!p.sources?.some(x=>x.id===prof.profession_id))throw Error('No successful catalog-grounded answer');
  console.log(JSON.stringify({step:'answer_evidence',profession:prof.profession_id,status:p.status,characters:p.answer.length,sourceCount:p.sources.length}));
  const h=await request('GET','/api/profession-assistant/conversations?conversation_id='+encodeURIComponent(p.conversation_id));check('history',h);
  if(!h.json?.data?.some(x=>x.question===question&&x.answer===p.answer))throw Error('Persisted history differs');
  return p.conversation_id;
 }
 for(const prof of professions){
  const quota=await request('GET','/api/profession-assistant/conversations?profession_id='+prof.profession_id);check('quota_'+prof.profession_id,quota);
  if(quota.json?.quota?.profession_remaining<1)throw Error('No quota');
  const id=await question(prof,prof===professions[0]?'Чем занимается биотехнолог?':'Чем занимается специалист?');
  if(prof===professions[0]){
   await question(prof,'Какие школьные предметы мне пригодятся?',id);
   await question(prof,'Как я могу попробовать себя в этой профессии уже сейчас?',id);
   await question(prof,'А где этому учат?',id);
  }
 }
 console.log(JSON.stringify({result:'live_api_pass',professions:5,successfulAnswers:sent,scope:'authorized test account; browser, guard logs and semantic quality still require review'}));
} finally {
 const out=await request('POST','/api/auth/logout',{}).catch(()=>null);
 console.log(JSON.stringify({step:'logout',http:out?.http??null}));
}
