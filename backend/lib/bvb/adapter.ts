import {
  ENVIRONMENT_KEYS,
  BVB_SCHEMA_VERSION,
  INTEREST_KEYS,
  LEARNING_PROFILE_KEYS,
  type BvbImportDocument,
} from "./contract.ts";
import { deriveBvbV31Readiness } from "../ai/bvb-import-v31.ts";
import { prepareBvbProfile } from "../ai/bvb-profile-adapter.ts";
import type { BvbImportedAnswer } from "../ai/bvb-import.ts";
import { checkBvbClarifications, type ClarificationAnswerInput } from "./clarifications.ts";

export function storedBvbAnswers(answers: ClarificationAnswerInput[]): BvbImportedAnswer[] {
  return answers.map(({ questionId, answer }) => {
    const form = answer && typeof answer === "object" && !Array.isArray(answer) && "values" in answer ? answer : null;
    const values = form ? form.values : Array.isArray(answer) ? answer : [answer];
    return {
      question_id: questionId,
      values: Array.isArray(values) ? values.filter((value): value is string => typeof value === "string") : [],
      ...(form && "customText" in form && typeof form.customText === "string" ? { custom_text: form.customText } : {}),
    };
  });
}

export function bvbV31Artifact(document: BvbImportDocument, answers: BvbImportedAnswer[]) {
  const { contract_status, review_notes, interest_descriptions, ...source } = document;
  const input = { ...source, schema_version: BVB_SCHEMA_VERSION, clarification_answers: answers, extraction_notes: review_notes };
  return { ...input, profile_readiness: deriveBvbV31Readiness(input) };
}

export function prepareStoredBvbProfile(document: unknown, answers: ClarificationAnswerInput[], municipality: string) {
  if (!document || typeof document !== "object" || Array.isArray(document)) return null;
  const check = checkBvbClarifications(answers);
  if (!check.ok) return null;
  const report = document as BvbImportDocument;
  if (report.schema_version !== BVB_SCHEMA_VERSION && report.schema_version !== "0.1.0-draft") return null;
  const input = bvbV31Artifact({ ...report, clarification_status: "completed",
    missing_fields: report.missing_fields.filter((field) => field !== "clarification_answers"),
  }, storedBvbAnswers(check.answers));
  return prepareBvbProfile(input, municipality, {
    useV31Review: true, storedImport: report.schema_version === "0.1.0-draft",
  });
}

export type BvbDiagnosticAnswer = {
  questionId: string;
  answer: number | string;
  questionnaire: "bvb_import";
};

/**
 * Передаёт в существующий pipeline только то, что PDF действительно содержит.
 * RIASEC, навыки и успеваемость не создаются. Промпты Софьи не меняются:
 * модель видит числовые ответы bvb_* и должна опираться только на них.
 */
export function bvbDiagnosticAnswers(document: BvbImportDocument): BvbDiagnosticAnswer[] {
  const answers: BvbDiagnosticAnswer[] = [];
  for (const key of ENVIRONMENT_KEYS) {
    const score = document.environments[key];
    if (score == null) continue;
    answers.push({ questionId: `bvb_environment_${key}`, answer: score, questionnaire: "bvb_import" });
  }
  for (const key of LEARNING_PROFILE_KEYS) {
    const score = document.learning_profiles[key];
    if (score == null) continue;
    answers.push({ questionId: `bvb_learning_profile_${key}`, answer: score, questionnaire: "bvb_import" });
  }
  for (const key of INTEREST_KEYS) {
    const score = document.interests[key];
    if (score == null) continue;
    answers.push({ questionId: `bvb_interest_${key}`, answer: score, questionnaire: "bvb_import" });
  }
  if (document.recommended_environments.length) {
    answers.push({
      questionId: "bvb_recommended_environments",
      answer: document.recommended_environments.join(","),
      questionnaire: "bvb_import",
    });
  }
  if (document.profile_recommendation_status !== "unknown") {
    answers.push({
      questionId: "bvb_profile_recommendation_status",
      answer: document.profile_recommendation_status,
      questionnaire: "bvb_import",
    });
  }
  for (const item of document.ugsn_recommendations) {
    if (item.similarity == null) continue;
    const name = item.name ? `${item.name} ` : "";
    answers.push({
      questionId: `bvb_ugsn_${item.code}`,
      answer: `${name}similarity ${item.similarity}`,
      questionnaire: "bvb_import",
    });
  }
  return answers;
}

export function adapterKeepsAbsentMeasuresNull(document: BvbImportDocument): boolean {
  return document.riasec === null
    && document.student_skill_levels === null
    && document.academic_performance_and_abilities === null
    && bvbDiagnosticAnswers(document).every((item) => !/riasec|skill|academic|успева/i.test(item.questionId));
}
