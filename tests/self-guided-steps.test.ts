import assert from "node:assert/strict";
import test from "node:test";

import { acceptsSavedId, persistEducationRoute } from "../lib/education-route.ts";
import { fetchSelfGuidedSteps, selfGuidedStepsPath } from "../lib/self-guided-steps.ts";
import { normalizeSelfGuidedStep, selfGuidedSupported } from "../lib/self-guided-view.ts";

const OWN = "11111111-1111-4111-8111-111111111111";

test("a missing age-specific instruction cannot become a saveable self-guided card", () => {
  const record={step_id:"step_001",title:"Собери цепь",grade_5_8_task:"Соедини лампу и источник."};
  assert.equal(normalizeSelfGuidedStep({...record,grade_band:"9-11"}),null);
  assert.equal(normalizeSelfGuidedStep({...record,grade_band:"5-8"})?.task,record.grade_5_8_task);
  assert.equal(normalizeSelfGuidedStep({step_id:"step_002",title:"Без инструкции",task:" "}),null);
  assert.equal(selfGuidedSupported(5),false);
});

test("the route client accepts a self-guided step id and the catalog URL carries the grade", async () => {
  assert.equal(acceptsSavedId("step_001"), true);
  assert.equal(acceptsSavedId("step_9999"), false);
  assert.equal(acceptsSavedId("trial_011"), true);
  assert.equal(selfGuidedStepsPath({ professionId: "prof_005", grade: 6 }), "/api/self-guided-steps?professionId=prof_005&grade=6");
  assert.equal(selfGuidedStepsPath({ stepId: "step_001", grade: "9-11" }), "/api/self-guided-steps/step_001?grade=9-11");

  const values = new Map<string, string>([
    ["X-Session-ID", OWN],
    ["vector-route-v2-own-prof_005", JSON.stringify({ completed: [0], saved: ["trial_011", "step_001"], pending: true, stamp: 1 })],
  ]);
  let sent = "";
  const result = await persistEducationRoute({
    scope: { mode: "own" },
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, value); },
    },
    storageKey: "vector-route-v2-own-prof_005",
    professionKey: "prof_005",
    fetchImpl: async (_url, init) => {
      sent = String(init?.body);
      return new Response(JSON.stringify({
        professionKey: "prof_005",
        completed: [0],
        saved: ["trial_011", "step_001"],
        version: 1,
        updatedAt: "2026-11-29T12:00:00.000Z",
      }), { status: 201 });
    },
  });
  assert.equal(result.notice, "");
  assert.deepEqual(JSON.parse(sent).saved, ["trial_011", "step_001"]);
  assert.equal(result.route.version, 1);

  const listed = await fetchSelfGuidedSteps({
    professionId: "prof_005",
    grade: 6,
    fetchImpl: async (url) => {
      assert.equal(String(url), "/api/self-guided-steps?professionId=prof_005&grade=6");
      return new Response(JSON.stringify({ data: [{ step_id: "step_001", task: "Собери в симуляторе батарейку, лампу и выключатель." }], count: 1, source: "freeze" }), { status: 200 });
    },
  });
  assert.equal((listed as { count: number }).count, 1);
});
