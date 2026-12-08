import { boundedHistory, classifyOodQuestion, instructionAttack, safePromptText, ASSISTANT_POLICY_VERSION } from './assistant-policy';
import { logEvent, countMetric, observeDuration } from './observe';
import { canarySettings, canarySelected } from './assistant-canary';

export type OodLabel = 'relevant'|'out_of_domain'|'needs_clarification';
export type AssistantContext = {question:string;profession_id:string;grade:number;history:Array<{question:string;answer:string}>;professionName?:string;ownerKey?:string};
export type ExternalSource = {id:string;title:string;url:string;accessed_at:string;verified:false};
export type ExternalSearchTopic = 'salary' | 'vacancies' | 'cost' | 'admission_dates' | 'current_information';

export function externalSearchTopic(question: string): ExternalSearchTopic | null {
 if (/зарплат|заработ|сколько.{0,18}(?:получают|получает|платят)/i.test(question)) return 'salary';
 if (/ваканси/i.test(question)) return 'vacancies';
 if (/стоимость|цен[аыу]/i.test(question)) return 'cost';
 if (/срок.{0,15}при[её]м/i.test(question)) return 'admission_dates';
 return /сегодня|актуальн/i.test(question) ? 'current_information' : null;
}

// The model has a separate acceptance gate: a pilot artifact is not a production model.
export async function classifyAssistant(input:AssistantContext,env:NodeJS.ProcessEnv=process.env,fetchImpl=fetch):Promise<OodLabel> {
 if(instructionAttack(input.question)){countMetric('assistant.security.block');return 'out_of_domain';}
 const history=boundedHistory(input.history);
 const rule=classifyOodQuestion(input.question,{history,professionName:input.professionName});
 const mode=env.ASSISTANT_OOD_MODE??'rules';
 countMetric('assistant.ood.rule.'+rule);
 if(rule==='out_of_domain' || !['shadow','enforce','canary'].includes(mode))return rule;
 const canary=mode==='canary'?canarySettings(env):null;
 const selected=mode==='canary'&&canarySelected(input.ownerKey,canary);
 if(mode==='canary')countMetric(!canary?'assistant.ood.canary.invalid_config':selected?'assistant.ood.canary.selected':'assistant.ood.canary.control');
 const started=Date.now();
 countMetric('assistant.ood.attempt');
 if(!env.ASSISTANT_OOD_URL){countMetric('assistant.ood.fallback');return rule;}
 try {
  if(env.NODE_ENV==='production'){
   const endpoint=new URL(env.ASSISTANT_OOD_URL);
   if(!['http:','https:'].includes(endpoint.protocol)||endpoint.username||endpoint.password||!endpoint.hostname.endsWith('.railway.internal'))throw new Error('ood_private_network_required');
  }
  const response=await fetchImpl(env.ASSISTANT_OOD_URL,{method:'POST',redirect:'error',headers:{'content-type':'application/json',...(env.ASSISTANT_OOD_TOKEN?{authorization:`Bearer ${env.ASSISTANT_OOD_TOKEN}`}:{})},body:JSON.stringify({question:safePromptText(input.question,500),profession_id:input.profession_id,grade:input.grade,history}),signal:AbortSignal.timeout(2500)});
  if(!response.ok)throw new Error('ood_unavailable');
  const data=await response.json();
  const actions = {relevant: 'answer', out_of_domain: 'redirect', needs_clarification: 'clarify'} as const;
  const label = data?.label as OodLabel;
  if (typeof data?.label !== 'string' || !Object.hasOwn(actions, label) || data.action !== actions[label] ||
      typeof data.model_version !== 'string' || !/^[a-z0-9_.-]{1,80}$/i.test(data.model_version) ||
      typeof data.confidence !== 'number' || !Number.isFinite(data.confidence) ||
      data.confidence < 0 || data.confidence > 1 ||
      typeof data.latency_ms !== 'number' || !Number.isFinite(data.latency_ms) || data.latency_ms < 0 ||
      typeof data.accepted !== 'boolean' ||
      (data.contract_version !== undefined && data.contract_version !== '1.1') ||
      (data.reason_code !== undefined && !['class_prediction','low_confidence'].includes(data.reason_code)) ||
      (data.context_used !== undefined && typeof data.context_used !== 'boolean')) throw new Error('ood_invalid_contract');
  countMetric('assistant.ood.model.'+label);
  countMetric('assistant.ood.confidence.'+Math.min(9,Math.floor(data.confidence*10)));
  if(data.reason_code)countMetric('assistant.ood.reason.'+data.reason_code);
  countMetric(data.context_used?'assistant.ood.context_used':'assistant.ood.context_not_reported_or_empty');
  countMetric(label===rule?'assistant.ood.agree':'assistant.ood.disagree');
  logEvent('assistant_ood', {label, rule, mode: env.ASSISTANT_OOD_MODE, version: data.model_version,
    latency_ms: Math.round(data.latency_ms), agreement: label === rule, policy_version:ASSISTANT_POLICY_VERSION});
  if (env.ASSISTANT_OOD_MODE === 'enforce' && data.accepted &&
      env.ASSISTANT_OOD_ACCEPTED_VERSION === data.model_version) return label;
  if(mode==='canary') {
   if(canary&&data.accepted&&data.model_version===canary.version&&data.contract_version==='1.1'){
    if(selected){countMetric('assistant.ood.canary.enforced');return label;}
    return rule;
   }
   countMetric('assistant.ood.version_or_acceptance_mismatch');
   countMetric('assistant.ood.canary.not_eligible');
  }
  if(mode==='shadow')return rule; // Shadow is not a fallback.
  if(mode==='enforce')countMetric('assistant.ood.version_or_acceptance_mismatch');
 } catch(error) {
  countMetric('assistant.ood.error');
  if(error instanceof Error && ['TimeoutError','AbortError'].includes(error.name))countMetric('assistant.ood.timeout');
  logEvent('assistant_ood_unavailable');
 } finally {observeDuration('assistant.ood',Date.now()-started);}
 countMetric('assistant.ood.fallback');
 return rule;
}
