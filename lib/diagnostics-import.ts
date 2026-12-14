/** Browser-side validation and response mapping for «Билет в будущее». */
export const IMPORT_LIMITS = {
  maxBytes: 10 * 1024 * 1024,
  maxPages: 20,
  field: "file",
  accept: "application/pdf,.pdf",
} as const;

export type ImportStatus = "queued" | "processing" | "completed" | "failed";
export type ExtractionStatus = "parsed" | "partial" | "manual_review_required" | "failed";
export type ProfileReadiness =
  | "ready"
  | "ready_limited"
  | "needs_grade"
  | "needs_clarification"
  | "insufficient_data";

export type DiagnosticsImport = {
  importId: string;
  status: ImportStatus;
  extractionStatus: ExtractionStatus;
  profileReadiness: ProfileReadiness;
  grade: number | null;
  documentGrade: number | null;
  profileGrade: number | null;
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
    return { ok: false, message: "Выбери отчёт «Билет в будущее» в формате PDF." };
  }
  if (file.size <= 0) {
    return { ok: false, message: "Файл пустой. Скачай отчёт заново." };
  }
  if (file.size > IMPORT_LIMITS.maxBytes) {
    return {
      ok: false,
      message: `Файл больше ${formatBytes(IMPORT_LIMITS.maxBytes)}. Выбери отчёт меньшего размера.`,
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

export function parseImportBody(value: unknown): DiagnosticsImport | null {
  const body = asRecord(value);
  if (!body) return null;
  const importId = typeof body.importId === "string" ? body.importId.trim() : "";
  if (!importId) return null;
  const status = STATUSES.includes(body.status as ImportStatus) ? (body.status as ImportStatus) : null;
  if (!status) return null;
  const context = asRecord(asRecord(body.profile)?.student_context);
  return {
    importId,
    status,
    extractionStatus: EXTRACTIONS.includes(body.extractionStatus as ExtractionStatus)
      ? (body.extractionStatus as ExtractionStatus)
      : "failed",
    profileReadiness: READINESS.includes(body.profileReadiness as ProfileReadiness)
      ? (body.profileReadiness as ProfileReadiness)
      : "insufficient_data",
    grade: gradeNumber(context?.grade),
    documentGrade: gradeNumber(body.documentGrade),
    profileGrade: gradeNumber(body.profileGrade),
  };
}

function gradeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 11 ? value : null;
}

/** Stable user-facing messages. */
export function importErrorText(status: number, code?: string): string {
  switch (code) {
    case "unsupported_media_type":
      return "Выбери файл в формате PDF.";
    case "password_protected":
      return "PDF защищён паролем. Сохрани документ без защиты и загрузи заново.";
    case "empty_pdf":
      return "PDF пустой. Выбери исходный отчёт.";
    case "corrupted_pdf":
      return "Файл повреждён и не читается. Скачай отчёт заново.";
    case "not_bvb_document":
      return "Это не документ «Билет в будущее». Выбери отчёт с результатами или пройди анкету в «Векторе».";
    case "scan_not_supported":
      return "Похоже, это скан. Скачай оригинал отчёта и загрузи его.";
    case "file_too_large":
      return `Файл больше ${formatBytes(IMPORT_LIMITS.maxBytes)} или в нём больше ${IMPORT_LIMITS.maxPages} страниц.`;
    case "source_file_expired":
      return "Выбери файл и загрузи его заново.";
    case "grade_unsupported":
      return "Этот отчёт для младших классов. Пройди диагностику в «Векторе».";
    case "insufficient_data":
      return "В отчёте недостаточно данных для рекомендаций. Пройди диагностику в «Векторе».";
    case "grade_required":
    case "grade_invalid":
    case "grade_conflict":
      return "Проверь класс: импорт поддерживает 6–11 классы. Если класс изменился, начни новый импорт.";
    case "rate_limited":
      return "Слишком много попыток. Попробуй чуть позже.";
    default:
      break;
  }
  if (status === 401) return "Не удалось подтвердить сессию. Войди в аккаунт или начни диагностику заново.";
  if (status === 403 || status === 410) return "Сессия недоступна или истекла. Начни диагностику заново.";
  if (status === 413) return `Файл слишком большой: до ${formatBytes(IMPORT_LIMITS.maxBytes)} и до ${IMPORT_LIMITS.maxPages} страниц.`;
  if (status === 415) return "Выбери PDF.";
  if (status === 422) return "Не удалось прочитать отчёт. Выбери другой файл или пройди анкету.";
  if (status === 429) return "Слишком много попыток. Попробуй чуть позже.";
  return "Не удалось загрузить результаты. Попробуй ещё раз.";
}

const UNAVAILABLE_MESSAGE =
  "Импорт PDF временно недоступен. Попробуй позже или пройди обычную анкету.";

/**
 * Ответ сервера → исход. 404/405/501/502/503 и не-JSON успешный ответ означают,
 * что функция ещё не развёрнута; выдавать их за ошибку пользователя нельзя.
 */
export function readImportResponse(status: number, body: unknown): ImportOutcome {
  if ([405, 501, 502, 503].includes(status)) {
    return { kind: "unavailable", message: UNAVAILABLE_MESSAGE };
  }
  if (status === 404) return asRecord(body) ? {kind:"rejected",message:"Сессия или документ не найдены. Начни импорт заново."} : {kind:"unavailable",message:UNAVAILABLE_MESSAGE};
  // Тело с понятным SA-02 кодом важнее кода статуса: пользователю нужен совет.
  const maybeError = asRecord(body);
  const errorCode = maybeError?.code ?? asRecord(maybeError?.details)?.code;
  if (status >= 400 && typeof errorCode === "string") {
    return {
      kind: "rejected",
      message: importErrorText(status, errorCode),
      code: errorCode,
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
      message: status === 0 ? "Нет связи с сервером. Проверь интернет и попробуй снова." : importErrorText(status, code),
      ...(code ? { code } : {}),
    };
  }
  const parsed = parseImportBody(record);
  if (status >= 200 && status < 300 && parsed) return { kind: "imported", import: parsed };
  if (status >= 200 && status < 300 && !parsed) return { kind: "unavailable", message: UNAVAILABLE_MESSAGE };
  return {
    kind: "rejected",
    message: importErrorText(status, code),
    ...(code ? { code } : {}),
  };
}

export function importPath(importId?: string, action?: "retry"): string {
  const base = "/api/diagnostics/import";
  if (!importId) return base;
  return action === "retry" ? `${base}/${encodeURIComponent(importId)}/retry` : `${base}/${encodeURIComponent(importId)}`;
}
