import assert from "node:assert/strict";
import test from "node:test";

import { adapterKeepsAbsentMeasuresNull, bvbDiagnosticAnswers, prepareStoredBvbProfile } from "../lib/bvb/adapter.ts";
import { checkBvbClarifications } from "../lib/bvb/clarifications.ts";
import {
  ENVIRONMENT_KEYS,
  INTEREST_KEYS,
  LEARNING_PROFILE_KEYS,
  type BvbImportDocument,
} from "../lib/bvb/contract.ts";
import { deriveBvbV31Readiness } from "../lib/bvb/v31.ts";
import { profileReadiness } from "../lib/bvb/store.ts";
import { limitBvbHypotheses } from "../lib/ai/bvb-profile-adapter.ts";
import { adaptSofiResult } from "../lib/sofi-adapter.ts";
import { completeGolden } from "./fixtures/bvb/profiles.ts";
import { generationInputHash, type GenerationInputSnapshot, type GenerationJob } from "../lib/generation-jobs.ts";
import { executeGenerate, runFrozenGeneration, type GenerateDeps } from "../lib/sofi-generate.ts";

const six = [
  { questionId: "agent_q1_likes", answer: { values: ["tech"] } },
  { questionId: "agent_q2_work_style", answer: "solo" },
  { questionId: "agent_q3_tasks", answer: "analytical" },
  { questionId: "agent_q4_experience", answer: { values: ["none"] } },
  { questionId: "agent_q5_format", answer: "any" },
  { questionId: "agent_q6_constraints", answer: { values: ["no_constraints"] } },
];

test("six live clarification answers are required and no_constraints stays valid", () => {
  const incomplete = checkBvbClarifications(six.slice(0, 5));
  assert.equal(incomplete.ok, false);
  if (!incomplete.ok) {
    assert.equal(incomplete.code, "clarifications_incomplete");
    assert.deepEqual(incomplete.missingQuestionIds, ["agent_q6_constraints"]);
  }
  const duplicated = checkBvbClarifications([...six, six[1]!]);
  assert.equal(duplicated.ok, false);
  if (!duplicated.ok) assert.equal(duplicated.code, "duplicate_question");
  const completed = checkBvbClarifications(six);
  assert.equal(completed.ok, true);
});

test("readiness stays pending until six answers and does not invent a score", () => {
  const parsed = { ...document(), ...completeGolden(8) } as BvbImportDocument;
  assert.equal(profileReadiness(parsed, 8, "pending"), "needs_clarification");
  assert.equal(profileReadiness(parsed, 8, "completed"), "ready");
  assert.equal(profileReadiness({ ...parsed, extraction_status: "manual_review_required" }, 8, "completed"), "insufficient_data");
  assert.equal(profileReadiness({ ...parsed, extraction_status: "failed" }, 8, "completed"), "insufficient_data");
  assert.equal(profileReadiness(parsed, null, "completed"), "needs_grade");
});

test("V3.1 separates a radar gap from readiness and caps incomplete interests separately", () => {
  const full = { ...document(), ...completeGolden(8) } as BvbImportDocument;
  const isolated: BvbImportDocument = {
    ...full,
    extraction_status: "partial",
    learning_profiles: { ...full.learning_profiles, humanities: null },
    missing_fields: [...full.missing_fields, "learning_profiles.humanities"],
  };
  assert.equal(profileReadiness(isolated, 8, "pending"), "needs_clarification");
  assert.equal(profileReadiness(isolated, 8, "completed"), "ready");
  const incompleteInterests = { ...isolated, interests: { ...isolated.interests, nature: null } };
  assert.equal(profileReadiness(incompleteInterests, 8, "pending"), "needs_clarification");
  assert.equal(profileReadiness(incompleteInterests, 8, "completed"), "ready_limited");
  assert.equal(profileReadiness({ ...isolated, extraction_status: "manual_review_required" }, 8, "pending"), "insufficient_data");
  const prepared = prepareStoredBvbProfile(isolated, six, "Екатеринбург");
  assert.ok(prepared && "profile" in prepared);
  assert.equal(prepared.readiness, "ready");
  assert.equal(prepared.profile.source.schema_version, "0.3.1");
  assert.equal(prepared.profile.source.learning_profiles.humanities, null);
  const limited = prepareStoredBvbProfile(incompleteInterests, six, "Екатеринбург");
  assert.equal(limited?.readiness, "limited");
});

