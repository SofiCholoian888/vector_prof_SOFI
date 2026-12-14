/** PERF-07: только GET на отдельном стенде, без реальных AI-вызовов. */
const params = new Map(process.argv.slice(2).filter(s=>s.startsWith("--")).map(s=>{
 const i=s.indexOf("="); return [i<0?s.slice(2):s.slice(2,i),i<0?"true":s.slice(i+1)];
}));
const target=process.env.PERF_TEST_TARGET;
const users=Number(params.get("users")??50),requests=Number(params.get("requests")??users);
const paths=["/api/health","/api/professions","/api/diagnostic/questions?grade=7",
  "/api/demo/students","/api/clarification/questions?grade=7"];
if(!params.has("run")){console.log("Безопасный режим: проверка не запускалась. Для изолированного стенда задайте PERF_TEST_TARGET, PERF_CONFIRM_ISOLATED=true и --run.");process.exit(0);}
if(!target||process.env.PERF_CONFIRM_ISOLATED!=="true"||!Number.isInteger(users)||users<1||users>1000||
 !Number.isInteger(requests)||requests<1||requests>2000){throw new Error("Нужны staging URL, users 1..1000, requests 1..2000");}
const url=new URL(target);
if(!["http:","https:"].includes(url.protocol)||url.username||url.password||
  /(?:vectorprof-production\.up\.railway\.app|vector-app\.ai4edu\.ru|vector-app\.up\.railway\.app)/i.test(url.hostname))throw new Error("Известный production URL запрещён");
const latencies=[],counts=new Map();let next=0;const started=performance.now();
async function worker(){while(next<requests){const i=next++,path=paths[i%paths.length];let status="network_error",start=performance.now();
 try{const response=await fetch(new URL(path,url),{method:"GET",signal:AbortSignal.timeout(15000),cache:"no-store"});
 status=String(response.status);await response.arrayBuffer();}catch{}
 latencies.push(performance.now()-start);counts.set(status,(counts.get(status)??0)+1);
}}
await Promise.all(Array.from({length:Math.min(users,requests)},worker));
latencies.sort((a,b)=>a-b);
const percentile=q=>latencies[Math.max(0,Math.ceil(q*latencies.length)-1)]??null;
console.log(JSON.stringify({kind:"live_read_only_staging_probe_no_AI_generation",users,requests,
 durationMs:Math.round(performance.now()-started),p50Ms:percentile(.5),p95Ms:percentile(.95),
 p99Ms:percentile(.99),maxMs:percentile(1),statuses:Object.fromEntries(counts),paths},null,2));
