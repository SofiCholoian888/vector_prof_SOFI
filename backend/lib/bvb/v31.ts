import {
  ENVIRONMENT_KEYS,
  INTEREST_KEYS,
  LEARNING_PROFILE_KEYS,
  type BvbImportDocument,
  type BvbV31ClarificationAnswer,
  type ExtractionStatus,
  type ProfileReadiness,
} from "./contract.ts";

const SCORE_MIN = 1;
const SCORE_MAX = 10;

export function isCompleteScoreBlock(scores: Record<string, number | null | undefined>, keys: readonly string[]): boolean {
  return keys.every((key) => {
    const score = scores[key];
    return typeof score === "number" && Number.isFinite(score) && score >= SCORE_MIN && score <= SCORE_MAX;
  });
}

export function deriveBvbV31Readiness(input: {
  extraction_status: ExtractionStatus;
  assessment_type: string;
  student_context: { grade: number | null; grade_provenance: string };
  clarification_status: "pending" | "completed";
  environments: Record<string, number | null | undefined>;
  interests: Record<string, number | null | undefined>;
  learning_profiles: Record<string, number | null | undefined>;
}): ProfileReadiness {
  const completeEnvironments = isCompleteScoreBlock(input.environments, ENVIRONMENT_KEYS);
  const completeInterests = isCompleteScoreBlock(input.interests, INTEREST_KEYS);
  const completeProfiles = isCompleteScoreBlock(input.learning_profiles, LEARNING_PROFILE_KEYS);
  if (
    input.extraction_status === "failed"
    || input.extraction_status === "manual_review_required"
    || input.assessment_type === "unknown"
    || (!completeInterests && !completeEnvironments && !completeProfiles)
  ) {
    return "insufficient_data";
  }
  const { grade, grade_provenance } = input.student_context;
  if (grade == null || !Number.isInteger(grade) || grade < 6 || grade > 11 || grade_provenance === "unknown") {
    return "needs_grade";
  }
  if (input.clarification_status !== "completed") return "needs_clarification";
  return completeInterests ? "ready" : "ready_limited";
}

export function liveAnswerToV31(questionId: string, answer: unknown): BvbV31ClarificationAnswer {
  if (typeof answer === "string") {
    return { question_id: questionId, values: [answer], custom_text: null };
  }
  const record = answer && typeof answer === "object" && !Array.isArray(answer)
    ? answer as Record<string, unknown>
    : {};
  const rawValues = Array.isArray(record.values) ? record.values : [];
  const values = rawValues.filter((value): value is string => typeof value === "string");
  const custom = record.custom_text ?? record.customText;
  return {
    question_id: questionId,
    values,
    custom_text: typeof custom === "string" ? custom : null,
  };
}

export function attachV31Fields(
  document: Omit<BvbImportDocument, "profile_readiness"> & { profile_readiness?: ProfileReadiness },
): BvbImportDocument {
  const profile_readiness = deriveBvbV31Readiness(document);
  return {
    ...document,
    schema_version: "0.3.1",
    schema_id: "urn:vector:bvb:import:v3.1:2026-11-27",
    student_context: {
      ...document.student_context,
      municipality: document.student_context.municipality ?? null,
    },
    profile_readiness,
    extraction_notes: document.extraction_notes ?? document.review_notes,
  };
}
