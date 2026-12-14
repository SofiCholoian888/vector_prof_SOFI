import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import fs from 'node:fs';
import type { ChatMessage } from '../lib/ai/llm/client.ts';
register(new URL('./security-hooks.mjs', import.meta.url), import.meta.url);
const { validateResponse } = await import('../lib/ai/validate.ts');
const manifest=JSON.parse(fs.readFileSync(new URL('../prompts/manifest.json',import.meta.url),'utf8'));
for(const tier of ['6-8','9-11'] as const) test(`${tier} accepts catalog activity links and rejects invented IDs`,()=>{
 const data={schema_version:manifest[tier].schema.split('@')[1],status:'ok',summary:'Тебе интересно исследовать.',industries:[{industry_id:'ind',why:'Ты любишь природу.',evidence_refs:['q']}],hypotheses:[{profession_id:'prof',industry_id:'ind',why:'Ты любишь природу.',evidence_refs:['q'],activity_links:[{type:'trial_001',evidence_refs:['q']}],match_strength:'moderate',what_to_try:'Попробуй наблюдать.',trial_ids:[],...(tier==='9-11'?{program_ids:[],watch_out:'Проверь свой интерес.'}:{})}],next_step:'Попробуй занятие.',warnings:[],...(tier==='9-11'?{path_note:'Исследуй возможности.'}:{})};
 const ctx={tier,catalogProfessionIds:new Set(['prof']),candidateProfessionIds:new Set(['prof']),industryIds:new Set(['ind']),answerRefs:new Set(['q']),activityTypes:new Set(['trial_001'])};
 const valid=validateResponse(JSON.stringify(data),ctx);assert.equal(valid.success,true,JSON.stringify(valid));
 data.hypotheses[0].activity_links[0].type='invented';assert.equal(validateResponse(JSON.stringify(data),ctx).success,false);
});
test("elementary retry excludes profession fields and accepts only grounded, distinct interests", async () => {
  const { generateValidatedResponse } = await import("../lib/ai/generate.ts");
  const context = {
    tier: "1-5" as const,
    catalogProfessionIds: new Set(["prof_001"]),
    candidateProfessionIds: new Set<string>(),
    industryIds: new Set(["ind_001", "ind_002"]),
    answerRefs: new Set(["q1", "q2"]),
    industryEvidenceRefs: { ind_001: new Set(["q1"]), ind_002: new Set(["q2"]) },
    activityTypes: new Set(["trial_001"]),
  };
  const tag = { industry_id: "ind_001", tag: "Техника", why: "Тебе интересно собирать модели.", evidence_refs: ["q1"] };
  const data = {
    schema_version: "1.0.0", status: "ok", summary: "Тебе нравится узнавать новое.",
    interest_tags: [tag], activity_ids: ["trial_001"],
    next_step: "Попробуй собрать модель вместе со взрослым.", warnings: [],
  };
  const ungrounded = { ...data, interest_tags: [{ ...tag, evidence_refs: ["q2"] }] };
  const calls: ChatMessage[][] = [];
  const client = {
    async chat(messages: ChatMessage[]) {
      calls.push(messages);
      return { text: JSON.stringify(calls.length === 1 ? ungrounded : data), latencyMs: 1 };
    },
  };
  const result = await generateValidatedResponse(client, [{ role: "user", content: "{}" }], context, Date.now() + 10_000);
  assert.equal(result.attempts, 2);
  assert.equal(result.validation.success, true);
  const correction = JSON.parse(calls[1].at(-1)!.content);
  assert.deepEqual(correction.allowed_ids, {
    industries: ["ind_001", "ind_002"],
    evidence_by_industry: { ind_001: ["q1"], ind_002: ["q2"] },
    activity_types: ["trial_001"],
  });
  assert.match(correction.validation_errors.join(" "), /evidence_refs/);
  assert.match(correction.instruction, /10 слов/);
  assert.match(correction.instruction, /до 3 разных направлений/);
  const duplicate = { ...data, interest_tags: [tag, tag] };
  assert.equal(validateResponse(JSON.stringify(duplicate), context).success, false);
});
