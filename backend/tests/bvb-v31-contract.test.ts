import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  ENVIRONMENT_KEYS,
  INTEREST_KEYS,
  LEARNING_PROFILE_KEYS,
  type BvbImportDocument,
} from "../lib/bvb/contract.ts";
import { deriveBvbV31Readiness, liveAnswerToV31 } from "../lib/bvb/v31.ts";
import { adapterKeepsAbsentMeasuresNull, bvbDiagnosticAnswers } from "../lib/bvb/adapter.ts";
import { checkBvbClarifications } from "../lib/bvb/clarifications.ts";

const reviewV2 = JSON.parse(
  readFileSync(new URL("../data/contracts/bvb-import-review-v2.json", import.meta.url), "utf8"),
) as {
  $id: string;
  properties: {
    environments: { properties: Record<string, unknown> };
    learning_profiles: { properties: Record<string, unknown> };
    interests: { properties: Record<string, unknown> };
  };
};

const six = [
  { questionId: "agent_q1_likes", answer: { values: ["tech"] } },
  { questionId: "agent_q2_work_style", answer: "solo" },
  { questionId: "agent_q3_tasks", answer: "analytical" },
  { questionId: "agent_q4_experience", answer: { values: ["none"] } },
  { questionId: "agent_q5_format", answer: "any" },
  { questionId: "agent_q6_constraints", answer: { values: ["no_constraints"] } },
];

function scores<K extends string>(keys: readonly K[], fill: number | null, patch: Partial<Record<K, number | null>> = {}) {
  return Object.fromEntries(keys.map((key) => [key, Object.hasOwn(patch, key) ? patch[key]! : fill])) as Record<K, number | null>;
}

function v31Document(overrides: Partial<BvbImportDocument> = {}): BvbImportDocument {
  const base: BvbImportDocument = {
    schema_version: "0.3.1",
    schema_id: "urn:vector:bvb:import:v3.1:2026-11-27",
    source: { system: "bilet_v_budushchee", document_type: "print_to_pdf", sample_or_upload_id: "g10", file_name: null, page_count: 8 },
    student_context: { grade: 10, grade_provenance: "confirmed_by_user", municipality: null },
    assessment_type: "Мои интересы",
    extraction_status: "partial",
    environments: scores(ENVIRONMENT_KEYS, 5),
    learning_profiles: scores(LEARNING_PROFILE_KEYS, 6, { humanities: null }),
    interests: scores(INTEREST_KEYS, 4, { science: 9 }),
    recommended_environments: ["creative"],
    environment_recommendation_status: "recommended",
    profile_recommendation_status: "recommended",
    ugsn_recommendations: [{ code: "09.00.00", name: null, similarity: 0.7, occupation_examples: [] }],
    additional_education_recommendations: [],
    interest_descriptions: [],
    riasec: null,
    student_skill_levels: null,
    academic_performance_and_abilities: null,
    profile_readiness: "needs_clarification",
    clarification_status: "completed",
    clarification_answers: six.map((item) => liveAnswerToV31(item.questionId, item.answer)),
    missing_fields: ["learning_profiles.humanities", "riasec", "student_skill_levels", "academic_performance_and_abilities"],
    review_notes: [],
    extraction_notes: [],
  };
  const merged = { ...base, ...overrides };
  return { ...merged, profile_readiness: deriveBvbV31Readiness(merged) };
}

test("REVIEW V2 field names match the nine environments, eight profiles and ten interests", () => {
  assert.deepEqual(Object.keys(reviewV2.properties.environments.properties), [...ENVIRONMENT_KEYS]);
  assert.deepEqual(Object.keys(reviewV2.properties.learning_profiles.properties), [...LEARNING_PROFILE_KEYS]);
  assert.deepEqual(Object.keys(reviewV2.properties.interests.properties), [...INTEREST_KEYS]);
});

test("V3.1 keeps a missing grade-10 humanities score as null and still becomes ready", () => {
  const document = v31Document();
  assert.equal(document.schema_version, "0.3.1");
  assert.equal(document.schema_id, "urn:vector:bvb:import:v3.1:2026-11-27");
  assert.equal(document.learning_profiles.humanities, null);
  assert.equal(document.extraction_status, "partial");
  assert.equal(document.profile_readiness, "ready");
  assert.equal(document.riasec, null);
  assert.equal(document.student_skill_levels, null);
  assert.equal(document.academic_performance_and_abilities, null);
  const answers = bvbDiagnosticAnswers(document);
  assert.equal(answers.some((item) => item.questionId === "bvb_learning_profile_humanities"), false);
  assert.equal(adapterKeepsAbsentMeasuresNull(document), true);
});

test("V3.1 ready_limited requires an incomplete interest block and another complete block", () => {
  const limited = v31Document({
    interests: scores(INTEREST_KEYS, null, { technology: 8 }),
  });
  assert.equal(limited.profile_readiness, "ready_limited");
  const blocked = v31Document({
    extraction_status: "parsed",
    environments: scores(ENVIRONMENT_KEYS, 5),
    learning_profiles: scores(LEARNING_PROFILE_KEYS, 6),
    interests: scores(INTEREST_KEYS, 4),
    profile_readiness: "ready_limited",
  });
  assert.equal(blocked.profile_readiness, "ready");
});

test("grades stay 6-11, q6 no_constraints is valid, and live answers map to Sofia values[]", () => {
  assert.equal(v31Document({ student_context: { grade: 5, grade_provenance: "confirmed_by_user", municipality: null } }).profile_readiness, "needs_grade");
  assert.equal(checkBvbClarifications(six).ok, true);
  const q6 = liveAnswerToV31("agent_q6_constraints", { values: ["no_constraints"] });
  assert.deepEqual(q6, { question_id: "agent_q6_constraints", values: ["no_constraints"], custom_text: null });
  const q2 = liveAnswerToV31("agent_q2_work_style", "solo");
  assert.deepEqual(q2.values, ["solo"]);
});

test("mock Sofi adapter consumes V3.1 without calling an LLM or inventing RIASEC", () => {
  const document = v31Document();
  const llmCalls: unknown[] = [];
  const mockSofi = (input: BvbImportDocument) => {
    if (input.riasec != null || input.student_skill_levels != null || input.academic_performance_and_abilities != null) {
      return { ok: false as const, reason: "invented_measures" };
    }
    const readiness = deriveBvbV31Readiness(input);
    if (readiness === "needs_clarification" || readiness === "needs_grade" || readiness === "insufficient_data") {
      return { ok: false as const, reason: readiness, llmCalls };
    }
    return {
      ok: true as const,
      readiness,
      answers: bvbDiagnosticAnswers(input),
      llmCalls,
    };
  };
  const result = mockSofi(document);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.readiness, "ready");
    assert.equal(result.answers.some((item) => /riasec|skill|academic/i.test(item.questionId)), false);
  }
  assert.equal(llmCalls.length, 0);
});
