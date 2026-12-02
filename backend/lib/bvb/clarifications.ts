import { getClarificationQuestions } from "../catalog-data.ts";
import { validateClarificationAnswers } from "../clarification.ts";

export type ClarificationAnswerInput = {
  questionId: string;
  answer: unknown;
};

export type ClarificationCheck =
  | { ok: true; answers: ClarificationAnswerInput[] }
  | { ok: false; status: number; code: string; message: string; missingQuestionIds: string[] };

const LIVE_QUESTION_IDS = () => getClarificationQuestions().map((question) => question.question_id);

/**
 * Шесть вопросов берутся из backend/data/agent_clarification.json.
 * REVIEW V2 не включает no_constraints у q6, действующая анкета включает.
 * Анкета не меняется: проверка идёт по живому контракту.
 */
export function checkBvbClarifications(answers: ClarificationAnswerInput[], { allowPartial = false } = {}): ClarificationCheck {
  const expected = LIVE_QUESTION_IDS();
  const ids = answers.map((item) => item.questionId);
  const duplicate = ids.find((id, index) => ids.indexOf(id) !== index);
  if (duplicate) {
    return {
      ok: false,
      status: 422,
      code: "duplicate_question",
      message: "Clarification answers contain a duplicate question",
      missingQuestionIds: expected.filter((id) => !ids.includes(id)),
    };
  }
  const missingQuestionIds = expected.filter((id) => !ids.includes(id));
  const unknown = ids.filter((id) => !expected.includes(id));
  if (unknown.length || answers.length === 0 || (!allowPartial && missingQuestionIds.length)) {
    return {
      ok: false,
      status: 422,
      code: "clarifications_incomplete",
      message: "All six clarification answers are required",
      missingQuestionIds,
    };
  }
  const errors = validateClarificationAnswers(answers);
  if (errors.length) {
    return {
      ok: false,
      status: 422,
      code: "invalid_clarification",
      message: "Invalid clarification answers",
      missingQuestionIds: [],
    };
  }
  return { ok: true, answers };
}

export function missingClarificationIds(answeredIds: string[]): string[] {
  const answered = new Set(answeredIds);
  return LIVE_QUESTION_IDS().filter((id) => !answered.has(id));
}
