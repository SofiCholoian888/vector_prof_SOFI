import { API_BASE } from "./api";
import { importPath, parseImportBody, type BvbPreliminaryResult } from "./diagnostics-import";
import {
  DEFAULT_GENERATION_ERROR,
  GENERATION_RATE_LIMITED,
  GENERATION_SESSION_EXPIRED,
  generationConflictKind,
  presentGeneration, recommendationNotice,
} from "./generation-result";
import {
  browserSessionId,
  browserStorage,
  generationSessionScope,
  openGenerationRequest,
  readGenerationRequest,
  rotateSessionId,
  sessionHeader,
  settleGenerationRequest,
  type SessionScope,
} from "./session-store";

export type StudentDossier = {
  studentId: number;
  grade: number;
  city: string;
  questionnaireName: string;
  answers: Array<{ questionId: string; answer: unknown; question: string }>;
};
export type ClarificationQuestion = {
  question_id: string;
  text: string;
  type: string;
  max_selections?: number;
  options: Array<{ value: string; label: string; allow_custom_text?: boolean; exclusive_with?: string[] }>;
};
export type GenerationQueueUpdate = { jobStatus: "pending" | "running"; queuePosition: number | null; estimatedWaitSeconds: number | null };
function reportQueueProgress(body: Record<string, unknown>, callback?: (progress: GenerationQueueUpdate) => void) {
  if (!callback) return;
  const jobStatus = body.jobStatus;
  if (jobStatus !== "pending" && jobStatus !== "running") return;
  const queuePosition = typeof body.queuePosition === "number" && Number.isFinite(body.queuePosition) && body.queuePosition >= 1 ? body.queuePosition : null;
  const estimatedWaitSeconds = typeof body.estimatedWaitSeconds === "number" && Number.isFinite(body.estimatedWaitSeconds) && body.estimatedWaitSeconds >= 0 ? body.estimatedWaitSeconds : null;
  callback({ jobStatus, queuePosition, estimatedWaitSeconds });
}
export type GeneratedRecommendation = {
  result: Record<string, unknown>;
  notice: string | null;
  bvbReview?: BvbPreliminaryResult | true;
  bvbRetryImportId?: string;
};

const BVB_REVIEW_KEY = "vector-bvb-review";

export function generationScreenFromResume(
  restored: GeneratedRecommendation | { ok: false; message: string } | null,
  gradeShowsProfessions: boolean
): {
  result: Record<string, unknown> | null;
  error: string;
  notice: string;
  view: "results" | "profile" | "bvbReview" | null;
  preliminaryBvbResult?: BvbPreliminaryResult;
  bvbRetryImportId?: string;
} {
  if (!restored || "ok" in restored) {
    return {
      result: null,
      error: restored && "message" in restored ? restored.message : "",
      notice: "",
      view: null,
    };
  }
  if (restored.bvbReview) return {
    result: null, error: "", notice: "", view: "bvbReview", bvbRetryImportId: restored.bvbRetryImportId,
    ...(restored.bvbReview === true ? {} : { preliminaryBvbResult: restored.bvbReview }),
  };
  if (gradeShowsProfessions && Array.isArray(restored.result.hypotheses) && !restored.result.hypotheses.length) {
    return { result: null, error: "В этом результате нет рекомендаций. Уточни ответы и повтори подбор.", notice: "", view: null };
  }
  return {
    result: restored.result,
    error: "",
    notice: restored.notice ?? "",
    view: gradeShowsProfessions ? "profile" : "results",
  };
}

