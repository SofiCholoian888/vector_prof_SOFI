import test from 'node:test';
import assert from 'node:assert/strict';
import { getClarificationQuestions, getPrimaryClarificationQuestions } from '../lib/catalog-data.ts';
import { validateClarificationAnswers } from '../lib/clarification.ts';
import { toggleClarificationChoice } from '../../lib/clarification-selection.ts';
for (const [label, questions] of [['main',getClarificationQuestions()],['primary',getPrimaryClarificationQuestions()]] as const) {
 const q=questions.find(x=>x.question_id==='agent_q6_constraints')!;
 const answer=(values:string[])=>validateClarificationAnswers([{questionId:q.question_id,answer:values}],questions);
 test(`${label}: every no_constraints conflict is rejected by server and toggled both ways in UI`,()=>{
  const none=q.options.findIndex(x=>x.value==='no_constraints');assert.ok(none>=0);
  assert.deepEqual(answer(['no_constraints']),[]);
  q.options.forEach((o,i)=>{if(i===none)return;assert.ok(answer([o.value,'no_constraints']).length);assert.deepEqual(toggleClarificationChoice(q,[i],none),[none]);assert.deepEqual(toggleClarificationChoice(q,[none],i),[i]);});
  assert.ok(answer(['free_only','can_pay']).length);assert.ok(answer(['no_constraints','no_constraints']).length);
  assert.deepEqual(answer(['time_limit','location']),[]);
  assert.deepEqual(toggleClarificationChoice(q,[none],none),[]);
 });
}
