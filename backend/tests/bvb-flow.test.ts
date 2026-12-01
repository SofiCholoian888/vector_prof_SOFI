import assert from "node:assert/strict";
import test from "node:test";

import { adapterKeepsAbsentMeasuresNull, bvbDiagnosticAnswers } from "../lib/bvb/adapter.ts";
import { checkBvbClarifications } from "../lib/bvb/clarifications.ts";
import type { BvbImportDocument } from "../lib/bvb/contract.ts";
import { profileReadiness } from "../lib/bvb/store.ts";
import { executeGenerate, type GenerateDeps } from "../lib/sofi-generate.ts";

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
  assert.equal(profileReadiness("parsed", 8, "pending"), "needs_clarification");
  assert.equal(profileReadiness("parsed", 8, "completed"), "ready");
  assert.equal(profileReadiness("manual_review_required", 8, "completed"), "ready_limited");
  assert.equal(profileReadiness("failed", 8, "completed"), "insufficient_data");
  assert.equal(profileReadiness("parsed", null, "completed"), "needs_grade");
});

function document(): BvbImportDocument {
  return {
    schema_version: "0.1.0-draft",
    contract_status: "review-v2-not-approved",
    source: { system: "bilet_v_budushchee", document_type: "print_to_pdf", sample_or_upload_id: "t", file_name: null, page_count: 1 },
    student_context: { grade: 8, grade_provenance: "confirmed_by_user" },
    assessment_type: "Мои интересы",
    extraction_status: "parsed",
    environments: { agrarian: null, social: null, safety: 7.5, comfort: null, smart: null, business: null, creative: null, industrial: null, health: null },
    learning_profiles: { information_technology: null, humanities: null, economics: null, technical: null, arts_aesthetics: null, natural_sciences: null, defense_sports: null, physics_math: null },
    interests: { technology: null, nature: null, creativity: null, communication: null, business: null, helping: null, information: null, science: null, craft: null, protection: null },
    recommended_environments: ["safety"],
    environment_recommendation_status: "recommended",
    profile_recommendation_status: "undifferentiated",
    ugsn_recommendations: [],
    additional_education_recommendations: [],
    interest_descriptions: [],
    riasec: null,
    student_skill_levels: null,
    academic_performance_and_abilities: null,
    clarification_status: "pending",
    clarification_answers: [],
    missing_fields: [],
    review_notes: [],
  };
}

test("the Sofi adapter does not invent RIASEC, skills or academic performance", () => {
  const source = document();
  const answers = bvbDiagnosticAnswers(source);
  assert.equal(adapterKeepsAbsentMeasuresNull(source), true);
  assert.equal(answers.some((item) => item.questionId === "bvb_environment_safety" && item.answer === 7.5), true);
  assert.equal(answers.some((item) => String(item.questionId).includes("agrarian")), false);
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
  const outcome = await executeGenerate({ sessionId: "22222222-2222-4222-8222-222222222222", body: {}, deps });
  assert.equal(outcome.ok, false);
  if (!outcome.ok) {
    assert.equal(outcome.status, 409);
    assert.equal((outcome.details as { code?: string }).code, "clarifications_incomplete");
  }
  assert.equal(pipelineCalls, 0);
});

test("a completed BvB import reaches the pipeline without replacing a questionnaire diagnostic", async () => {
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
          profile: document(),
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
    pipeline: async ({ prepared }) => {
      assert.equal(prepared.normalizedAnswers.some((item) => item.questionId === "bvb_environment_safety" && item.original === 7.5), true);
      throw new Error("stop-before-model");
    },
  };
  const outcome = await executeGenerate({ sessionId: "22222222-2222-4222-8222-222222222222", body: {}, deps });
  assert.equal(outcome.ok, false);
  if (!outcome.ok) assert.equal(outcome.status, 502);
  assert.equal(seen.some((sql) => sql.includes("INSERT INTO diagnostics")), false);
  assert.equal(seen.some((sql) => sql.includes("INSERT INTO clarifications")), false);
});
