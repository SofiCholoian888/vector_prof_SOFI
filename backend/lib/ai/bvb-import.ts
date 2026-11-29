import Ajv2020 from "ajv/dist/2020.js";
import reviewSchema from "@/data/contracts/bvb-import-review-v2.json" with { type: "json" };

export const BVB_IMPORT_CONTRACT = { id: reviewSchema.$id, status: "draft" } as const;

export const bvbScaleLabels = {
  environments: {
    agrarian: "Аграрная среда", social: "Социальная среда", safety: "Безопасная среда",
    comfort: "Комфортная среда", smart: "Умная среда", business: "Деловая среда",
    creative: "Креативная среда", industrial: "Индустриальная среда", health: "Здоровая среда",
  },
  learning_profiles: {
    information_technology: "Информационно-технологический профиль", humanities: "Гуманитарный профиль",
    economics: "Экономический профиль", technical: "Технический профиль",
    arts_aesthetics: "Художественно-эстетический профиль", natural_sciences: "Естественно-научный профиль",
    defense_sports: "Оборонно-спортивный профиль", physics_math: "Физико-математический профиль",
  },
  interests: {
    technology: "Техника", nature: "Природа", creativity: "Творчество", communication: "Общение",
    business: "Бизнес", helping: "Помощь", information: "Информация", science: "Наука",
    craft: "Мастерство", protection: "Защита",
  },
} as const satisfies {
  [Group in "environments" | "learning_profiles" | "interests"]:
    Record<keyof typeof reviewSchema.properties[Group]["properties"], string>;
};
export type BvbScaleGroup = keyof typeof bvbScaleLabels;
export const bvbScaleGroups = Object.keys(bvbScaleLabels) as BvbScaleGroup[];

export type BvbImportedAnswer = { question_id: string; values: string[]; custom_text?: string | null };
type Scales = { [Group in BvbScaleGroup]: Partial<Record<keyof typeof bvbScaleLabels[Group], number | null>> };

// Read view of the fields used by the adapter. The JSON Schema is the runtime contract.
export type BvbImport = Scales & {
  schema_version: typeof reviewSchema.properties.schema_version.const;
  assessment_type: "Мои интересы" | "Мой профиль" | "unknown";
  student_context: { grade: number | null; grade_provenance: "confirmed_by_user" | "school_system" | "unknown" };
  extraction_status: "parsed" | "partial" | "manual_review_required" | "failed";
  clarification_status: "pending" | "completed";
  clarification_answers: BvbImportedAnswer[];
  missing_fields: string[];
  riasec: null;
  student_skill_levels: null;
  academic_performance_and_abilities: null;
  recommended_environments: string[];
  environment_recommendation_status: "recommended" | "no_distinct_environment" | "unknown";
  profile_recommendation_status: "recommended" | "undifferentiated" | "unknown";
  ugsn_recommendations: Array<{ code: string; similarity: number | null; name?: string | null }>;
  additional_education_recommendations: string[];
};

// REVIEW V2 uses conditional subschemas with inherited types and 2020-12 min/maxContains.
const validate = new Ajv2020({ allErrors: true, strictTypes: false, strictRequired: false }).compile<BvbImport>(reviewSchema);

export function validateBvbImport(input: unknown) {
  return validate(input)
    ? { valid: true as const, source: structuredClone(input) }
    : { valid: false as const, errors: (validate.errors ?? []).map(({ instancePath, keyword, message }) =>
        ({ path: instancePath, keyword, message: message ?? "" })) };
}

export function readBvbScales(source: BvbImport, group: BvbScaleGroup) {
  const scores: Record<string, number | null | undefined> = source[group];
  return Object.entries(bvbScaleLabels[group]).map(([key, label]) => ({
    key, label, value: scores[key] ?? null, ref: `bvb:${group}.${key}`,
  }));
}
