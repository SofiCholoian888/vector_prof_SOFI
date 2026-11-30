import { boundedHistory, classifyQuestion, safePromptText } from './assistant-policy';
import { logEvent } from './observe';

export type OodLabel = 'relevant'|'out_of_domain'|'needs_clarification';
export type AssistantContext = {question:string;profession_id:string;grade:number;history:Array<{question:string;answer:string}>};

// The model has a separate acceptance gate: a pilot artifact is not a production model.
export async function classifyAssistant(input:AssistantContext,env:NodeJS.ProcessEnv=process.env,fetchImpl=fetch,professionName=""):Promise<OodLabel> {
 const history=boundedHistory(input.history);
 const rule=classifyQuestion(input.question,history,professionName).status;
 if(rule==='out_of_domain' || !['shadow','enforce'].includes(env.ASSISTANT_OOD_MODE??''))return rule;
 if(!env.ASSISTANT_OOD_URL)return rule;
 try {
  const response=await fetchImpl(env.ASSISTANT_OOD_URL,{method:'POST',redirect:'error',headers:{'content-type':'application/json',...(env.ASSISTANT_OOD_TOKEN?{authorization:`Bearer ${env.ASSISTANT_OOD_TOKEN}`}:{})},body:JSON.stringify({...input,question:safePromptText(input.question,500),history}),signal:AbortSignal.timeout(2500)});
  if(!response.ok)throw new Error('ood_unavailable');
  const data=await response.json();
  const actions = {relevant: 'answer', out_of_domain: 'redirect', needs_clarification: 'clarify'} as const;
  const label = data?.label as OodLabel;
  if (typeof data?.label !== 'string' || !Object.hasOwn(actions, label) || data.action !== actions[label] ||
      typeof data.model_version !== 'string' || !/^[a-z0-9_.-]{1,80}$/i.test(data.model_version) ||
      typeof data.confidence !== 'number' || !Number.isFinite(data.confidence) ||
      data.confidence < 0 || data.confidence > 1 ||
      typeof data.latency_ms !== 'number' || !Number.isFinite(data.latency_ms) || data.latency_ms < 0 ||
      typeof data.accepted !== 'boolean') throw new Error('ood_invalid_contract');
  logEvent('assistant_ood', {label, rule, mode: env.ASSISTANT_OOD_MODE, version: data.model_version,
    latency_ms: Math.round(data.latency_ms), agreement: label === rule});
  if (env.ASSISTANT_OOD_MODE === 'enforce' && data.accepted &&
      env.ASSISTANT_OOD_ACCEPTED_VERSION === data.model_version) return label;
 } catch {logEvent('assistant_ood_unavailable');}
 return rule;
}
