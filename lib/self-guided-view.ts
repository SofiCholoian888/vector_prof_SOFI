/**
 * FE-12 · Самостоятельные пробы (self-guided steps).
 *
 * Бэкенд уже отдаёт задания: `GET /api/self-guided-steps?professionId=&grade=`
 * и `GET /api/self-guided-steps/{stepId}` (backend/lib/self-guided-steps.ts).
 * Здесь — нормализация ответа и тексты ошибок; сеть отдаёт lib/self-guided-steps.ts.
 *
 * Важно: это не региональная проба. Задание выполняется самостоятельно,
 * без организатора и записи, поэтому в интерфейсе оно помечается отдельно.
 */

export type SelfGuidedStep = {
  stepId: string;
  title: string;
  professionId: string;
  professionName: string;
  task: string;
  gradeBand: "5-8" | "9-11" | null;
  gradeTasks: { band: "5-8" | "9-11"; task: string }[];
  resultArtifact: string;
  materials: string;
  safetyRule: string;
  contentOrigin: string;
  resourceUrl: string | null;
  relatedTrialId: string | null;
  trialConnection: string;
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Только https-ссылки без учётных данных: остальное не показываем. */
function safeUrl(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function normalizeSelfGuidedStep(value: unknown): SelfGuidedStep | null {
  const body = record(value);
  if (!body) return null;
  const stepId = text(body.step_id);
  const title = text(body.title);
  if (!stepId || !title) return null;

  const band = body.grade_band === "5-8" || body.grade_band === "9-11" ? body.grade_band : null;
  const gradeTasks: SelfGuidedStep["gradeTasks"] = [];
  const task58 = text(body.grade_5_8_task);
  const task911 = text(body.grade_9_11_task);
  if (task58) gradeTasks.push({ band: "5-8", task: task58 });
  if (task911) gradeTasks.push({ band: "9-11", task: task911 });
  const task = text(body.task) || (band === "9-11" ? task911 : band === "5-8" ? task58 : task58 || task911);
  if (!task) return null;

  return {
    stepId,
    title,
    professionId: text(body.profession_id),
    professionName: text(body.profession_name),
    task,
    gradeBand: band,
    gradeTasks,
    resultArtifact: text(body.result_artifact),
    materials: text(body.materials),
    safetyRule: text(body.safety_rule),
    contentOrigin: text(body.content_origin),
    resourceUrl: safeUrl(body.verified_educational_resource_url),
    relatedTrialId: text(body.related_existing_trial_id) || null,
    trialConnection: text(body.existing_trial_connection),
  };
}

export function normalizeSelfGuidedList(value: unknown): SelfGuidedStep[] {
  const body = record(value);
  const rows = Array.isArray(body?.data) ? body.data : Array.isArray(value) ? value : [];
  return rows.map(normalizeSelfGuidedStep).filter((item): item is SelfGuidedStep => Boolean(item));
}

/** Карточки профессий и самостоятельные пробы показываются с 6 класса. */
export function selfGuidedSupported(grade: number): boolean {
  return Number.isInteger(grade) && grade >= 6 && grade <= 11;
}

export function selfGuidedErrorText(status: number, code?: string): string {
  const error = (code || "").toLowerCase();
  if (status === 400 && error === "grade_not_supported") {
    return "Для этого класса самостоятельные пробы пока не описаны.";
  }
  if (status === 400) return "Не удалось определить класс для подбора задания.";
  if (status === 404 || error === "step_not_found" || error === "profession_not_found") {
    return "Для этой профессии самостоятельное задание пока не опубликовано.";
  }
  if (status === 429) return "Слишком много запросов. Подожди немного и обнови блок.";
  if (status === 503 || status >= 500) return "Задания временно недоступны. Остальные разделы профессии работают.";
  return "Не удалось загрузить самостоятельное задание.";
}

/** Безопасное поведение при ошибке: блок не должен ломать профиль профессии. */
export function selfGuidedEmptyReason(status: number, code?: string): "hide" | "message" {
  const error = (code || "").toLowerCase();
  if (status === 404 || error === "profession_not_found" || error === "grade_not_supported") return "hide";
  if (status === 400 && error === "invalid_profession_id") return "hide";
  return "message";
}