test("limited BvB advice persists a numeric cap, a warning and a disclaimer", () => {
  const row = { id: "11111111-1111-4111-8111-111111111111", title: "Инженер",
    graphProfessionId: "prof_001", source: "graph" };
  const input = { hypotheses: [{ profession_id: "prof_001", name: row.title,
    why: "Можно проверить интерес к работе с техникой.", match_strength: "strong" as const }] };
  assert.equal(adaptSofiResult(input, [row]).hypotheses[0]?.fitScore, 3);
  const adapted = adaptSofiResult(limitBvbHypotheses(input), [row]);
  assert.equal(adapted.hypotheses[0]?.fitScore, 2);
  assert.ok(adapted.aiPayload.warnings.includes("limited_profile"));
  assert.match(adapted.aiPayload.disclaimer ?? "", /предварительные/u);
});

function document(overrides: Partial<BvbImportDocument> = {}): BvbImportDocument {
  const base: BvbImportDocument = {
    schema_version: "0.3.1",
    schema_id: "urn:vector:bvb:import:v3.1:2026-11-27",
    source: { system: "bilet_v_budushchee", document_type: "print_to_pdf", sample_or_upload_id: "t", file_name: null, page_count: 1 },
    student_context: { grade: 8, grade_provenance: "confirmed_by_user", municipality: null },
    assessment_type: "Мои интересы",
    extraction_status: "parsed",
    environments: Object.fromEntries(ENVIRONMENT_KEYS.map((key) => [key, key === "safety" ? 7.5 : 5])),
    learning_profiles: Object.fromEntries(LEARNING_PROFILE_KEYS.map((key) => [key, 6])),
    interests: Object.fromEntries(INTEREST_KEYS.map((key) => [key, key === "technology" ? 9 : 4])),
    recommended_environments: ["safety"],
    environment_recommendation_status: "recommended",
    profile_recommendation_status: "undifferentiated",
    ugsn_recommendations: [{ code: "09.00.00", name: "Информатика", similarity: 0.8, occupation_examples: [] }],
    additional_education_recommendations: [],
    interest_descriptions: [],
    riasec: null,
    student_skill_levels: null,
    academic_performance_and_abilities: null,
    profile_readiness: "needs_clarification",
    clarification_status: "pending",
    clarification_answers: [],
    missing_fields: ["riasec", "student_skill_levels", "academic_performance_and_abilities"],
    review_notes: [],
    extraction_notes: [],
  };
  const merged = { ...base, ...overrides };
  return { ...merged, profile_readiness: deriveBvbV31Readiness(merged) };
}

test("the Sofi adapter does not invent RIASEC, skills or academic performance", () => {
  const source = document({
    environments: Object.fromEntries(ENVIRONMENT_KEYS.map((key) => [key, key === "safety" ? 7.5 : null])),
    learning_profiles: Object.fromEntries(LEARNING_PROFILE_KEYS.map((key) => [key, null])),
    interests: Object.fromEntries(INTEREST_KEYS.map((key) => [key, null])),
  });
  const answers = bvbDiagnosticAnswers(source);
  assert.equal(adapterKeepsAbsentMeasuresNull(source), true);
  assert.equal(answers.some((item) => item.questionId === "bvb_environment_safety" && item.answer === 7.5), true);
  assert.equal(answers.some((item) => item.questionId === "bvb_environment_agrarian"), false);
  assert.equal(answers.every((item) => item.questionnaire === "bvb_import"), true);
});

function rows(list: Array<Record<string, unknown>>) {
  return { rowCount: list.length, rows: list };
}

