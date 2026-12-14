import { timingSafeEqual, createHash } from "node:crypto";
import { query } from "./db";
import { readMetrics } from "./observe";
import { canarySettings } from "./assistant-canary";
import { NextResponse, type NextRequest } from "next/server";

const bounds=[5,10,25,50,100,200,500,1000,2500,5000,10000,30000,60000];
type Metrics=Record<string,number>;
const allowed=/^assistant\.(?:request\.owned|http\.[1-5]\d\d|ood\.(?:attempt|rule\.(?:relevant|out_of_domain|needs_clarification)|model\.(?:relevant|out_of_domain|needs_clarification)|agree|disagree|fallback|error|timeout|version_or_acceptance_mismatch|confidence\.[0-9]|reason\.(?:class_prediction|low_confidence)|context_used|context_not_reported_or_empty|canary\.(?:invalid_config|selected|control|enforced|not_eligible))|security\.block|guard\.(?:calls|approved|rejected|unavailable|unverified_quantity|unverified_named_entity|generated_link_or_contact)|generation\.calls|generation_or_guard_error|gateway\.(?:reported_cost_usd|cost_reported|cost_unreported|prompt_tokens|completion_tokens|total_tokens|usage_reported|usage_unreported)|status\.(?:success|out_of_domain|needs_clarification|insufficient_data)|quota\.(?:profession|daily)|(?:ood|guard|generation|total)\.(?:duration\.(?:count|sum_ms|max_ms)|le_\d{1,5}))$/;
export async function persistAssistantMetrics(values:Metrics) {
 const filtered=Object.fromEntries(Object.entries(values).filter(([k,v])=>allowed.test(k)&&Number.isFinite(v)&&v>=0));
 if(!Object.keys(filtered).length)return;
 await query("INSERT INTO assistant_metric_buckets(bucket,metric,value) SELECT date_trunc('hour',now()),key,value::double precision FROM jsonb_each_text($1::jsonb) ORDER BY key ON CONFLICT(bucket,metric) DO UPDATE SET value=CASE WHEN right(EXCLUDED.metric,7)='.max_ms' THEN GREATEST(assistant_metric_buckets.value,EXCLUDED.value) ELSE assistant_metric_buckets.value+EXCLUDED.value END",[JSON.stringify(filtered)]);
}
export function authorizedMonitor(token:string|undefined,authorization:string|null) {
 if(!token || token.length<32 || !authorization?.startsWith("Bearer ") || authorization.length>512)return false;
 return timingSafeEqual(createHash("sha256").update(token).digest(),createHash("sha256").update(authorization.slice(7)).digest());
}
function quantileUpperBound(m:Metrics,kind:string,p:number):number|null {
 const n=m["assistant."+kind+".duration.count"]??0;
 if(!n)return null;
 return bounds.find(x=>(m["assistant."+kind+".le_"+x]??0)>=n*p)??60001;
}
export function summarizeAssistantMetrics(m:Metrics,previous:Metrics={}) {
 const val=(k:string)=>m["assistant."+k]??0;
 const alerts:string[]=[];
 const ratio=(n:number,d:number)=>d?n/d:null;
 const rates={fallback:ratio(val("ood.fallback"),val("ood.attempt")),ood_error:ratio(val("ood.error"),val("ood.attempt")),shadow_disagreement:ratio(val("ood.disagree"),val("ood.disagree")+val("ood.agree")),guard_failure:ratio(val("guard.rejected")+val("guard.unavailable"),val("generation.calls")),http_429:ratio(val("http.429"),val("request.owned")),http_5xx:ratio(Object.entries(m).filter(([k])=>/^assistant\.http\.5\d\d$/.test(k)).reduce((n,[,v])=>n+v,0),val("request.owned"))};
 if(val("ood.version_or_acceptance_mismatch")>0)alerts.push("model_version_or_acceptance_mismatch");
 if(val("ood.canary.invalid_config")>0||val("ood.canary.not_eligible")>0)alerts.push("canary_not_eligible");
 if(val("ood.attempt")>=20&&(rates.fallback??0)>.05)alerts.push("fallback_rate_high");
 if(val("ood.attempt")>=20&&(rates.ood_error??0)>.02)alerts.push("ood_error_rate_high");
 if(val("ood.attempt")>=20&&(rates.shadow_disagreement??0)>.20)alerts.push("shadow_disagreement_high");
 if(val("generation.calls")>=20&&(rates.guard_failure??0)>.05)alerts.push("guard_failure_high");
 if(val("request.owned")>=20&&(rates.http_429??0)>.20)alerts.push("capacity_rejection_high");
 if(val("request.owned")>=20&&(rates.http_5xx??0)>.02)alerts.push("http_error_rate_high");
 const latency=Object.fromEntries(["ood","guard","generation","total"].map(k=>[k,{p50_upper_ms:quantileUpperBound(m,k,.5),p95_upper_ms:quantileUpperBound(m,k,.95),p99_upper_ms:quantileUpperBound(m,k,.99),max_ms:m["assistant."+k+".duration.max_ms"]??null}]));
 if(val("ood.duration.count")>=20&&(latency.ood.p95_upper_ms??0)>200)alerts.push("ood_http_p95_high");
 const keys=["relevant","out_of_domain","needs_clarification"].map(x=>"assistant.ood.model."+x);
 const n=keys.reduce((s,k)=>s+(m[k]??0),0),pn=keys.reduce((s,k)=>s+(previous[k]??0),0);
 const distributionShift=n>=20&&pn>=20?keys.reduce((s,k)=>s+Math.abs((m[k]??0)/n-(previous[k]??0)/pn),0)/2:null;
 if(distributionShift!==null&&distributionShift>.25)alerts.push("prediction_distribution_shift");
 return {rates,latency,alerts,distribution_shift:distributionShift,distribution_shift_is_quality_measure:false,
  reported_cost_usd:val("gateway.cost_reported")?val("gateway.reported_cost_usd"):null,cost_reported_calls:val("gateway.cost_reported"),cost_unreported_calls:val("gateway.cost_unreported"),usage_reported_calls:val("gateway.usage_reported"),usage_unreported_calls:val("gateway.usage_unreported"),total_tokens:val("gateway.usage_reported")?val("gateway.total_tokens"):null};
}
export async function assistantMonitor(request:NextRequest) {
 if(!authorizedMonitor(process.env.ASSISTANT_MONITOR_TOKEN,request.headers.get("authorization")))return NextResponse.json({error:"not_found"},{status:404});
 const headers={"Cache-Control":"no-store"};
 try {
  const {rows}=await query("SELECT bucket,metric,value FROM assistant_metric_buckets WHERE bucket>=date_trunc('hour',now())-interval '23 hours' ORDER BY bucket,metric");
  const hourly:Record<string,Metrics>={};
  for(const row of rows){const key=new Date(row.bucket).toISOString();(hourly[key]??={})[String(row.metric)]=Number(row.value);}
  const now=new Date();now.setUTCMinutes(0,0,0);
  const recent=hourly[now.toISOString()]??{},prev=hourly[new Date(now.getTime()-3600000).toISOString()]??{};
  let model:{status:string;version?:string;accepted?:boolean}={status:"not_configured"};
  const mode=process.env.ASSISTANT_OOD_MODE??"rules";
  if(mode==="shadow"||mode==="enforce"||mode==="canary"){
   try{
    const url=new URL(process.env.ASSISTANT_OOD_URL??"");
    if(!["http:","https:"].includes(url.protocol)||url.username||url.password||!(url.hostname.endsWith(".railway.internal")||url.hostname==="127.0.0.1"||url.hostname==="localhost"))throw Error("private_health_required");
    url.pathname="/health";url.search="";url.hash="";
    const response=await fetch(url,{signal:AbortSignal.timeout(1500),redirect:"error",cache:"no-store"});
    const body=await response.json();
    if(!response.ok||body.status!=="ok"||typeof body.model_version!=="string"||! /^[a-z0-9_.-]{1,80}$/i.test(body.model_version)||typeof body.accepted!=="boolean")throw Error("bad_health");
    model={status:"ok",version:body.model_version,accepted:body.accepted};
   }catch{model={status:"unavailable"};}
  }
  const summary=summarizeAssistantMetrics(recent,prev);
  if(["shadow","enforce","canary"].includes(mode)&&model.status!=="ok")summary.alerts.push("ood_health_unavailable");
  if(mode==="enforce"&&(!model.accepted||model.version!==process.env.ASSISTANT_OOD_ACCEPTED_VERSION))summary.alerts.push("enforce_not_accepted");
  if(mode==="canary"&&(!canarySettings(process.env)||!model.accepted||model.version!==process.env.ASSISTANT_OOD_ACCEPTED_VERSION))summary.alerts.push("canary_not_accepted");
  return NextResponse.json({mode,model,summary,hourly,process_local:Object.fromEntries(Object.entries(readMetrics()).filter(([k])=>allowed.test(k))),scope:"hourly anonymous aggregates, histogram upper bounds; no verified live quality"},{headers});
 }catch{return NextResponse.json({error:"monitor_unavailable"},{status:503,headers});}
}
