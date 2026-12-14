export type GenerationPresentation =
  | { ok: true; pending?: false; fallback: boolean; body: Record<string, unknown>; notice: string | null }
  | { ok: true; pending: true; fallback: false; body: Record<string, unknown>; notice: null; requestId: string; retryAfterMs: number }
  | { ok: false; message: string };

const CATALOG_NOTICE = "Рекомендации собраны по каталогу: ответ модели сейчас не использован. Результат сохранён.";
export const DEFAULT_GENERATION_ERROR = "Не удалось собрать рекомендации. Попробуй ещё раз.";
export const GENERATION_RATE_LIMITED = "Сейчас слишком много запросов. Подожди минуту и повтори.";
export const GENERATION_SESSION_EXPIRED = "Срок действия сессии истёк. Начни диагностику заново.";
const PROXY_FAILURE = "Сервис рекомендаций временно недоступен. Попробуй ещё раз.";
const IDEMPOTENCY_CONFLICT = "Этот запрос уже использован с другими ответами. Запусти генерацию ещё раз.";
const DIAGNOSTIC_REQUIRED = "Сначала заполни диагностику. Повторная генерация не запускалась.";
const GRADE_REQUIRED = "Сначала укажи класс. Повторная генерация не запускалась.";
const OTHER_CONFLICT = "Запрос отклонён. Повторная генерация не запускалась.";

export type GenerationConflictKind = "idempotency" | "diagnostic" | "grade" | "other";

export function generationConflictKind(payload: unknown): GenerationConflictKind {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "other";
  const details = (payload as { details?: unknown }).details;
  if (!details || typeof details !== "object" || Array.isArray(details)) return "other";
  const record = details as { jobStatus?: unknown; code?: unknown };
  if (record.jobStatus === "conflict" || record.code === "idempotency_conflict") return "idempotency";
  if (record.code === "diagnostic_required") return "diagnostic";
  if (record.code === "school_grade_required") return "grade";
  return "other";
}

function generationMode(body: Record<string, unknown>): unknown {
  const generation = body.generation;
  if (generation && typeof generation === "object" && "mode" in generation) {
    return (generation as { mode?: unknown }).mode;
  }
  return body.model;
}

export function presentGeneration(
  status: number,
  payload: unknown,
  parsedJson: boolean
): GenerationPresentation {
  if (!parsedJson || !payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, message: PROXY_FAILURE };
  }
  const body = payload as Record<string, unknown>;
  const code = (body.details as { errorCode?: unknown } | null)?.errorCode;
  const tier = (body.generation as { tier?: unknown } | null)?.tier;
  const emptyReplay = status === 201 && (tier === "5-8" || tier === "9-11")
    && Array.isArray(body.hypotheses) && !body.hypotheses.length;
  if (status === 502 || emptyReplay) {
    const reason = emptyReplay ? body.recommendationStatus : code;
    if (reason === "low_signal") return { ok: false, message: "Пока мало ответов для подбора направлений. Вернись к анкете и расскажи подробнее о своих интересах." };
    if (reason === "no_match" || emptyReplay) return { ok: false, message: "В каталоге пока нет близких совпадений. Попробуй уточнить, какие занятия тебе интересны." };
    if (reason === "retrieval_unavailable") return { ok: false, message: PROXY_FAILURE };
  }
  if (status === 201) {
    const fallback = generationMode(body) === "retrieval_only";
    return { ok: true, fallback, body, notice: fallback ? CATALOG_NOTICE : null };
  }
  if (status === 202 && typeof body.requestId === "string") {
    const retryAfterMs = typeof body.retryAfterMs === "number" ? body.retryAfterMs : 2000;
    return { ok: true, pending: true, fallback: false, body, notice: null, requestId: body.requestId, retryAfterMs };
  }
  if (status === 409) {
    const kind = generationConflictKind(body);
    if (kind === "idempotency") return { ok: false, message: IDEMPOTENCY_CONFLICT };
    if (kind === "diagnostic") return { ok: false, message: DIAGNOSTIC_REQUIRED };
    if (kind === "grade") return { ok: false, message: GRADE_REQUIRED };
    return { ok: false, message: OTHER_CONFLICT };
  }
  if (status === 429) return { ok: false, message: (body.details && typeof body.details === "object" && (body.details as {code?: unknown}).code === "queue_full") ? "Сейчас «Вектор» помогает сразу многим ребятам. Твои ответы сохранены! Подожди немного — проходить тест заново не нужно." : GENERATION_RATE_LIMITED };
  return { ok: false, message: DEFAULT_GENERATION_ERROR };
}
