import Ajv2020 from "ajv/dist/2020.js";
import reviewSchema from "@/data/contracts/bvb-import-review-v2.json" with { type: "json" };

import { bvbV31ReviewSchema, type BvbV31Readiness } from "./bvb-import-v31";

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
  schema_version: typeof reviewSchema.properties.schema_version.const | "0.3.1";
  profile_readiness?: BvbV31Readiness;
  assessment_type: "Мои интересы" | "Мой профиль" | "unknown";
  student_context: { grade: number | null; grade_provenance: "confirmed_by_user" | "school_system" | "unknown"; municipality?: string | null };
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
const validator = new Ajv2020({ allErrors: true, strictTypes: false, strictRequired: false });
const validateV2 = validator.compile<BvbImport>(reviewSchema);
const validateV31 = validator.compile<BvbImport>(bvbV31ReviewSchema());
const liveClarifications = bvbV31ReviewSchema().properties.clarification_answers;
const storedReviewSchema = {
  ...reviewSchema,
  $id: "urn:vector:bvb:internal:stored-review",
  properties: { ...reviewSchema.properties, clarification_answers: {
    ...liveClarifications,
    items: { oneOf: liveClarifications.items.oneOf.map((item) => {
      const question = item.properties.question_id.const;
      // The live form accepts bare 'other'. The dossier treats it as uninformative.
      if (question !== "agent_q1_likes" && question !== "agent_q3_tasks") return item;
      const liveItem = { ...item };
      delete liveItem.allOf;
      return liveItem;
    }) },
  } },
};
const validateStored = validator.compile<BvbImport>(storedReviewSchema);

export function validateBvbImport(input: unknown, options: { useV31Review?: boolean; storedImport?: boolean } = {}) {
  const validate = options.storedImport ? validateStored : options.useV31Review ? validateV31 : validateV2;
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
