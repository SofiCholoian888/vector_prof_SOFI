import { z } from "zod";
import type { JsonSchemaResponseFormat } from "./ai/llm/client";

export const assistantResponseSchema = z.strictObject({
  profession_id: z.string().regex(/^prof_\d{3,4}$/),
  status: z.enum(["success", "insufficient_data", "needs_clarification"]),
  answer: z.string().max(1300),
  source_refs: z.array(z.string().regex(/^[CE][1-9]\d?$/)).max(5),
});

export const assistantResponseFormat: JsonSchemaResponseFormat = {
  type: "json_schema",
  json_schema: {
    name: "profession_assistant_v1",
    schema: z.toJSONSchema(assistantResponseSchema, { io: "input", target: "draft-7" }),
  },
};
