import type { BvbV31Readiness } from "../ai/bvb-import-v31.ts";

export const BVB_SCHEMA_VERSION = "0.3.1" as const;
export const BVB_CONTRACT_STATUS = "sa-01-02-v1.1" as const;

export const ENVIRONMENT_KEYS = [
  "agrarian",
  "social",
  "safety",
  "comfort",
  "smart",
  "business",
  "creative",
  "industrial",
  "health",
] as const;

export const LEARNING_PROFILE_KEYS = [
  "information_technology",
  "humanities",
  "economics",
  "technical",
  "arts_aesthetics",
  "natural_sciences",
  "defense_sports",
  "physics_math",
] as const;

export const INTEREST_KEYS = [
  "technology",
  "nature",
  "creativity",
  "communication",
  "business",
  "helping",
  "information",
  "science",
  "craft",
  "protection",
] as const;

export type EnvironmentKey = (typeof ENVIRONMENT_KEYS)[number];
export type LearningProfileKey = (typeof LEARNING_PROFILE_KEYS)[number];
export type InterestKey = (typeof INTEREST_KEYS)[number];

export type ScoreMap<K extends string> = Record<K, number | null>;

export type UgsnRecommendation = {
  code: string;
  name: string | null;
  similarity: number | null;
  occupation_examples: string[];
};

export type ExtractionStatus = "parsed" | "partial" | "manual_review_required" | "failed";
export type AssessmentType = "Мои интересы" | "Мой профиль" | "unknown";
export type GradeProvenance = "confirmed_by_user" | "school_system" | "unknown";
export type EnvironmentRecommendationStatus = "recommended" | "no_distinct_environment" | "unknown";
export type ProfileRecommendationStatus = "recommended" | "undifferentiated" | "unknown";
export type ClarificationStatus = "pending" | "completed";
export type ProfileReadiness = BvbV31Readiness;
export type BvbV31ClarificationAnswer = { question_id: string; values: string[]; custom_text: string | null };

export type BvbImportDocument = {
  schema_id?: string;
  extraction_notes?: string[];
  schema_version: typeof BVB_SCHEMA_VERSION | "0.1.0-draft";
  contract_status: typeof BVB_CONTRACT_STATUS | "review-v2-not-approved";
  profile_readiness?: BvbV31Readiness;
  source: {
    system: "bilet_v_budushchee";
    document_type: "print_to_pdf" | "scan_pdf" | "unknown";
    sample_or_upload_id: string;
    file_name: string | null;
    page_count: number;
  };
  student_context: {
    grade: number | null;
    grade_provenance: GradeProvenance;
    municipality?: string | null;
  };
  assessment_type: AssessmentType;
  extraction_status: ExtractionStatus;
  environments: ScoreMap<EnvironmentKey>;
  learning_profiles: ScoreMap<LearningProfileKey>;
  interests: ScoreMap<InterestKey>;
  recommended_environments: EnvironmentKey[];
  environment_recommendation_status: EnvironmentRecommendationStatus;
  profile_recommendation_status: ProfileRecommendationStatus;
  ugsn_recommendations: UgsnRecommendation[];
  additional_education_recommendations: string[];
  interest_descriptions: Array<{ category: string; text: string }>;
  riasec: null;
  student_skill_levels: null;
  academic_performance_and_abilities: null;
  clarification_status: ClarificationStatus;
  clarification_answers: unknown[];
  missing_fields: string[];
  review_notes: string[];
};

export const ABSENT_MEASURES = [
  "riasec",
  "student_skill_levels",
  "academic_performance_and_abilities",
] as const;

export const IMPORT_LIMITS = {
  maxBytes: 10 * 1024 * 1024,
  maxPages: 20,
} as const;

export const ENVIRONMENT_LABELS: Array<[string, EnvironmentKey]> = [
  ["Аграрная среда", "agrarian"],
  ["Социальная среда", "social"],
  ["Безопасная среда", "safety"],
  ["Комфортная среда", "comfort"],
  ["Умная среда", "smart"],
  ["Деловая среда", "business"],
  ["Креативная среда", "creative"],
  ["Индустриальная среда", "industrial"],
  ["Здоровая среда", "health"],
];

export const INTEREST_LABELS: Array<[string, InterestKey]> = [
  ["Техника", "technology"],
  ["Природа", "nature"],
  ["Творчество", "creativity"],
  ["Общение", "communication"],
  ["Бизнес", "business"],
  ["Помощь", "helping"],
  ["Информация", "information"],
  ["Наука", "science"],
  ["Мастерство", "craft"],
  ["Защита", "protection"],
];

/** Подписи радара по часовой стрелке, начиная сверху. Порядок виджета печати БвБ. */
export const RADAR_AXIS_ORDER: LearningProfileKey[] = [
  "information_technology",
  "humanities",
  "economics",
  "technical",
  "arts_aesthetics",
  "natural_sciences",
  "defense_sports",
  "physics_math",
];

export const PROFILE_CARD_PREFIXES: Array<[string, LearningProfileKey]> = [
  ["Информ.-технолог", "information_technology"],
  ["Гуманитар", "humanities"],
  ["Экономическ", "economics"],
  ["Техническ", "technical"],
  ["Художеств", "arts_aesthetics"],
  ["Художест", "arts_aesthetics"],
  ["Естественно-научн", "natural_sciences"],
  ["Оборонно-спортив", "defense_sports"],
  ["Физико-математ", "physics_math"],
];
