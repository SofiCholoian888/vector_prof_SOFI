import golden from "./golden-imports.json" with { type: "json" };
import { bvbScaleGroups, readBvbScales, validateBvbImport, type BvbImport } from "../../../lib/ai/bvb-import";

export const goldenImports = golden;
const selected: Record<number, [string[], string[], string[], string[], string[], string[]]> = {
  6: [["tech"], ["team"], ["hands_on"], ["robotics"], ["any"], ["needs_helper"]],
  7: [["nature"], ["solo"], ["analytical"], ["none"], ["offline"], ["location"]],
  8: [["creative"], ["hybrid"], ["creative"], ["art"], ["online"], ["free_only"]],
  9: [["data"], ["solo"], ["analytical"], ["prog"], ["any"], ["time_limit"]],
  10: [["nature", "tech"], ["hybrid"], ["analytical"], ["robotics"], ["offline"], ["needs_helper"]],
  11: [["business", "creative"], ["lead"], ["communicative"], ["volunteer"], ["any"], ["can_pay"]],
};
const questionIds = ["agent_q1_likes", "agent_q2_work_style", "agent_q3_tasks", "agent_q4_experience", "agent_q5_format", "agent_q6_constraints"] as const;

export function completeGolden(grade: number): BvbImport {
  const fixture = validateBvbImport(golden.find(({ expected_import }) => expected_import.student_context.grade === grade)?.expected_import);
  if (!fixture.valid) throw new Error(`Invalid golden profile for grade ${grade}`);
  return {
    ...fixture.source,
    clarification_status: "completed",
    clarification_answers: questionIds.map((question_id, index) => ({ question_id, values: [...selected[grade][index]] })),
    missing_fields: fixture.source.missing_fields.filter((field) => field !== "clarification_answers"),
  };
}

export const masks = {
  B0: bvbScaleGroups,
  B1: ["environments"],
  B2: ["interests"],
  B3: ["learning_profiles"],
  B4: ["environments", "interests"],
  B5: ["interests", "learning_profiles"],
  B6: ["environments", "learning_profiles"],
  B7: [],
  B8: [],
} as const;

export type Ablation = keyof typeof masks;

export function maskProfile(source: BvbImport, ablation: Ablation): BvbImport {
  const masked = structuredClone(source);
  if (ablation === "B0") return masked;
  const retained: readonly string[] = masks[ablation];
  masked.extraction_status = "partial";
  for (const group of bvbScaleGroups) {
    if (retained.includes(group)) continue;
    masked.missing_fields.push(...readBvbScales(masked, group).map(({ ref }) => ref.slice(4)));
    masked[group] = {};
  }
  if (!retained.includes("environments")) {
    masked.recommended_environments = [];
    masked.environment_recommendation_status = "unknown";
  }
  if (!retained.includes("learning_profiles")) masked.profile_recommendation_status = "unknown";
  if (ablation !== "B7") masked.ugsn_recommendations = [];
  masked.additional_education_recommendations = [];
  return masked;
}
