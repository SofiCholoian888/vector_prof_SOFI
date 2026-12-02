import assert from "node:assert/strict";
import test from "node:test";

import { NextRequest } from "next/server";

import { GET as listSteps } from "../app/api/self-guided-steps/route.ts";
import { GET as readStep } from "../app/api/self-guided-steps/[stepId]/route.ts";
import { GET as getTrials } from "../app/api/trials/route.ts";
import { selfGuidedCatalog } from "../lib/self-guided-steps.ts";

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
