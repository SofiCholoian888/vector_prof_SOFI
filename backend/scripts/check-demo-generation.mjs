// Run the same pipeline as the worker, without writing sessions or recommendations.
// Only the 15 fixed synthetic inputs can be used. No files or answers from argv.
import { randomUUID } from "node:crypto";
import { getMockStudents } from "../lib/catalog-data.ts";
import { prepareSofiInput } from "../lib/sofi-adapter.ts";
import { runSofiPipeline } from "../lib/sofi-pipeline.ts";
import { readChatGateway } from "../lib/ai/gateway-env.ts";

const requested = process.argv[2] ?? "retrieval_only";
if (!["llm", "retrieval_only"].includes(requested)) throw new Error("Specify llm or retrieval_only");
if (requested === "llm" && !readChatGateway(process.env)) throw new Error("Chat gateway is not configured");
const students = getMockStudents();
if (students.length !== 15) throw new Error("Expected 15 bundled demo profiles");

for (const student of students) {
  const requestId = randomUUID();
  const prepared = prepareSofiInput({
    profile: { schoolGrade: student.grade, municipality: student.city },
    diagnosticAnswers: Object.entries(student.answers).map(([questionId, answer]) => ({
      questionId, answer, questionnaire: student.questionnaire_name,
    })),
  });
  const result = await runSofiPipeline({ prepared, professions: [], requestId }, {
    retrievalOnly: requested === "retrieval_only",
  });
  const { generation, hypotheses = [], interest_tags = [], activity_ids = [] } = result;
  const { diagnostics } = generation;
  const junior = student.grade <= 5;
  const valid = junior
    ? !hypotheses.length && interest_tags.length > 0 && activity_ids.length > 0
    : hypotheses.length > 0
      ? hypotheses.length <= 5 && new Set(hypotheses.map(h => h.profession_id)).size === hypotheses.length &&
        hypotheses.every(h => h.evidence_refs?.length && h.why?.trim() && (student.grade >= 9 || !h.program_ids?.length))
      : ["low_signal", "no_match"].includes(result.status);
  console.log(JSON.stringify({
    event: "demo_check", request_id: requestId, profile: student.student_id, grade: student.grade,
    requested, actual: generation.mode, retrieval: generation.retrievalMode, status: result.status,
    fallback: diagnostics.fallbackReason, calls: diagnostics.requests, validated: diagnostics.validatedHypotheses,
    supplemented: result.warnings?.includes("catalog_supplemented") ?? false,
    primary: Math.min(hypotheses.length, 3), alternatives: Math.max(hypotheses.length - 3, 0),
    interests: interest_tags.length, activities: activity_ids.length, valid,
  }));
  if (!valid || (requested === "retrieval_only" && diagnostics.requests)) process.exitCode = 1;
}
