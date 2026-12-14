import assert from "node:assert/strict";
import test from "node:test";

import { generateValidatedResponse } from "../lib/ai/generate.ts";
import { buildPrompt } from "../lib/ai/prompts.ts";
import type { ValidationContext } from "../lib/ai/validate.ts";
import { prepareSofiInput } from "../lib/sofi-adapter.ts";
import { runSofiPipeline } from "../lib/sofi-pipeline.ts";

const context: ValidationContext = {
  tier: "9-11",
  catalogProfessionIds: new Set(["prof_001"]),
  candidateProfessionIds: new Set(["prof_001"]),
  industryIds: new Set(["ind_001"]),
  answerRefs: new Set(["A1"]),
  candidateEvidenceRefs: { prof_001: new Set(["A1"]) },
  professionIndustryById: { prof_001: "ind_001" },
  candidateTrialIds: { prof_001: new Set(["trial_024"]) },
  candidateProgramIds: { prof_001: new Set() },
  activityTypes: new Set(),
};

const why = "Интерес к ремонту механизмов можно проверить на практике. Инженер-механик ищет причины поломок оборудования.";
const payload = {
  schema_version: "1.0.0", status: "ok", summary: "Тебе интересно, как устроены механизмы.",
  next_step: "Рассмотри схему станка.", warnings: [],
  path_note: "Очень ".repeat(30) + "длинная рекомендация.",
  industries: [{ industry_id: "ind_001", why: "Поддерживает интерес.", evidence_refs: [] }],
  hypotheses: [{
    profession_id: "prof_001", industry_id: "ind_001", why, evidence_refs: ["A1"],
    activity_links: [{ type: "trial_099", evidence_refs: ["A1"] }],
    match_strength: "moderate", what_to_try: "Найди узлы на чертеже.",
    trial_ids: ["trial_024", "trial_999"], program_ids: ["prog_999"], watch_out: "",
  }],
};

test("prompt hashes validate with platform-specific line endings", async () => {
  for (const tier of ["1-4", "5-8", "9-11"] as const) {
    assert.ok((await buildPrompt(tier)).length > 0);
  }
});

test("a transient chat timeout gets a second attempt within the deadline without exposing invalid links", async () => {
  let calls = 0;
  const generated = await generateValidatedResponse({
    async chat() {
      if (++calls === 1) throw new Error("LLM_FAILED_ALL_ATTEMPTS: ECONNABORTED");
      return { text: JSON.stringify(payload), latencyMs: 1 };
    },
  }, [], context, Date.now() + 10000);
  const data = generated.validation.data;
  assert.equal(generated.attempts, 2);
  assert.ok("hypotheses" in data && "path_note" in data);
  assert.equal(data.hypotheses[0].why, why);
  assert.deepEqual(data.hypotheses[0].trial_ids, ["trial_024"]);
  assert.deepEqual(data.hypotheses[0].program_ids, []);
  assert.deepEqual(data.hypotheses[0].activity_links, []);
  assert.deepEqual(data.industries, []);
  assert.equal(data.path_note, "");
});

test("optional metadata repair does not make unsupported evidence valid", async () => {
  const answer = { ...payload, hypotheses: [{ ...payload.hypotheses[0], evidence_refs: ["A99"] }] };
  await assert.rejects(generateValidatedResponse({
    async chat() {
      return { text: JSON.stringify(answer), latencyMs: 1 };
    },
  }, [], context, Date.now() + 10000), /LLM_VALIDATION_FAILED.*A99/);
});

test("retrieval fallback reports both rejected chat attempts", async () => {
  const prepared = prepareSofiInput({
    profile: { schoolGrade: 9, municipality: "Екатеринбург" },
    diagnosticAnswers: [
      { questionId: "future_direction", answer: "Хочу проектировать механизмы" },
      { questionId: "tasks", answer: "Хочу попробовать отремонтировать оборудование" },
    ],
  });
  let calls = 0;
  const result = await runSofiPipeline({ prepared, professions: [] }, {
    client: { async chat() { calls++; return { text: "{}", latencyMs: 1 }; } },
  });
  assert.equal(calls, 2);
  assert.equal(result.generation?.mode, "retrieval_only");
  assert.equal(result.generation?.attempts, 2);
});

test("lexical fallback ranks a changed interest above the repeated generic answer", async (t) => {
  t.mock.method(console, "log", () => {});
  const oldModel = process.env.LLM_EMBEDDINGS_MODEL;
  const oldMock = process.env.USE_MOCK_EMBEDDINGS;
  delete process.env.LLM_EMBEDDINGS_MODEL;
  process.env.USE_MOCK_EMBEDDINGS = "false";
  t.after(() => {
    if (oldModel === undefined) delete process.env.LLM_EMBEDDINGS_MODEL;
    else process.env.LLM_EMBEDDINGS_MODEL = oldModel;
    if (oldMock === undefined) delete process.env.USE_MOCK_EMBEDDINGS;
    else process.env.USE_MOCK_EMBEDDINGS = oldMock;
  });
  const pairs = [
    ["Хочу проектировать механизмы, ремонтировать станки и разбираться в оборудовании", "ind_001"],
    ["Хочу создавать логотипы, макеты книг и оформление плакатов", "ind_012"],
    ["Хочу выращивать сельскохозяйственные растения, изучать плодородие и повышать урожайность", "ind_015"],
    ["Хочу измерять загрязнение воды и воздуха и проводить экологический мониторинг", "ind_016"],
  ];
  for (const [interest, expected] of pairs) {
    const prepared = prepareSofiInput({
      profile: { schoolGrade: 8, municipality: "Екатеринбург" },
      diagnosticAnswers: [
        { questionId: "future_direction", answer: interest },
        { questionId: "tasks", answer: "Хочу попробовать реальную задачу и обсудить, что получилось" },
      ],
    });
    const result = await runSofiPipeline({ prepared, professions: [] }, { retrievalOnly: true });
    assert.equal(result.generation?.retrievalMode, "lexical");
    const hypothesis = result.hypotheses?.[0] as { industry_id: string } | undefined;
    assert.equal(hypothesis?.industry_id, expected);
  }
});