test("generation is refused until the six BvB clarifications are complete", async () => {
  let pipelineCalls = 0;
  const deps: GenerateDeps = {
    query: async (sql) => {
      if (sql.includes("FROM diagnostics")) return rows([]);
      if (sql.includes("FROM bvb_imports")) {
        return rows([{ id: "11111111-1111-4111-8111-111111111111", clarification_status: "pending", extraction_status: "parsed", profile: document() }]);
      }
      if (sql.includes("bvb_import_clarification_answers")) return rows([]);
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    connect: async () => { throw new Error("no connection"); },
    pipeline: async () => {
      pipelineCalls += 1;
      throw new Error("pipeline must not run");
    },
  };
  const outcome = await executeGenerate({ sessionId: "22222222-2222-4222-8222-222222222222", body: { importId: "11111111-1111-4111-8111-111111111111" }, deps });
  assert.equal(outcome.ok, false);
  if (!outcome.ok) {
    assert.equal(outcome.status, 409);
    assert.equal((outcome.details as { code?: string }).code, "clarifications_incomplete");
  }
  assert.equal(pipelineCalls, 0);
});

test("a completed BvB import reaches the typed AI pipeline without replacing a questionnaire diagnostic", async () => {
  const full = { ...document(), ...completeGolden(8) };
  let pipelineCalls = 0;
  const seen: string[] = [];
  const deps: GenerateDeps = {
    query: async (sql) => {
      seen.push(sql);
      if (sql.includes("FROM diagnostics")) return rows([]);
      if (sql.includes("FROM bvb_imports")) {
        return rows([{
          id: "11111111-1111-4111-8111-111111111111",
          clarification_status: "completed",
          extraction_status: "parsed",
          profile: full,
          updated_at: "2026-11-30T00:00:00.000Z",
        }]);
      }
      if (sql.includes("bvb_import_clarification_answers")) {
        return rows([{ answers: six }]);
      }
      if (sql.includes("FROM profiles")) return rows([{ school_grade: 8, municipality: "Екатеринбург" }]);
      if (sql.includes("FROM professions")) return rows([{ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", title: "Инженер", graph_profession_id: "prof_004" }]);
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    connect: async () => { throw new Error("no connection"); },
    pipeline: async ({ prepared, bvbProfile }) => {
      pipelineCalls += 1;
      assert.equal(prepared.normalizedAnswers.some((item) => item.questionId.startsWith("bvb_")), false);
      assert.equal(bvbProfile?.dossier.origin, "bvb_pdf");
      assert.equal(bvbProfile?.source.environments.safety, full.environments.safety);
      assert.equal(bvbProfile?.source.riasec, null);
      assert.ok(bvbProfile?.source.clarification_answers.some(({ values }) => values.includes("no_constraints")));
      throw new Error("stop-before-model");
    },
  };
  const outcome = await executeGenerate({ sessionId: "22222222-2222-4222-8222-222222222222", body: { importId: "11111111-1111-4111-8111-111111111111" }, deps });
  assert.equal(outcome.ok, false);
  if (!outcome.ok) assert.equal(outcome.status, 502);
  assert.equal(pipelineCalls, 1);
  assert.equal(seen.some((sql) => sql.includes("INSERT INTO diagnostics")), false);
  assert.equal(seen.some((sql) => sql.includes("INSERT INTO clarifications")), false);
});

test("the stored input accepts bare other without adding an interest and freezes BvB data for the worker", async () => {
  const full = { ...document(), ...completeGolden(8) };
  const answers = six.map((answer, index) => index === 0 ? { ...answer, answer: ["other"] } : answer);
  const stored = prepareStoredBvbProfile(full, answers, "Екатеринбург");
  assert.ok(stored && "profile" in stored && stored.profile);
  assert.equal(stored.profile.dossier.answers.some(({ ref }) => ref === "clarification:agent_q1_likes"), false);

  const snapshot: GenerationInputSnapshot = {
    schemaVersion: 1, schoolGrade: 8, municipality: "Екатеринбург", trackType: "explore",
    diagnosticId: "import", diagnosticSubmittedAt: "", clarificationId: "", clarificationSubmittedAt: "",
    diagnosticAnswers: [], clarificationAnswers: answers, professionIds: ["prof_001"], bvbImport: full,
  };
  const inputHash = generationInputHash(snapshot);
  assert.notEqual(inputHash, generationInputHash({ ...snapshot, bvbImport: { ...full, extraction_status: "partial" } }));
  const job: GenerationJob = {
    id: "job", sessionId: "session", clientRequestId: "request", inputHash, status: "running",
    recommendationId: null, errorCode: null, stageTimings: {}, attemptCount: 1,
    lockedBy: "worker", lockedUntil: null,
  };
  let pipelineCalls = 0;
  const deps: GenerateDeps = {
    query: async (sql) => {
      if (sql.includes("FROM professions")) return rows([]);
      if (sql.includes("UPDATE generation_jobs")) return rows([{ id: "job" }]);
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    connect: async () => { throw new Error("no connection"); },
    pipeline: async ({ bvbProfile }) => {
      pipelineCalls += 1;
      assert.deepEqual(bvbProfile?.source.interests, full.interests);
      throw new Error("stop-before-model");
    },
  };
  const args = { deps, sessionId: job.sessionId, requestId: job.clientRequestId, job };
  assert.equal((await runFrozenGeneration({ ...args, snapshot })).status, 502);
  assert.equal(pipelineCalls, 1);
  const incomplete = await runFrozenGeneration({ ...args, snapshot: { ...snapshot, clarificationAnswers: answers.slice(0, 5) } });
  assert.equal(incomplete.status, 502);
  assert.equal(pipelineCalls, 1);
});
