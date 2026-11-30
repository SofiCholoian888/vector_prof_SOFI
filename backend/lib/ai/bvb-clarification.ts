import { getClarificationQuestions } from "../catalog-data";
import { validateClarificationAnswers } from "../clarification";
import { sanitizeFreeText } from "./dossier";
import type { BvbImportedAnswer } from "./bvb-import";
import type { BvbSignalKind } from "./bvb-interpretation-schema";

const questionKinds = {
  agent_q1_likes: ["interest", "preferred_activity"],
  agent_q2_work_style: ["work_preference"],
  agent_q3_tasks: ["preferred_activity"],
  agent_q4_experience: ["experience"],
  agent_q5_format: [],
  agent_q6_constraints: [],
} as const satisfies Record<string, readonly BvbSignalKind[]>;

type QuestionId = keyof typeof questionKinds;

export type BvbClarificationFact = {
  questionId: QuestionId;
  selected: { value: string; label: string }[];
  customText?: string;
};

export function validateBvbClarifications(input: readonly BvbImportedAnswer[]) {
  const questions = getClarificationQuestions();
  const expected = Object.keys(questionKinds) as QuestionId[];
  if (questions.length !== expected.length ||
      expected.some((id) => !questions.some((question) => question.question_id === id))) {
    return { status: "invalid" as const, errors: ["Банк вопросов не соответствует шести уточнениям"] };
  }

  const errors = validateClarificationAnswers(input.map((item) => ({
    questionId: item.question_id,
    answer: { values: item.values, customText: item.custom_text ?? undefined },
  })), questions);
  const facts = new Map<QuestionId, BvbClarificationFact>();
  let ignoredText = false;

  for (const { question_id, values, custom_text } of input) {
    if (!Object.hasOwn(questionKinds, question_id)) continue;
    const id = question_id as QuestionId;
    const question = questions.find((item) => item.question_id === id)!;
    if (facts.has(id)) errors.push(`Повтор вопроса ${id}`);
    const selected = values.flatMap((value) => question.options.filter((option) => option.value === value));
    if (selected.some((option) => option.exclusive_with?.some((value) => values.includes(value)))) {
      errors.push(`Взаимоисключающие варианты в ${id}`);
    }
    // Keep the original text in the source. Only its bounded, checked projection goes to AI.
    const customText = custom_text ? sanitizeFreeText(custom_text) : null;
    ignoredText ||= Boolean(custom_text && !customText);
    facts.set(id, {
      questionId: id,
      selected: selected.map(({ value, label }) => ({ value, label })),
      ...(customText ? { customText } : {}),
    });
  }

  if (errors.length) return { status: "invalid" as const, errors };
  const missingQuestionIds = expected.filter((id) => !facts.has(id));
  return missingQuestionIds.length
    ? { status: "incomplete" as const, missingQuestionIds }
    : { status: "complete" as const, facts: [...facts.values()], ignoredText };
}

export function clarificationSignalKinds(fact: BvbClarificationFact): readonly BvbSignalKind[] {
  const hasContent = fact.customText || fact.selected.some(({ value }) => value !== "other" && value !== "none");
  return hasContent ? questionKinds[fact.questionId] : [];
}

export function clarificationRouteConstraints(facts: BvbClarificationFact[]): Record<string, string | boolean> {
  const format = facts.find(({ questionId }) => questionId === "agent_q5_format")?.selected[0]?.value;
  const selections = facts.find(({ questionId }) => questionId === "agent_q6_constraints")?.selected ?? [];
  return {
    ...(format && format !== "any" ? { format } : {}),
    ...Object.fromEntries(selections.filter(({ value }) => value !== "no_constraints").map(({ value }) => [value === "location" ? "place" : value, value === "location" ? "near_home" : true])),
  };
}