test("a short valid response gets one correction without losing the best valid answer", async () => {
  const ids = ["prof_001", "prof_002", "prof_003", "prof_004", "prof_005"];
  const ctx: ValidationContext = {
    ...context,
    catalogProfessionIds: new Set(ids),
    candidateProfessionIds: new Set(ids),
    candidateEvidenceRefs: Object.fromEntries(ids.map(id => [id, new Set(["A1"])])),
    professionIndustryById: Object.fromEntries(ids.map(id => [id, "ind_001"])),
  };
  const full = { ...payload, path_note: "", industries: [], hypotheses: ids.map(profession_id => ({
    ...payload.hypotheses[0], profession_id, activity_links: [], trial_ids: [], program_ids: [],
  })) };
  const short = { ...full, hypotheses: full.hypotheses.slice(0, 2) };
  for (const failCorrection of [false, true]) {
    let calls = 0;
    const generated = await generateValidatedResponse({
      async chat() {
        calls++;
        if (calls === 2 && failCorrection) throw new Error("LLM_FAILED_ALL_ATTEMPTS: ECONNABORTED");
        return { text: JSON.stringify(calls === 1 ? short : full), latencyMs: 1 };
      },
    }, [], ctx, Date.now() + 10000);
    assert.equal(calls, 2);
    assert.ok("hypotheses" in generated.validation.data);
    assert.equal(generated.validation.data.hypotheses.length, failCorrection ? 2 : 5);
  }
});

for (const status of ["low_signal", "no_match"]) {
  const abstention = JSON.stringify({ ...payload, status, industries: [], hypotheses: [], path_note: "" });
  test(`${status}: retry only with candidate evidence and enough time`, async () => {
    for (const [hasEvidence, remaining, expected] of [[true, 10000, 2], [false, 10000, 1], [true, 2000, 1]] as const) {
      let calls = 0;
      const deadline = Date.now() + remaining;
      const response = await generateValidatedResponse({
        async chat(messages, options) {
          calls++;
          assert.equal(options.deadlineAt, deadline);
          if (calls === 2) assert.match(messages.at(-1)!.content, /evidence_by_profession/);
          return { text: calls === 1 ? abstention : JSON.stringify(payload), latencyMs: 1 };
        },
      }, [], hasEvidence ? context : { ...context, candidateEvidenceRefs: {} }, deadline);
      assert.equal(calls, expected);
      assert.equal(response.validation.data.status, expected === 2 ? "ok" : status);
    }
  });

  test(`${status}: two empty replies trigger catalog fallback with linked evidence`, async () => {
    const prepared = prepareSofiInput({
      profile: { schoolGrade: 9, municipality: "Екатеринбург" },
      diagnosticAnswers: [
        { questionId: "future_direction", answer: "Хочу проектировать механизмы" },
        { questionId: "tasks", answer: "Хочу попробовать отремонтировать оборудование" },
      ],
    });
    const result = await runSofiPipeline({ prepared, professions: [] }, {
      client: { async chat() { return { text: abstention, latencyMs: 1 }; } },
    });
    assert.equal(result.generation?.mode, "retrieval_only");
    assert.equal(result.generation?.attempts, 2);
    assert.equal(result.generation?.diagnostics?.fallbackReason, "empty_hypotheses");
    assert.ok(result.hypotheses?.length);
    assert.ok(result.hypotheses.every(h => h.evidence_refs?.length));
  });
}

test("a short grounded response is supplemented without duplicates or replacing the first choice", async () => {
  const prepared = prepareSofiInput({
    profile: { schoolGrade: 9, municipality: "Екатеринбург" },
    diagnosticAnswers: [
      { questionId: "future_direction", answer: "Хочу проектировать механизмы" },
      { questionId: "tasks", answer: "Хочу попробовать отремонтировать оборудование" },
    ],
  });
  let first = "";
  const result = await runSofiPipeline({ prepared, professions: [] }, {
    client: { async chat(messages) {
      const candidate = JSON.parse(messages[1].content).candidates.find((c: { evidence_refs: string[] }) => c.evidence_refs.length);
      first = candidate.profession_id;
      const single = { ...payload.hypotheses[0], profession_id: first, industry_id: candidate.industry_id,
        evidence_refs: candidate.evidence_refs.slice(0, 1), activity_links: [], trial_ids: [], program_ids: [] };
      return { text: JSON.stringify({ ...payload, industries: [], path_note: "", hypotheses: [single] }), latencyMs: 1 };
    } },
  });
  assert.equal(result.generation?.mode, "llm");
  assert.equal(result.hypotheses?.[0].profession_id, first);
  assert.ok(result.warnings?.includes("catalog_supplement"));
  assert.equal(new Set(result.hypotheses?.map(h => h.profession_id)).size, result.hypotheses?.length);
  assert.ok(result.hypotheses?.every(h => h.evidence_refs?.length));
});
