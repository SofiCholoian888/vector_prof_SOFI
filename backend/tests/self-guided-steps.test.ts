import assert from "node:assert/strict";
import test from "node:test";

import { NextRequest } from "next/server";

import { GET as listSteps } from "../app/api/self-guided-steps/route.ts";
import { GET as readStep } from "../app/api/self-guided-steps/[stepId]/route.ts";
import { GET as getTrials } from "../app/api/trials/route.ts";
import { selfGuidedCatalog, prepareSavedSteps, parseSelfGuidedCatalog } from "../lib/self-guided-steps.ts";
import { an05SelfGuidedCatalog } from "../lib/an05-self-guided.ts";

const TASK_5_8 = "Собери в симуляторе батарейку, лампу и выключатель.";
const TASK_9_11 = "Сравни две виртуальные схемы: последовательную и параллельную; объясни отличие.";

function stepRequest(stepId: string, query = "") {
  return readStep(
    new NextRequest(`http://127.0.0.1/api/self-guided-steps/${stepId}${query}`),
    { params: Promise.resolve({ stepId }) },
  );
}

test("freeze has 42 unique self-guided steps linked to 42 professions", () => {
  const catalog = selfGuidedCatalog();
  assert.equal(catalog.steps.length, 42);
  assert.equal(new Set(catalog.steps.map((step) => step.step_id)).size, 42);
  assert.equal(new Set(catalog.steps.map((step) => step.profession_id)).size, 42);
  const first = catalog.byId.get("step_001");
  assert.equal(first?.title, "Виртуальная электрическая цепь");
  assert.equal(first?.profession_id, "prof_005");
  assert.equal(first?.profession_name, "Электромонтер");
  assert.equal(first?.grade_5_8_task, TASK_5_8);
  assert.equal(first?.grade_9_11_task, TASK_9_11);
  assert.equal(first?.related_existing_trial_id, "trial_011");
  assert.equal(first?.verified_educational_resource_url, "https://phet.colorado.edu/sims/html/circuit-construction-kit-dc/1.2.0/circuit-construction-kit-dc_ru.html");
  for (const step of catalog.steps) {
    assert.match(step.step_id, /^step_\d{3}$/);
    assert.match(step.profession_id, /^prof_\d{3,4}$/);
    if (step.related_existing_trial_id != null) assert.match(step.related_existing_trial_id, /^trial_\d{3,4}$/);
    for (const field of ["title", "grade_5_8_task", "grade_9_11_task", "result_artifact", "materials", "safety_rule", "content_origin", "profession_name", "existing_trial_connection"] as const) {
      assert.equal(step[field].trim().length > 0, true, step.step_id + "." + field);
    }
    assert.equal(step.verified_educational_resource_url == null || /^https?:\/\//.test(step.verified_educational_resource_url), true);
    assert.equal(step.grade_5_8_task === step.grade_9_11_task, false);
  }
  assert.equal(catalog.steps.filter((step) => step.verified_educational_resource_url == null).length, 36);
  assert.deepEqual(catalog.steps.filter((step) => step.related_existing_trial_id == null).map((step) => step.step_id), ["step_037", "step_038"]);
});

test("list and detail choose one grade band and reject an unsupported grade", async () => {
  const all = await listSteps(new NextRequest("http://127.0.0.1/api/self-guided-steps"));
  assert.equal(all.status, 200);
  const allBody = await all.json();
  assert.equal(allBody.count, 42);
  assert.equal(allBody.source, "freeze");
  assert.equal(allBody.data[0].grade_5_8_task.length > 0, true);
  assert.equal(allBody.data[0].task, undefined);

  const younger = await listSteps(new NextRequest("http://127.0.0.1/api/self-guided-steps?professionId=prof_005&grade=6"));
  assert.equal(younger.status, 200);
  const youngerBody = await younger.json();
  assert.equal(youngerBody.count, 1);
  assert.equal(youngerBody.data[0].step_id, "step_001");
  assert.equal(youngerBody.data[0].grade_band, "5-8");
  assert.equal(youngerBody.data[0].task, TASK_5_8);
  assert.equal(JSON.stringify(youngerBody).includes(TASK_9_11), false);
  assert.equal(JSON.stringify(youngerBody).includes("grade_9_11_task"), false);

  const older = await stepRequest("step_001", "?grade=10");
  assert.equal(older.status, 200);
  const olderBody = await older.json();
  assert.equal(olderBody.data.grade_band, "9-11");
  assert.equal(olderBody.data.task, TASK_9_11);
  assert.equal(JSON.stringify(olderBody).includes(TASK_5_8), false);

  const band = await listSteps(new NextRequest("http://127.0.0.1/api/self-guided-steps?professionId=prof_005&grade=5-8"));
  assert.equal((await band.json()).data[0].task, TASK_5_8);

  const fifthGrade = await listSteps(new NextRequest("http://127.0.0.1/api/self-guided-steps?grade=5"));
  assert.equal(fifthGrade.status, 400);
  assert.equal((await fifthGrade.json()).error, "grade_not_supported");
  const canonicalBand = await listSteps(new NextRequest("http://127.0.0.1/api/self-guided-steps?professionId=prof_005&grade=6-8"));
  assert.deepEqual((await canonicalBand.json()).data, youngerBody.data);
  const unsupported = await listSteps(new NextRequest("http://127.0.0.1/api/self-guided-steps?grade=4"));
  assert.equal(unsupported.status, 400);
  const unsupportedBody = await unsupported.json();
  assert.equal(unsupportedBody.error, "grade_not_supported");
  assert.equal(JSON.stringify(unsupportedBody).includes(TASK_5_8), false);
  assert.equal(JSON.stringify(unsupportedBody).includes(TASK_9_11), false);

  const invalidGrade = await listSteps(new NextRequest("http://127.0.0.1/api/self-guided-steps?grade=abc"));
  assert.equal(invalidGrade.status, 400);
  assert.equal((await invalidGrade.json()).error, "invalid_grade");

  const badProfession = await listSteps(new NextRequest("http://127.0.0.1/api/self-guided-steps?professionId=hello"));
  assert.equal(badProfession.status, 400);
  assert.equal((await badProfession.json()).error, "invalid_profession_id");

  const missingProfession = await listSteps(new NextRequest("http://127.0.0.1/api/self-guided-steps?professionId=prof_999"));
  assert.equal(missingProfession.status, 404);
  assert.equal((await missingProfession.json()).error, "profession_not_found");

  const unlinked = [...selfGuidedCatalog().professionIds].find((id) => !selfGuidedCatalog().steps.some((step) => step.profession_id === id));
  assert.ok(unlinked);
  const empty = await listSteps(new NextRequest(`http://127.0.0.1/api/self-guided-steps?professionId=${unlinked}`));
  assert.equal(empty.status, 200);
  assert.equal((await empty.json()).count, 0);

  const missingStep = await stepRequest("step_999");
  assert.equal(missingStep.status, 404);
  assert.equal((await missingStep.json()).error, "step_not_found");

  const badStep = await stepRequest("step_1");
  assert.equal(badStep.status, 400);
  assert.equal((await badStep.json()).error, "invalid_step_id");

  const wrongProfession = await stepRequest("step_001", "?professionId=prof_030");
  assert.equal(wrongProfession.status, 404);
});

test("catalog trials stay separate from self-guided steps", async () => {
  const trials = await getTrials(new NextRequest("http://127.0.0.1/api/trials?limit=100"));
  assert.equal(trials.status, 200);
  const body = JSON.stringify(await trials.json());
  assert.equal(body.includes("step_001"), false);
  assert.equal(body.includes("grade_5_8_task"), false);
  assert.equal(body.includes("self_guided"), false);
});


test("all 110 additional AN-05 IDs remain unpublished and cannot be saved in a route", async () => {
  const active = selfGuidedCatalog();
  const candidates = [...an05SelfGuidedCatalog().values()].filter(step => !active.byId.has(step.step_id));
  assert.equal(candidates.length, 110);
  for (const step of candidates) {
    assert.equal(step.publication_allowed, false);
    assert.equal((await stepRequest(step.step_id, "?grade=10")).status, 404);
    assert.deepEqual(prepareSavedSteps(step.profession_id, [step.step_id]), {ok:false,error:"unknown_step"});
  }
  assert.equal(active.steps.length, 42);
});


test("Iteration 5.1 candidate preserves every Freeze link and all 304 instructions without publication", async () => {
  const { readFileSync } = await import("node:fs");
  const { createHash } = await import("node:crypto");
  const raw = readFileSync(new URL("../../docs/source/an05/iteration-5.1/candidate-overlay.json", import.meta.url));
  assert.equal(createHash("sha256").update(raw).digest("hex"), "61d3408ca9c01f05b73f827e1a4fceab17b2967c1c943ba6c90c1c63b2c21a2b");
  const overlay = JSON.parse(raw.toString("utf8"));
  const candidate = an05SelfGuidedCatalog();
  const freeze = selfGuidedCatalog();
  assert.equal(candidate.size,152);
  assert.equal(overlay.profession_first_steps.length,152);
  assert.equal(new Set(overlay.profession_first_steps.map((row: { profession_id:string })=>row.profession_id)).size,152);
  for(const step of candidate.values()) {
    assert.equal(step.publication_allowed,false);
    assert.equal(step.age_min_grade,6); assert.equal(step.age_max_grade,11);
    assert.ok(step.grade_5_8_task && step.grade_9_11_task);
    assert.notEqual(step.grade_5_8_task,step.grade_9_11_task);
    assert.equal(overlay.profession_first_steps.find((row:{step_id:string})=>row.step_id===step.step_id)?.profession_id,step.profession_id);
    assert.ok(freeze.professionIds.has(step.profession_id));
  }
  for(const active of freeze.steps) assert.equal(candidate.get(active.step_id)?.profession_id,active.profession_id);
  assert.equal(freeze.steps.length,42);
});


test("additional review preserves source and corrects both phonetic instructions without approving publication",async()=>{
  const {readFileSync}=await import("node:fs");const {createHash}=await import("node:crypto");
  const {applyAn05ReviewPatch}=await import("../lib/an05-self-guided.ts");
  const raw=readFileSync(new URL("../../docs/source/an05/iteration-5.1/candidate-overlay.json",import.meta.url),"utf8");
  const patch=readFileSync(new URL("../../docs/source/an05/iteration-5.1/reviewed-patch.json",import.meta.url),"utf8");
  const result=applyAn05ReviewPatch(raw,patch);
  assert.equal(createHash("sha256").update(result).digest("hex"),"8f2801d127f684b1aeec0671862941e8dd60cfe522e6d44a3b00a1d1f3fdef7a");
  const before=JSON.parse(raw),after=JSON.parse(result);assert.deepEqual(before.profession_first_steps,after.profession_first_steps);
  assert.deepEqual(after.self_guided_steps.filter((row:Record<string,unknown>,i:number)=>JSON.stringify(row)!==JSON.stringify(before.self_guided_steps[i])).map((row:{step_id:string})=>row.step_id),["step_029"]);
  const step=an05SelfGuidedCatalog().get("step_029");assert.ok(step);assert.equal(step.publication_allowed,false);
  for(const text of [step.grade_5_8_task,step.grade_9_11_task]){assert.match(text,/«крот»/);assert.match(text,/«мост»/);assert.doesNotMatch(text,/«кит»|«мяч»/);}
  const tampered=JSON.parse(patch);tampered.publication_allowed=true;assert.throws(()=>applyAn05ReviewPatch(raw,JSON.stringify(tampered)));
});

test("approved catalog can contain several distinct steps for one profession without accepting duplicate step IDs",async()=>{
  const {readFileSync}=await import("node:fs");
  const source=JSON.parse(readFileSync(new URL("../data/export/navigator.json",import.meta.url),"utf8"));
  const link=source.profession_first_steps.find((entry:{step_id:string})=>entry.step_id==="step_001");
  const step=source.self_guided_steps.find((entry:{step_id:string})=>entry.step_id==="step_001");
  assert.ok(link&&step);
  const fixture={...source,self_guided_steps:[...source.self_guided_steps,{...step,step_id:"step_998",title:"Синтетическое второе задание"}],profession_first_steps:[...source.profession_first_steps,{...link,step_id:"step_998"}]};
  const parsed=parseSelfGuidedCatalog(fixture);
  assert.deepEqual(parsed.steps.filter(item=>item.profession_id===link.profession_id).map(item=>item.step_id),["step_001","step_998"]);
  assert.throws(()=>parseSelfGuidedCatalog({...fixture,profession_first_steps:[...fixture.profession_first_steps,{...link}]}),/linked more than once/);
  assert.throws(()=>parseSelfGuidedCatalog({...fixture,self_guided_steps:[...fixture.self_guided_steps,{...step}]}),/duplicate step/);
  // No synthetic or candidate record becomes visible in the actual catalog.
  assert.equal(selfGuidedCatalog().byId.has("step_998"),false);
});
