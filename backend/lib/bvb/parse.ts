import {
  ABSENT_MEASURES,
  BVB_CONTRACT_STATUS,
  BVB_SCHEMA_VERSION,
  ENVIRONMENT_KEYS,
  INTEREST_KEYS,
  LEARNING_PROFILE_KEYS,
  type BvbImportDocument,
  type EnvironmentKey,
  type ExtractionStatus,
  type GradeProvenance,
  type InterestKey,
  type LearningProfileKey,
  type ScoreMap,
} from "./contract.ts";
import { PdfReadError, readPdf } from "./pdf-document.ts";
import { readLearningProfiles } from "./parse-radar.ts";
import { extractTextFields } from "./parse-text.ts";
import { deriveBvbV31Readiness } from "../ai/bvb-import-v31.ts";

export type ParseBvbInput = {
  bytes: Uint8Array;
  declaredType?: string | null;
  uploadId: string;
  fileName?: string | null;
  grade: number | null;
  gradeProvenance: GradeProvenance;
};

export async function parseBvbPdf(input: ParseBvbInput): Promise<BvbImportDocument> {
  const pdf = await readPdf(input.bytes, input.declaredType);
  const text = extractTextFields(pdf.items);
  const radar = readLearningProfiles(pdf.images);
  if (!text.recognized) {
    throw new PdfReadError("not_bvb_document", "This is not a Bilet v Budushchee result", 422);
  }

  const environments = fillScores(ENVIRONMENT_KEYS, text.environments);
  const interests = fillScores(INTEREST_KEYS, text.interests);
  const learningProfiles = fillScores(LEARNING_PROFILE_KEYS, radar.scores);
  const missing = [
    ...ABSENT_MEASURES,
    "clarification_answers",
    ...missingScoreFields("environments", environments),
    ...missingScoreFields("learning_profiles", learningProfiles),
    ...missingScoreFields("interests", interests),
  ];
  if (!radar.reliable && !radar.unreadAxis) missing.push("learning_profiles");
  const completeEnvironments = ENVIRONMENT_KEYS.every((key) => environments[key] != null);
  const completeInterests = INTEREST_KEYS.every((key) => interests[key] != null);
  const completeProfiles = radar.reliable && LEARNING_PROFILE_KEYS.every((key) => learningProfiles[key] != null);
  const extractionStatus = statusFor(completeEnvironments, completeInterests, completeProfiles, Boolean(radar.unreadAxis), text.assessmentType);
  const notes = [
    "Класс берётся только из подтверждения пользователя или системы, не из имени файла.",
    "RIASEC, навыки ученика и успеваемость в PDF не измеряются и сохраняются как null.",
  ];
  if (radar.unreadAxis) {
    notes.push(`После повторного чтения один балл остался неразборчивым (learning_profiles.${radar.unreadAxis}).`);
  } else if (!radar.reliable) {
    notes.push("Диаграмма профилей обучения не распознана надёжно: значения не подставлены.");
  }
  const document: BvbImportDocument = {
    schema_version: BVB_SCHEMA_VERSION,
    contract_status: BVB_CONTRACT_STATUS,
    source: {
      system: "bilet_v_budushchee",
      document_type: "print_to_pdf",
      sample_or_upload_id: input.uploadId,
      file_name: input.fileName ?? null,
      page_count: pdf.pageCount,
    },
    student_context: {
      grade: input.grade,
      grade_provenance: input.grade == null ? "unknown" : input.gradeProvenance,
    },
    assessment_type: text.assessmentType,
    extraction_status: extractionStatus,
    environments,
    learning_profiles: learningProfiles,
    interests,
    recommended_environments: text.recommendedEnvironments,
    environment_recommendation_status: text.environmentStatus,
    profile_recommendation_status: text.profileStatus,
    ugsn_recommendations: text.ugsn,
    additional_education_recommendations: text.additionalEducation,
    interest_descriptions: [],
    riasec: null,
    student_skill_levels: null,
    academic_performance_and_abilities: null,
    clarification_status: "pending",
    clarification_answers: [],
    missing_fields: [...new Set(missing)],
    review_notes: notes,
  };
  return { ...document, profile_readiness: deriveBvbV31Readiness(document) };
}

export function isPdfReadError(error: unknown): error is PdfReadError {
  return error instanceof PdfReadError;
}

function fillScores<K extends string>(keys: readonly K[], found: Partial<Record<K, number>>): ScoreMap<K> {
  return Object.fromEntries(keys.map((key) => [key, found[key] ?? null])) as ScoreMap<K>;
}

function missingScoreFields<K extends string>(block: string, scores: ScoreMap<K>): string[] {
  return Object.entries(scores)
    .filter((entry) => entry[1] == null)
    .map(([key]) => `${block}.${key}`);
}

function statusFor(
  environments: boolean,
  interests: boolean,
  profiles: boolean,
  isolatedUnreadAxis: boolean,
  assessmentType: BvbImportDocument["assessment_type"],
): ExtractionStatus {
  if (assessmentType === "unknown") return "failed";
  if (environments && interests && profiles) return "parsed";
  if (!profiles && !isolatedUnreadAxis) return environments || interests ? "manual_review_required" : "failed";
  return environments || interests || profiles ? "partial" : "failed";
}

export type { EnvironmentKey, InterestKey, LearningProfileKey };
