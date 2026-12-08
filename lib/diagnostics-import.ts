/**
 * FE-02 · Импорт диагностики «Билет в будущее» (SA-02).
 *
 * Здесь живёт только контракт: лимиты, разбор ответа сервера и тексты ошибок.
 * Никаких «успешных» локальных исходов нет: если сервер не подтвердил импорт,
 * интерфейс обязан показать это и предложить обычную диагностику.
 *
 * Контракт (backend/lib/assistant-api.ts — соседняя фича, импорт пока не поднят):
 *   POST   /api/diagnostics/import            multipart, поле `file`, X-Session-ID
 *   GET    /api/diagnostics/import/{importId}
 *   POST   /api/diagnostics/import/{importId}/retry
 *   DELETE /api/diagnostics/import/{importId}
 * Ответ: { importId, status, extractionStatus, profileReadiness, error?, code?, details? }
 */

export const IMPORT_LIMITS = {
  maxBytes: 10 * 1024 * 1024,
  maxPages: 20,
  field: "file",
  accept: "application/pdf,.pdf",
  maxRetries: 2,
} as const;

export type ImportStatus = "queued" | "processing" | "completed" | "failed";
export type ExtractionStatus = "parsed" | "partial" | "manual_review_required" | "failed";
export type ProfileReadiness =
  | "ready"
  | "ready_limited"
  | "needs_grade"
  | "needs_clarification"
  | "insufficient_data";

export type BvbPreliminaryResult = {
  unreadLearningProfile: string;
  reportInterests: string[];
  selectedActivities: string[];
  nextStep: string;
};

export type DiagnosticsImport = {
  importId: string;
  status: ImportStatus;
  extractionStatus: ExtractionStatus;
  profileReadiness: ProfileReadiness;
  error?: string;
  code?: string;
  details?: Record<string, unknown>;
  extractionError?: string;
  sourceExpiresAt?: string | null;
  extractionRetriesRemaining?: number;
  clarificationStatus?: "pending" | "completed";
  confirmedGrade?: number;
  preliminaryResult?: BvbPreliminaryResult;
};

export type ImportOutcome =
  | { kind: "imported"; import: DiagnosticsImport }
  | { kind: "rejected"; message: string; code?: string }
  | { kind: "unavailable"; message: string };

export type FileCheck = { ok: true } | { ok: false; message: string };

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 МБ";
  const megabytes = bytes / (1024 * 1024);
  if (megabytes >= 1) return `${megabytes.toFixed(megabytes >= 10 ? 0 : 1).replace(".", ",")} МБ`;
  return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

/** Дешёвая локальная проверка до отправки: тип и размер видны сразу. */
export function checkPdfFile(file: { name: string; size: number; type?: string }): FileCheck {
  const name = typeof file.name === "string" ? file.name : "";
  const looksPdf = /\.pdf$/i.test(name) || file.type === "application/pdf";
  if (!looksPdf) {
    return { ok: false, message: "Это не PDF. Примите документ «Билет в будущее» в формате PDF." };
  }
  if (file.size <= 0) {
    return { ok: false, message: "Файл пустой. Проверьте, что документ сохранился полностью." };
  }
  if (file.size > IMPORT_LIMITS.maxBytes) {
    return {
      ok: false,
      message: `Файл больше ${formatBytes(IMPORT_LIMITS.maxBytes)}. Сожмите PDF или загрузите только нужные страницы.`,
    };
  }
  return { ok: true };
}

