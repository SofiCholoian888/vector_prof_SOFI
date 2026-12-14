import agePolicy from "@/config/age_policy.json" with { type: "json" };
import type { JsonSchemaResponseFormat } from "./llm/client";
import promptManifest from "@/prompts/manifest.json" with { type: "json" };

type JsonSchema = Record<string, unknown>;

const stringSchema: JsonSchema = { type: "string" };
const stringArraySchema: JsonSchema = {
  type: "array",
  items: stringSchema,
};

function objectSchema(
  properties: Record<string, JsonSchema>,
  required: string[] = Object.keys(properties)
): JsonSchema {
  return {
    type: "object",
    properties,
    required,
    additionalProperties: false,
  };
}

const evidenceRefsSchema: JsonSchema = {
  type: "array",
  items: stringSchema,
};

const industrySchema = objectSchema({
  industry_id: stringSchema,
  why: stringSchema,
  evidence_refs: evidenceRefsSchema,
});

const activityLinkSchema = objectSchema({
  type: stringSchema,
  evidence_refs: evidenceRefsSchema,
});

function hypothesisSchema(isSeniorTrack: boolean): JsonSchema {
  return objectSchema({
    profession_id: stringSchema,
    industry_id: stringSchema,
    why: stringSchema,
    evidence_refs: evidenceRefsSchema,
    activity_links: {
      type: "array",
      items: activityLinkSchema,
    },
    match_strength: {
      type: "string",
      enum: ["strong", "moderate", "weak"],
    },
    what_to_try: stringSchema,
    trial_ids: stringArraySchema,
    ...(isSeniorTrack
      ? {
          program_ids: stringArraySchema,
          watch_out: stringSchema,
        }
      : {}),
  });
}

function recommendationSchema(
  tier: "1-5" | "6-8" | "9-11",
  schemaVersion: string
): JsonSchema {
  const maxItems = agePolicy.tiers.find((policy) => policy.id === tier)?.max_items;
  const common = {
    schema_version: { type: "string", enum: [schemaVersion] },
    status: {
      type: "string",
      enum: ["ok", "low_signal", "no_match"],
    },
    summary: stringSchema,
    next_step: stringSchema,
    warnings: stringArraySchema,
  };

  if (tier === "1-5") {
    return objectSchema({
      ...common,
      interest_tags: {
        type: "array",
        maxItems,
        items: objectSchema({
          industry_id: stringSchema,
          tag: stringSchema,
          why: stringSchema,
          evidence_refs: evidenceRefsSchema,
        }),
      },
      activity_ids: stringArraySchema,
    });
  }

  return objectSchema({
    ...common,
    industries: { type: "array", items: industrySchema },
    hypotheses: {
      type: "array",
      maxItems,
      items: hypothesisSchema(tier === "9-11"),
    },
    ...(tier === "9-11" ? { path_note: stringSchema } : {}),
  });
}

export function getRecommendationResponseFormat(
  tier: "1-5" | "6-8" | "9-11"
): JsonSchemaResponseFormat {
  const schemaVersion = promptManifest[tier].schema.split("@")[1];
  if (!schemaVersion) throw new Error(`Не настроена версия схемы для тира ${tier}`);
  return {
    type: "json_schema",
    json_schema: {
      name: `navigator_${tier.replace("-", "_")}`,
      schema: recommendationSchema(tier, schemaVersion),
    },
  };
}
