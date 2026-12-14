export type ChoiceQuestion = {type: string; max_selections?: number; options: {value: string; exclusive_with?: string[]}[]};
export function toggleClarificationChoice(question: ChoiceQuestion, current: number[], option: number): number[] {
 const chosen = question.options[option];
 if (!chosen) return current;
 if (question.type !== "multi_choice") return [option];
 if (current.includes(option)) return current.filter(x => x !== option);
 const compatible = current.filter(index => {
  const existing = question.options[index];
  return existing && !(chosen.exclusive_with?.includes(existing.value) || existing.exclusive_with?.includes(chosen.value));
 });
 return compatible.length >= (question.max_selections ?? question.options.length) ? compatible : [...compatible, option];
}
