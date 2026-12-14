import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { getMockStudents } from "../catalog-data";
import { prepareSofiInput, type AnswerValue, type PreparedSofiInput } from "../sofi-adapter";
import type { ChatResponse } from "./llm/client";

// Never rely on a caller-supplied "demo" flag. Any custom text, clarifications,
// different city or imported document must keep the raw response private.
export function syntheticProfileId(prepared: PreparedSofiInput): number | undefined {
  if (process.env.SOFI_LOG_SYNTHETIC_RESPONSES !== "true") return;
  let students;
  try {
    students = getMockStudents();
  } catch {
    // Diagnostic fixtures are optional on the worker. Fail closed without logging content.
    return;
  }
  return students.find(student => {
    if (student.grade !== prepared.student.school_grade) return false;
    const canonical = prepareSofiInput({
      profile: { schoolGrade: student.grade, municipality: student.city },
      diagnosticAnswers: Object.entries(student.answers).map(([questionId, answer]) => ({
        questionId, answer: answer as AnswerValue, questionnaire: student.questionnaire_name,
      })),
    });
    return isDeepStrictEqual(canonical, prepared);
  })?.student_id;
}

function safeContent(text: string) {
  // A gateway can accidentally return credentials or contact details in a message.
  const secrets = [process.env.LLM_API_KEY, process.env.AI_API_KEY, process.env.api_key];
  if (secrets.some(secret => secret && text.includes(secret)) ||
      /bearer\s|api[_-]?key|password|authorization|secret|token|[\w.+-]+@[\w.-]+\.|(?:\d[ ()+-]*){10}|[a-z0-9_=-]{32,}/i.test(text)) {
    return "[redacted]";
  }
  return text.slice(0, 12000);
}

export function diagnosticRequestId(requestId?: string) {
  return requestId && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(requestId)
    ? requestId : randomUUID();
}

export function recommendationLogger(promptVersion: string, requestId?: string, syntheticId?: number) {
  const request_id = diagnosticRequestId(requestId);
  return (response: ChatResponse, attempt: number) => {
    const usage = response.usage as Record<string, unknown> | undefined;
    const tokens = (key: string) => Number.isSafeInteger(usage?.[key]) ? usage?.[key] : null;
    const reason = response.finishReason;
    console.info(JSON.stringify({
      event: "sofi_chat_response", request_id, prompt_version: promptVersion, attempt,
      finish_reason: reason && ["stop", "length", "content_filter", "tool_calls", "function_call"].includes(reason) ? reason : null,
      usage: { prompt_tokens: tokens("prompt_tokens"), completion_tokens: tokens("completion_tokens"), total_tokens: tokens("total_tokens") },
      ...(syntheticId && process.env.SOFI_LOG_SYNTHETIC_RESPONSES === "true"
        ? { synthetic_profile: syntheticId, content: safeContent(response.text) } : {}),
    }));
  };
}
