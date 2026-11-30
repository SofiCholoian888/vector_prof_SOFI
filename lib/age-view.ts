export type GradeBand = "1-5" | "6-8" | "9-11";

export function gradeBand(grade: number): GradeBand {
  if (!Number.isInteger(grade) || grade < 1 || grade > 11) {
    throw new Error("grade must be an integer from 1 to 11");
  }
  if (grade <= 5) return "1-5";
  if (grade <= 8) return "6-8";
  return "9-11";
}

export function showsProfessions(grade: number): boolean {
  return gradeBand(grade) !== "1-5";
}

export function showsEducationPrograms(grade: number): boolean {
  return gradeBand(grade) === "9-11";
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
  const hasAvailableStep = options.some((item) =>
    Boolean(item) && typeof item === "object" && Boolean((item as { available?: unknown }).available)
  );
  return hasTrials || hasAvailableStep;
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
