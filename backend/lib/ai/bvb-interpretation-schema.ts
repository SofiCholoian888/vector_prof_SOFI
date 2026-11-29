import { z } from "zod";

import type { JsonSchemaResponseFormat } from "./llm/client";

export const BVB_INTERPRETATION_VERSION = "1.0.0";

const SignalKind = z.enum([
  "interest",
  "preferred_activity",
  "learning_preference",
  "experience",
  "work_preference",
]);

export type BvbSignalKind = z.infer<typeof SignalKind>;

const evidenceRef = z.string().min(1).max(160);
const description = z.string().min(1).max(500);

export const bvbInterpretationSchema = z.strictObject({
  schemaVersion: z.literal(BVB_INTERPRETATION_VERSION),
  profileSummary: z.string().min(1).max(1000),
  summaryEvidenceRefs: z.array(evidenceRef).min(1).max(12),
  signals: z.array(z.strictObject({
    kind: SignalKind,
    description,
    evidenceRefs: z.array(evidenceRef).min(1).max(8),
  })).max(16),
  contradictions: z.array(z.strictObject({
    description,
    evidenceRefs: z.array(evidenceRef).min(2).max(8),
  })).max(8),
});

export type BvbModelInterpretation = z.infer<typeof bvbInterpretationSchema>;

// Generate the provider contract from the very same schema used on the server.
export const bvbInterpretationResponseFormat: JsonSchemaResponseFormat = {
  type: "json_schema",
  json_schema: {
    name: "bvb_interpretation_v1",
    schema: z.toJSONSchema(bvbInterpretationSchema, { io: "input", target: "draft-7" }),
  },
};