function terminalJobFailure(status: number, payload: unknown): boolean {
  if (status === 409) return generationConflictKind(payload) === "idempotency";
  if (status !== 502 || !payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const details = (payload as { details?: { jobStatus?: unknown } }).details;
  return Boolean(details) && typeof details === "object" && (details as { jobStatus?: unknown }).jobStatus === "failed";
}

class GenerationRequestError extends Error {
  readonly terminalJob: boolean;

  constructor(message: string, terminalJob = false) {
    super(message);
    this.terminalJob = terminalJob;
  }
}

export function isTerminalJobError(error: unknown): boolean {
  return error instanceof Error && (error as Error & { terminalJob?: boolean }).terminalJob === true;
}
export function generationErrorMessage(error: unknown): string {
  if (error instanceof GenerationRequestError) return error.message;
  const status = error instanceof Error ? (error as Error & { status?: number }).status : undefined;
  if (status === 410) return GENERATION_SESSION_EXPIRED;
  if (status === 429) return GENERATION_RATE_LIMITED;
  return DEFAULT_GENERATION_ERROR;
}

export async function backendGet<T>(path: string): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, { cache: "no-store" });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Ошибка сервера ${response.status}`);
  return payload as T;
}

async function request<T>(path: string, session: string, body: unknown): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json", "X-Session-ID": session },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (path === "/api/track/select" && response.status === 429) {
      throw new GenerationRequestError("Сейчас много учеников начинают диагностику. Повтори попытку через минуту.");
    }
    const error = new Error(payload.error || `Ошибка сервера ${response.status}`) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  return payload as T;
}

export async function fetchDemoStudents() {
  const response = await backendGet<{ data: StudentDossier[] }>("/api/demo/students");
  if (response.data.length !== 15) throw new Error("Не удалось загрузить все 15 анкет");
  return response.data;
}

export async function fetchClarificationQuestions(grade?: number) {
  const suffix = grade === undefined ? "" : "?grade=" + encodeURIComponent(String(grade));
  const response = await backendGet<{ data: ClarificationQuestion[] }>("/api/clarification/questions" + suffix);
  if (response.data.length !== 6) throw new Error("Ожидалось шесть уточняющих вопросов Sofi");
  return response.data;
}

export async function beginBvbImport(grade: number): Promise<string> {
  const session = crypto.randomUUID();
  await request("/api/track/select", session, { trackType: "explore", schoolGrade: grade });
  return session;
}

export function activateBvbSession(session: string): void {
  const scope = { mode: "own" } as const;
  const storage = browserStorage(scope);
  if (sessionHeader(scope, storage)?.["X-Session-ID"] !== session) rotateSessionId(scope, storage, () => session);
}

export async function fetchStoredSession(
  scope: SessionScope,
  storage?: Pick<Storage, "getItem">,
  fetchImpl: typeof fetch = fetch
): Promise<{ status: number; body: unknown }> {
  const headers = sessionHeader(scope, storage ?? browserStorage(scope));
  if (!headers) return { status: 404, body: null };
  const response = await fetchImpl(`${API_BASE}/api/session`, {
    cache: "no-store",
    headers,
  });
  const body = await response.json().catch(() => ({}));
  return { status: response.status, body };
}

function readPayload(raw: string): { payload: unknown; parsedJson: boolean } {
  if (!raw.trim()) return { payload: null, parsedJson: false };
  try {
    const payload = JSON.parse(raw);
    return { payload, parsedJson: payload !== null && typeof payload === "object" };
  } catch {
    return { payload: null, parsedJson: false };
  }
}

async function pollGenerationJob(
  session: string,
  requestId: string,
  signal: AbortSignal | undefined,
  fetchImpl: typeof fetch,
  onProgress?: (progress: GenerationQueueUpdate) => void
): Promise<GeneratedRecommendation> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const response = await fetchImpl(`${API_BASE}/api/recommendations/jobs/${requestId}`, {
      cache: "no-store",
      headers: { "X-Session-ID": session },
      signal,
    });
    if (response.status === 410 || response.status === 403) {
      const expired = new Error(GENERATION_SESSION_EXPIRED) as Error & { status?: number };
      expired.status = 410;
      throw expired;
    }
    const raw = await response.text();
    const { payload, parsedJson } = readPayload(raw);
    if (
      response.status === 200 &&
      parsedJson &&
      payload &&
      typeof payload === "object" &&
      !Array.isArray(payload) &&
      (payload as { status?: unknown }).status === "generated"
    ) {
      const completed = presentGeneration(201, payload, true);
      if (!completed.ok) throw new GenerationRequestError(completed.message, true);
      if (completed.pending) throw new Error("Не удалось собрать рекомендации. Попробуй ещё раз.");
      return { result: completed.body, notice: completed.notice };
    }
    const presented = presentGeneration(response.status, parsedJson ? payload : null, parsedJson);
    if (!presented.ok) throw new GenerationRequestError(presented.message, terminalJobFailure(response.status, payload));
    if (!presented.pending) return { result: presented.body, notice: presented.notice };
    reportQueueProgress(presented.body, onProgress);
    await new Promise((resolve) => setTimeout(resolve, presented.retryAfterMs));
  }
  throw new GenerationRequestError("Рекомендации ещё собираются. Вернись чуть позже.");
}

export async function resumeStoredGeneration(
  scope: SessionScope,
  options: { signal?: AbortSignal; storage?: Pick<Storage, "getItem" | "setItem">; fetchImpl?: typeof fetch; onProgress?: (progress: GenerationQueueUpdate) => void } = {}
): Promise<GeneratedRecommendation | { ok: false; message: string } | null> {
  const storage = options.storage ?? browserStorage(scope);
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers = sessionHeader(scope, storage);
  if (!headers) return null;
  const resumeBvbReview = async (): Promise<GeneratedRecommendation | null> => {
    const review = scope.mode === "own" ? storage.getItem(BVB_REVIEW_KEY) : null;
    const prefix = headers["X-Session-ID"] + ":";
    if (!review?.startsWith(prefix)) return null;
    const response = await fetchImpl(`${API_BASE}${importPath(review.slice(prefix.length))}`, {
      cache: "no-store", headers, signal: options.signal,
    });
    const saved = response.ok && parseImportBody(await response.json().catch(() => null));
    return saved && (saved.profileReadiness === "ready" || saved.profileReadiness === "ready_limited")
      ? { result: {}, notice: null, bvbReview: saved.preliminaryResult ?? true, bvbRetryImportId: saved.importId } : null;
  };
  const response = await fetchImpl(`${API_BASE}/api/session`, { cache: "no-store", headers, signal: options.signal });
  const raw = await response.text();
  const { payload, parsedJson } = readPayload(raw);
  if (response.status === 410) {
    if (!options.signal?.aborted) rotateSessionId(scope, storage);
    return { ok: false, message: "Срок действия сессии истёк. Начни анализ заново — ответы можно выбрать повторно." };
  }
  if (!response.ok || !parsedJson || !payload || typeof payload !== "object") return null;
  const body = payload as { activeJob?: { requestId?: string; jobStatus?: string }; recommendation?: Record<string, unknown> | null };
  const active = body.activeJob;
  if (active && (active.jobStatus === "pending" || active.jobStatus === "running") && typeof active.requestId === "string") {
    try {
      return await pollGenerationJob(headers["X-Session-ID"], active.requestId, options.signal, fetchImpl, options.onProgress);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return null;
      if (error instanceof Error && (error as Error & { status?: number }).status === 410 && !options.signal?.aborted) {
        rotateSessionId(scope, storage);
        return { ok: false, message: "Сессия истекла. Начни анализ заново." };
      }
      return await resumeBvbReview() ?? { ok: false, message: error instanceof Error ? error.message : "Не удалось получить рекомендации." };
    }
  }
  const stored = readGenerationRequest(scope, storage);
  if (stored) {
    const jobResponse = await fetchImpl(`${API_BASE}/api/recommendations/jobs/${stored.requestId}`, {
      cache: "no-store",
      headers,
      signal: options.signal,
    });
    const jobRaw = await jobResponse.text();
    const job = readPayload(jobRaw);
    if (jobResponse.status === 410) {
      if (!options.signal?.aborted) rotateSessionId(scope, storage);
      return { ok: false, message: "Сессия истекла. Начни анализ заново." };
    }
    if (jobResponse.status === 502) {
      const presented = presentGeneration(502, job.parsedJson ? job.payload : null, job.parsedJson);
      return await resumeBvbReview() ?? { ok: false, message: presented.ok ? "Не удалось собрать рекомендации. Попробуй ещё раз." : presented.message };
    }
    if (
      jobResponse.status === 200 &&
      job.parsedJson &&
      job.payload &&
      typeof job.payload === "object" &&
      !Array.isArray(job.payload) &&
      (job.payload as { status?: unknown }).status === "generated"
    ) {
      const presented = presentGeneration(201, job.payload, true);
      if (!presented.ok) return presented;
      if (!presented.pending) return { result: presented.body, notice: presented.notice };
    }
  }
  if (body.recommendation && typeof body.recommendation === "object") {
    const presented = presentGeneration(201, body.recommendation, true);
    if (!presented.ok) return presented;
    return { result: body.recommendation, notice: recommendationNotice(body.recommendation) };
  }
  return resumeBvbReview();
}

export async function generateDemoWithBackend(input: {
  dossier?: StudentDossier;
  bvbImportId?: string;
  grade: number;
  track: string;
  diagnosticAnswers?: Array<{ questionId: string; answer: unknown }>;
  clarificationAnswers: Array<{ questionId: string; answer: string[] | { values: string[]; customText: string } }>;
  signal?: AbortSignal;
  storage?: Pick<Storage, "getItem" | "setItem">;
  fetchImpl?: typeof fetch;
  onProgress?: (progress: GenerationQueueUpdate) => void;
}): Promise<GeneratedRecommendation> {
  const scope = generationSessionScope(input);
  let session = browserSessionId(scope);
  if (!session) throw new Error("Сессия доступна только в браузере");
  const storage = input.storage ?? browserStorage(scope);
  const fetchImpl = input.fetchImpl ?? fetch;
  const previousRequest = readGenerationRequest(scope, storage);
  if (previousRequest?.state === "open") {
    const existing = await fetchImpl(`${API_BASE}/api/recommendations/jobs/${previousRequest.requestId}`, {
      cache: "no-store", headers: { "X-Session-ID": session }, signal: input.signal,
    });
    if (existing.status === 200 || existing.status === 202) {
      const finished = await pollGenerationJob(session, previousRequest.requestId, input.signal, fetchImpl, input.onProgress);
      settleGenerationRequest(scope, storage);
      return finished;
    }
    if (existing.status === 502) {
      const failure = readPayload(await existing.text());
      if (terminalJobFailure(502, failure.payload)) settleGenerationRequest(scope, storage);
      else throw new GenerationRequestError("Сервис рекомендаций временно недоступен. Попробуй ещё раз.");
    }
    else if (![403,404,410].includes(existing.status)) throw new Error("Не удалось проверить предыдущий запрос. Попробуй позже.");
  }
  openGenerationRequest(scope, storage);
  const trackBody = {
    trackType: input.dossier ? "explore" : input.track,
    schoolGrade: input.dossier?.grade ?? input.grade,
    ...(input.dossier ? { demoStudentId: input.dossier.studentId } : {}),
  };
  if (!input.bvbImportId) {
    try {
      await request("/api/track/select", session, trackBody);
    } catch (error) {
      const status = error instanceof Error ? (error as Error & { status?: number }).status : undefined;
      if (status !== 409 && status !== 410 && status !== 403) throw error;
      session = rotateSessionId(scope, storage);
      // Retry only session selection here. The generation job has its own recovery path.
      await request("/api/track/select", session, trackBody);
    }
  }
  const answers = input.dossier?.answers.map(({ questionId, answer }) => ({ questionId, answer }))
    ?? input.diagnosticAnswers
    ?? [];
  if (!input.bvbImportId && !answers.length) throw new Error("Не заполнена исходная диагностика");
  // A 410 at any stage means the server rejected the expired session.
  // Recreate the session and replay the user's already supplied answers once.
  // Never retry a 409 from generation: that can be an idempotency conflict.
  let savedBvb: { importId: string; preliminaryResult?: BvbPreliminaryResult } | undefined;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (input.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      let generationBody: { diagnosticId: string } | { importId: string };
      if (input.bvbImportId) {
        const response = await request<unknown>(importPath(input.bvbImportId, "clarifications"), session, { answers: input.clarificationAnswers });
        const saved = parseImportBody(response);
        if (saved?.profileReadiness !== "ready" && saved?.profileReadiness !== "ready_limited") {
          settleGenerationRequest(scope, storage);
          throw new Error("Пока не удалось подготовить профиль для рекомендаций.");
        }
        savedBvb = saved;
        storage.setItem(BVB_REVIEW_KEY, `${session}:${input.bvbImportId}`);
        generationBody = { importId: input.bvbImportId };
      } else {
        const diagnostic = await request<{ diagnosticId: string }>("/api/diagnostic/submit", session, {
          answers, clarificationAnswers: input.clarificationAnswers,
        });
        if (typeof diagnostic.diagnosticId !== "string" || !diagnostic.diagnosticId) {
          settleGenerationRequest(scope, storage);
          throw new Error("Сервер не подтвердил сохранение диагностики");
        }
        generationBody = { diagnosticId: diagnostic.diagnosticId };
      }
      const requestId = openGenerationRequest(scope, storage);
      const response = await fetchImpl(`${API_BASE}/api/recommendations/generate`, {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Session-ID": session, "Idempotency-Key": requestId },
        body: JSON.stringify(generationBody),
        signal: input.signal,
      });
      if (response.status === 410) {
        const expired = new Error(GENERATION_SESSION_EXPIRED) as Error & { status?: number };
        expired.status = 410;
        throw expired;
      }
      const raw = await response.text();
      const { payload, parsedJson } = readPayload(raw);
      const presented = presentGeneration(response.status, parsedJson ? payload : null, parsedJson);
      if (!presented.ok) {
        if (terminalJobFailure(response.status, payload)) settleGenerationRequest(scope, storage);
        throw new GenerationRequestError(presented.message);
      }
      if (presented.pending) {
        reportQueueProgress(presented.body, input.onProgress);
        try {
          const finished = await pollGenerationJob(session, presented.requestId, input.signal, fetchImpl, input.onProgress);
          settleGenerationRequest(scope, storage);
          return finished;
        } catch (error) {
          if (error instanceof GenerationRequestError && error.terminalJob) settleGenerationRequest(scope, storage);
          throw error;
        }
      }
      settleGenerationRequest(scope, storage);
      return { result: presented.body, notice: presented.notice };
    } catch (error) {
      const status = error instanceof Error ? (error as Error & { status?: number }).status : undefined;
      if (savedBvb && status !== 410 && !input.signal?.aborted) {
        return { result: {}, notice: null, bvbReview: savedBvb.preliminaryResult ?? true, bvbRetryImportId: savedBvb.importId };
      }
      if (input.bvbImportId || status !== 410 || attempt !== 0 || input.signal?.aborted) throw error;
      session = rotateSessionId(scope, storage);
      await request("/api/track/select", session, trackBody);
    }
  }
  throw new Error("Не удалось восстановить сессию.");
}

export async function retryBvbAnalysis(importId: string, key: string, options: {
  signal?: AbortSignal;
  onProgress?: (progress: GenerationQueueUpdate) => void;
} = {}): Promise<GeneratedRecommendation> {
  const scope = { mode: "own" } as const;
  const session = browserSessionId(scope);
  if (!session) throw new Error("Сессия истекла. Открой сохранённый профиль.");
  const storage = browserStorage(scope);
  storage.setItem(BVB_REVIEW_KEY, `${session}:${importId}`);
  const response = await fetch(`${API_BASE}${importPath(importId, "retry-analysis")}`, {
    method: "POST", cache: "no-store", signal: options.signal,
    headers: { "X-Session-ID": session, "Idempotency-Key": key },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || typeof body?.requestId !== "string") {
    if (body?.code === "retry_limit_exceeded") throw new Error("Обе попытки анализа использованы. Профиль и ответы сохранены.");
    if (response.status === 429) throw new Error("Сервис занят. Подожди немного и попробуй снова.");
    if (response.status === 410) throw new Error("Срок действия сессии истёк.");
    throw new Error("Не удалось запустить анализ. Попробуй позже.");
  }
  settleGenerationRequest(scope, storage);
  openGenerationRequest(scope, storage, () => body.requestId);
  try {
    const result = await pollGenerationJob(session, body.requestId, options.signal, fetch, options.onProgress);
    settleGenerationRequest(scope, storage);
    return result;
  } catch (error) {
    if (isTerminalJobError(error)) settleGenerationRequest(scope, storage);
    throw error;
  }
}
