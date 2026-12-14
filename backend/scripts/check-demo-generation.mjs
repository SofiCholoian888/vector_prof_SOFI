// Run the same pipeline as the worker, without writing sessions or recommendations.
// Only the 15 fixed synthetic inputs can be used. No files or answers from argv.
import { randomUUID } from "node:crypto";
import { getClarificationQuestions, getMockStudents } from "../lib/catalog-data.ts";
import { prepareSofiInput } from "../lib/sofi-adapter.ts";
import { runSofiPipeline } from "../lib/sofi-pipeline.ts";
import { readChatGateway } from "../lib/ai/gateway-env.ts";

const requested = process.argv[2] ?? "retrieval_only";
if (!["llm", "retrieval_only"].includes(requested)) throw new Error("Specify llm or retrieval_only");
if (requested === "llm" && !readChatGateway(process.env)) throw new Error("Chat gateway is not configured");
const students = getMockStudents();
if (students.length !== 15) throw new Error("Expected 15 bundled demo profiles");

const clarify = process.argv[3] === "--clarify-11";
const choices = { agent_q1_likes: "creative", agent_q2_work_style: "team", agent_q3_tasks: "creative",
  agent_q4_experience: "sports", agent_q5_format: "any", agent_q6_constraints: "no_constraints" };
let usedModel = false;
for (const student of students) {
  if (clarify && student.student_id !== 11) continue;
  const requestId = randomUUID();
  const prepared = prepareSofiInput({
    profile: { schoolGrade: student.grade, municipality: student.city },
    clarificationAnswers: clarify ? getClarificationQuestions().map(question => {
      const value = choices[question.question_id];
      if (!question.options.some(option => option.value === value)) throw new Error("Unknown synthetic clarification");
      return { questionId: question.question_id, answer: [value] };
    }) : [],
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
  usedModel ||= generation.mode === "llm" && diagnostics.requests > 0;
  // Profile 11 has only one signal without the optional follow-up questions.
  const valid = student.student_id === 11 && !clarify
    ? result.status === "low_signal" && !hypotheses.length && !diagnostics.requests
    : junior
    ? !hypotheses.length && interest_tags.length > 0 && activity_ids.length > 0
    : hypotheses.length === 5 && new Set(hypotheses.map(h => h.profession_id)).size === hypotheses.length &&
        hypotheses.every(h => h.evidence_refs?.length && h.why?.trim() && (student.grade >= 9 || !h.program_ids?.length));
  console.log(JSON.stringify({
    event: "demo_check", request_id: requestId, profile: student.student_id, grade: student.grade,
    requested, clarified: clarify, actual: generation.mode, retrieval: generation.retrievalMode, status: result.status,
    fallback: diagnostics.fallbackReason, calls: diagnostics.requests, validated: diagnostics.validatedHypotheses,
    supplemented: result.warnings?.includes("catalog_supplemented") ?? false,
    primary: Math.min(hypotheses.length, 3), alternatives: Math.max(hypotheses.length - 3, 0),
    interests: interest_tags.length, activities: activity_ids.length, valid,
  }));
  if (!valid || (requested === "retrieval_only" && diagnostics.requests)) process.exitCode = 1;
}
if (requested === "llm" && !usedModel) process.exitCode = 1;