const STATUSES: ImportStatus[] = ["queued", "processing", "completed", "failed"];
const EXTRACTIONS: ExtractionStatus[] = ["parsed", "partial", "manual_review_required", "failed"];
const READINESS: ProfileReadiness[] = [
  "ready",
  "ready_limited",
  "needs_grade",
  "needs_clarification",
  "insufficient_data",
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function parseBvbPreliminaryResult(value: unknown): BvbPreliminaryResult | null {
  const result = asRecord(value);
  if (!result) return null;
  const { unreadLearningProfile, reportInterests, selectedActivities, nextStep } = result;
  if (typeof unreadLearningProfile !== "string" || !unreadLearningProfile.trim() ||
      typeof nextStep !== "string" || !nextStep.trim() ||
      !Array.isArray(reportInterests) || !reportInterests.every((item) => typeof item === "string") ||
      !Array.isArray(selectedActivities) || !selectedActivities.every((item) => typeof item === "string")) return null;
  return { unreadLearningProfile, reportInterests, selectedActivities, nextStep };
}

export function parseImportBody(value: unknown): DiagnosticsImport | null {
  const body = asRecord(value);
  if (!body) return null;
  const importId = typeof body.importId === "string" ? body.importId.trim() : "";
  if (!importId) return null;
  const status = STATUSES.includes(body.status as ImportStatus) ? (body.status as ImportStatus) : null;
  if (!status) return null;
  const preliminaryResult = body.profileReadiness === "ready" || body.profileReadiness === "ready_limited"
    ? parseBvbPreliminaryResult(body.preliminaryResult)
    : null;
  return {
    importId,
    status,
    extractionStatus: EXTRACTIONS.includes(body.extractionStatus as ExtractionStatus)
      ? (body.extractionStatus as ExtractionStatus)
      : "failed",
    profileReadiness: READINESS.includes(body.profileReadiness as ProfileReadiness)
      ? (body.profileReadiness as ProfileReadiness)
      : "insufficient_data",
    ...(typeof body.extractionError === "string" ? { extractionError: body.extractionError } : {}),
    ...(typeof body.sourceExpiresAt === "string" || body.sourceExpiresAt === null ? { sourceExpiresAt: body.sourceExpiresAt } : {}),
    ...(typeof body.extractionRetriesRemaining === "number" ? { extractionRetriesRemaining: body.extractionRetriesRemaining } : {}),
    ...(body.clarificationStatus === "pending" || body.clarificationStatus === "completed" ? { clarificationStatus: body.clarificationStatus } : {}),
    ...(typeof body.confirmedGrade === "number" ? { confirmedGrade: body.confirmedGrade } : {}),
    ...(typeof body.error === "string" ? { error: body.error } : {}),
    ...(typeof body.code === "string" ? { code: body.code } : {}),
    ...(asRecord(body.details) ? { details: asRecord(body.details) as Record<string, unknown> } : {}),
    ...(preliminaryResult ? { preliminaryResult } : {}),
  };
}

/** Тексты по кодам SA-02. Незнакомый код не прячем — показываем нейтрально. */
export function importErrorText(status: number, code?: string): string {
  switch (code) {
    case "source_file_expired":
      return "Срок хранения PDF истёк. Загрузи файл снова. Сохранённые ответы останутся в профиле.";
    case "retry_limit_exceeded":
      return "Обе попытки использованы. Можно загрузить PDF снова.";
    case "extraction_failed":
      return "Чтение файла прервалось. Его можно повторить, пока PDF хранится на сервере.";
    case "password_protected":
      return "PDF защищён паролем. Сохрани копию без пароля и загрузи её.";
    case "unsupported_media_type":
      return "Сервер принимает только PDF. Проверьте формат файла и выберите документ заново.";
    case "password_protected":
      return "PDF защищён паролем. Сохрани документ без защиты и загрузи заново.";
    case "empty_pdf":
      return "PDF пустой. Выбери исходный отчёт.";
    case "corrupted_pdf":
      return "Файл повреждён и не читается. Откройте его на устройстве или скачайте документ заново.";
    case "not_bvb_document":
      return "Это не документ «Билет в будущее». Загрузите результат диагностики БвБ или пройдите анкету здесь.";
    case "scan_not_supported":
      return "В PDF нет текстового слоя — похоже, это скан. Импорт возможен только для текстовых документов.";
    case "file_too_large":
      return `Файл больше ${formatBytes(IMPORT_LIMITS.maxBytes)} или в нём больше ${IMPORT_LIMITS.maxPages} страниц.`;
    case "source_file_expired":
      return "Исходный PDF не хранится на сервере. Выбери файл и загрузи его заново.";
    case "grade_required":
    case "grade_invalid":
    case "grade_conflict":
      return "Проверь класс: импорт поддерживает 6–11 классы. Если класс изменился, начни новый импорт.";
    case "rate_limited":
      return "Слишком много попыток импорта. Подождите немного и повторите.";
    default:
      break;
  }
  if (status === 401) return "Не удалось подтвердить сессию. Войди в аккаунт или начни диагностику заново.";
  if (status === 403 || status === 410) return "Сессия недоступна или истекла. Начни диагностику заново.";
  if (status === 413) return `Файл слишком большой: до ${formatBytes(IMPORT_LIMITS.maxBytes)} и до ${IMPORT_LIMITS.maxPages} страниц.`;
  if (status === 415) return "Сервер принимает только PDF.";
  if (status === 422) return "Документ не удалось разобрать. Проверьте файл или пройдите анкету.";
  if (status === 429) return "Слишком много попыток. Подождите и повторите.";
  return "Не удалось импортировать документ. Попробуйте ещё раз или пройдите анкету.";
}

const UNAVAILABLE_MESSAGE =
  "Импорт PDF временно недоступен. Попробуй позже или пройди обычную анкету.";

/**
 * Ответ сервера → исход. 404/405/501/502/503 и не-JSON успешный ответ означают,
 * что функция ещё не развёрнута; выдавать их за ошибку пользователя нельзя.
 */
export function readImportResponse(status: number, body: unknown, fallbackError?: string): ImportOutcome {
  if ([405, 501, 502, 503].includes(status)) {
    return { kind: "unavailable", message: UNAVAILABLE_MESSAGE };
  }
  if (status === 404) return asRecord(body) ? {kind:"rejected",message:"Сессия или документ не найдены. Начни импорт заново."} : {kind:"unavailable",message:UNAVAILABLE_MESSAGE};
  // Тело с понятным SA-02 кодом важнее кода статуса: пользователю нужен совет.
  const maybeError = asRecord(body);
  if (status >= 400 && maybeError && typeof maybeError.code === "string") {
    return {
      kind: "rejected",
      message: importErrorText(status, maybeError.code),
      code: maybeError.code,
    };
  }
  // 5xx без кода — это сбой или ещё не развёрнутый маршрут, а не ошибка в файле.
  if (status >= 500) return { kind: "unavailable", message: UNAVAILABLE_MESSAGE };
  const record = asRecord(body);
  const code = typeof record?.code === "string" ? record.code : undefined;
  if (!record) {
    if (status >= 200 && status < 300) return { kind: "unavailable", message: UNAVAILABLE_MESSAGE };
    return {
      kind: "rejected",
      message: status === 0 ? "Нет связи с сервером. Проверьте интернет и повторите." : importErrorText(status, code),
      ...(code ? { code } : {}),
    };
  }
  const parsed = parseImportBody(record);
  if (status >= 200 && status < 300 && parsed) return { kind: "imported", import: parsed };
  if (status >= 200 && status < 300 && !parsed) return { kind: "unavailable", message: UNAVAILABLE_MESSAGE };
  const serverMessage = typeof record.error === "string" && record.error.trim() ? record.error.trim() : "";
  return {
    kind: "rejected",
    message: serverMessage || fallbackError || importErrorText(status, code),
    ...(code ? { code } : {}),
  };
}

export function statusLabel(status: ImportStatus): string {
  switch (status) {
    case "queued":
      return "В очереди на обработку";
    case "processing":
      return "Читаем документ";
    case "completed":
      return "Документ обработан";
    case "failed":
      return "Обработать не удалось";
  }
}

export function extractionLabel(status: ExtractionStatus): string {
  switch (status) {
    case "parsed":
      return "Текст распознан полностью";
    case "partial":
      return "Часть данных распознана";
    case "manual_review_required":
      return "Нужна ручная проверка";
    case "failed":
      return "Данные не извлечены";
  }
}

export function readinessLabel(readiness: ProfileReadiness): string {
  switch (readiness) {
    case "ready":
      return "Профиль готов к рекомендациям";
    case "ready_limited":
      return "Профиль готов частично";
    case "needs_grade":
      return "Нужно указать класс";
    case "needs_clarification":
      return "Нужно ответить на уточнения";
    case "insufficient_data":
      return "Данных недостаточно";
  }
}

/** Что делать дальше — показываем только действия, которые действительно существуют. */
export function readinessActions(readiness: ProfileReadiness): string[] {
  switch (readiness) {
    case "ready":
      return ["Продолжить к уточняющим вопросам", "Проверить распознанные ответы"];
    case "ready_limited":
      return ["Ответить на уточняющие вопросы", "Проверить распознанные ответы"];
    case "needs_grade":
      return ["Указать класс вручную", "Продолжить с анкетой"];
    case "needs_clarification":
      return ["Ответить на 6 уточняющих вопросов", "Продолжить с анкетой"];
    case "insufficient_data":
      return ["Пройти анкету заново", "Проверить документ"];
  }
}

export function canRetry(current: DiagnosticsImport | null, attempts: number): boolean {
  if (!current) return false;
  if (current.sourceExpiresAt === null || (current.sourceExpiresAt && Date.parse(current.sourceExpiresAt) <= Date.now())) return false;
  if ((current.extractionRetriesRemaining ?? IMPORT_LIMITS.maxRetries - attempts) <= 0) return false;
  return current.status === "failed" || ["failed", "manual_review_required"].includes(current.extractionStatus);
}

export function importPath(importId?: string, action?: "retry" | "retry-extraction" | "retry-analysis" | "clarifications"): string {
  const base = "/api/diagnostics/import";
  if (!importId) return base;
  return `${base}/${encodeURIComponent(importId)}${action ? `/${action}` : ""}`;
}
