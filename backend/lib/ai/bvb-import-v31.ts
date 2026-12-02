import reviewV2 from "@/data/contracts/bvb-import-review-v2.json" with { type: "json" };

export const BVB_V31_REVIEW = { id: "urn:vector:bvb:import:v3.1:2026-11-27", status: "reproduced_review" } as const;
export const v31Readiness = ["ready", "ready_limited", "needs_grade", "needs_clarification", "insufficient_data"] as const;
export type BvbV31Readiness = typeof v31Readiness[number];

export function deriveBvbV31Readiness(input: {
  extraction_status: string;
  assessment_type: string;
  student_context: { grade: number | null; grade_provenance: string };
  clarification_status: string;
  environments: object;
  interests: object;
  learning_profiles: object;
}): BvbV31Readiness {
  const complete = (group: "environments" | "interests" | "learning_profiles") => {
    const scores = input[group] as Record<string, unknown>;
    return Object.keys(reviewV2.properties[group].properties).every((key) => {
      const score = scores[key];
      return typeof score === "number" && Number.isFinite(score) && score >= 1 && score <= 10;
    });
  };
  const completeInterests = complete("interests");
  if (input.extraction_status === "failed" || input.extraction_status === "manual_review_required" ||
      input.assessment_type === "unknown" || (!completeInterests && !complete("environments") && !complete("learning_profiles"))) {
    return "insufficient_data";
  }
  const { grade, grade_provenance } = input.student_context;
  if (grade == null || !Number.isInteger(grade) || grade < 6 || grade > 11 || grade_provenance === "unknown") return "needs_grade";
  if (input.clarification_status !== "completed") return "needs_clarification";
  return completeInterests ? "ready" : "ready_limited";
}

// SA-01/02 §§2.2–2.3 and SA-01/02 v1.1 §3 specify changes to REVIEW V2.
// Preserve the original V2 file and derive the review schema for the internal adapter.
export function bvbV31ReviewSchema() {
  const schema = structuredClone(reviewV2);
  const { properties } = schema;
  const groups = ["environments", "learning_profiles", "interests"] as const;
  const complete = Object.fromEntries(groups.map((group) => {
    const keys = Object.keys(properties[group].properties);
    return [`${group}_complete`, { required: keys, properties: Object.fromEntries(keys.map((key) => [key, { type: "number" }])) }];
  }));
  const ref = (group: typeof groups[number]) => ({ $ref: `#/$defs/${group}_complete` });
  const on = (key: string, value: object, rules: object) => ({
    if: { properties: { [key]: value }, required: [key] }, then: rules,
  });
  const q6 = properties.clarification_answers.items.oneOf.find((item) => item.properties.question_id.const === "agent_q6_constraints");
  if (!q6 || !q6.allOf) throw new Error("Missing clarification rule in the V2 schema");
  q6.properties.values.maxItems = 6;
  q6.properties.values.items.enum.push("no_constraints");
  const q6Index = properties.clarification_answers.items.oneOf.indexOf(q6);
  const clarificationAnswers = {
    ...properties.clarification_answers,
    items: { oneOf: properties.clarification_answers.items.oneOf.map((item, index) => index !== q6Index ? item : {
      ...q6,
      allOf: [...q6.allOf, { not: { properties: { values: { contains: { const: "no_constraints" }, minItems: 2 } }, required: ["values"] } }],
    }) },
  };
  const unchanged = schema.allOf.filter((rule) => !("extraction_status" in rule.if.properties));
  return {
    ...schema,
    title: "Vector BvB Import V3.1 (reproduced review from SA-01/02)",
    $id: BVB_V31_REVIEW.id,
    description: "Review implementation of the SA-01/02 patches. Original REVIEW V2 remains available.",
    $defs: complete,
    required: [...schema.required, "profile_readiness"],
    properties: {
      ...properties,
      schema_version: { const: "0.3.1" },
      profile_readiness: { enum: v31Readiness },
      student_context: { ...properties.student_context, properties: {
        ...properties.student_context.properties, municipality: { type: ["string", "null"] },
      } },
      ugsn_recommendations: { ...properties.ugsn_recommendations, items: {
        ...properties.ugsn_recommendations.items, required: ["code"],
      } },
      extraction_notes: { type: "array", items: { type: "string" } },
      clarification_answers: clarificationAnswers,
    },
    allOf: [
      ...unchanged,
      on("extraction_status", { const: "parsed" }, { properties: {
        ...Object.fromEntries(groups.map((group) => [group, ref(group)])),
        assessment_type: { enum: ["Мои интересы", "Мой профиль"] },
      } }),
      on("extraction_status", { const: "failed" }, { properties: { profile_readiness: { const: "insufficient_data" } } }),
      on("profile_readiness", { enum: ["ready", "ready_limited"] }, { properties: {
        student_context: { properties: { grade: { type: "integer" }, grade_provenance: { enum: ["confirmed_by_user", "school_system"] } } },
        clarification_status: { const: "completed" },
      } }),
      on("profile_readiness", { const: "ready" }, { properties: { interests: ref("interests") } }),
      on("profile_readiness", { const: "ready_limited" }, {
        properties: { interests: { not: ref("interests") } },
        anyOf: [{ properties: { learning_profiles: ref("learning_profiles") } }, { properties: { environments: ref("environments") } }],
      }),
    ],
  };
}
