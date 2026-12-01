/**
 * Возрастные тиры (SA-01 v1.1): 1–5 / 6–8 / 9–11.
 *
 * 5 класс вынесен в младший тир: по SA-01 v1.1 ему не показывают
 * профессиональные гипотезы — только интересы и кружки/активности.
 * Источник истины на клиенте — эта функция; тексты и показ блоков
 * должны выводиться из неё, а не из числовых литералов по коду.
 */
export type GradeBand = "1-5" | "6-8" | "9-11";

export const GRADE_BANDS: ReadonlyArray<{ band: GradeBand; label: string; min: number; max: number }> = [
  { band: "1-5", label: "1–5 классы", min: 1, max: 5 },
  { band: "6-8", label: "6–8 классы", min: 6, max: 8 },
  { band: "9-11", label: "9–11 классы", min: 9, max: 11 },
];

export function gradeBand(grade: number): GradeBand {
  if (!Number.isInteger(grade) || grade < 1 || grade > 11) {
    throw new Error("grade must be an integer from 1 to 11");
  }
  if (grade <= 5) return "1-5";
  if (grade <= 8) return "6-8";
  return "9-11";
}

/** Текстовая подпись тира для интерфейса. */
export function gradeBandLabel(grade: number): string {
  return GRADE_BANDS.find((item) => item.band === gradeBand(grade))?.label ?? "";
}

/** Младший тир: интересы и активности, без профессиональных гипотез. */
export function showsProfessions(grade: number): boolean {
  return gradeBand(grade) !== "1-5";
}

export function showsEducationPrograms(grade: number): boolean {
  return gradeBand(grade) === "9-11";
}

/** Пояснение «что показываем» для баннеров и подсказок. */
export function bandExplanation(grade: number): string {
  const band = gradeBand(grade);
  if (band === "1-5") {
    return "Для 1–5 классов показываем только интересы и активности. Профессии, колледжи и вузы появятся позже.";
  }
  if (band === "6-8") {
    return "Для 6–8 классов показываем профессии, пробы и кружки. Вузы, колледжи и образовательные программы появятся в 9 классе.";
  }
  return "Для 9–11 классов доступен полный набор: профессии, пробы, программы колледжей и вузов, региональные возможности.";
}

export function interestCards(tags: unknown): Array<{ label: string; why: string }> {
  if (!Array.isArray(tags)) return [];
  const cards = new Map<string, string>();
  for (const tag of tags) {
    const label = (typeof tag === "string" ? tag : typeof tag?.tag === "string" ? tag.tag : "").trim();
    if (!label || cards.get(label)) continue;
    cards.set(label, typeof tag?.why === "string" ? tag.why.trim() : "");
  }
  return Array.from(cards, ([label, why]) => ({ label, why }));
}

export function interestLabels(tags: unknown): string[] {
  return interestCards(tags).map(({ label }) => label);
}

export function hasActionableRoute(result: { hypotheses?: unknown; nextStepOptions?: unknown } | null | undefined): boolean {
  const hypotheses = Array.isArray(result?.hypotheses) ? result.hypotheses : [];
  const options = Array.isArray(result?.nextStepOptions) ? result.nextStepOptions : [];
  const hasTrials = hypotheses.some((item) =>
    Boolean(item) && typeof item === "object" && Array.isArray((item as { trials?: unknown }).trials) && (item as { trials: unknown[] }).trials.length > 0
  );
  const hasOptions = options.some((item) =>
    Boolean(item) && typeof item === "object" && (item as { available?: unknown }).available === true
  );
  return hasTrials || hasOptions;
}

export function activityTitles(activities: unknown): Array<{ id: string; title: string }> {
  if (!Array.isArray(activities)) return [];
  const seen = new Set<string>();
  return activities.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const id = "id" in item && typeof item.id === "string" ? item.id : "";
    const title = "title" in item && typeof item.title === "string" ? item.title.trim() : "";
    if (!id || !title || seen.has(id) || title === id) return [];
    seen.add(id);
    return [{ id, title }];
  });
}
