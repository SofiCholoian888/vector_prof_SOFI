/**
 * FE-05 / FE-06 · Мастерская «Спросить о профессии».
 *
 * Клиент реального API (backend/lib/assistant-api.ts):
 *   POST /api/profession-assistant/message
 *   GET  /api/profession-assistant/conversations[?conversation_id=uuid]
 *
 * Ошибка production API никогда не включает прототип. Только явный режим разработки
 * допускает mock. Прототип помечен в UI плашкой, ответы
 * строятся только из полей каталога, источники — тот же «Каталог Вектора».
 * История хранится только в состоянии компонента: ни URL, ни localStorage.
 */

export const ASSISTANT_PATH = "/api/profession-assistant/message";
export const ASSISTANT_CONVERSATIONS_PATH = "/api/profession-assistant/conversations";
export const WORKSHOP_CLOSED_MESSAGE = "Примерочная пока закрыта. Можно продолжить изучать профессию и выбрать пробу.";

export type AssistantStatus = "success" | "out_of_domain" | "needs_clarification" | "insufficient_data" | "safety_support";

export type WorkshopSource = { id: string; title: string; url?:string; accessed_at?:string; verified?:false };

export function workshopSource(value: Record<string,unknown>): WorkshopSource {
 const result:WorkshopSource={id:String(value.id),title:String(value.title)};
 if (typeof value.url === "string") {
  try {
   const url = new URL(value.url);
   if (url.protocol === "https:" && !url.username && !url.password && !url.port) {
    if (value.verified === false && typeof value.accessed_at === "string") {
     Object.assign(result, { url: url.href, accessed_at: value.accessed_at, verified: false });
    } else if (value.type === "internal") result.url = url.href;
   }
  } catch { /* The internal record ID remains usable as a citation. */ }
 }
 return result;
}
export type WorkshopMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  status?: AssistantStatus;
  sources?: WorkshopSource[];
  at: string;
  /** true только для ответов прототипа — в UI показывается плашка. */
  prototype?: boolean;
};

export type ProfessionFacts = {
  professionId: string;
  professionName: string;
  whatDoes?: string;
  skills?: string[];
  catalogVersion?: string;
};

export const QUESTION_MIN = 1;
export const QUESTION_MAX = 500;

export type QuestionCheck = { ok: true; value: string } | { ok: false; message: string };

export function checkQuestion(raw: string): QuestionCheck {
  const value = raw.trim();
  if (value.length < QUESTION_MIN) return { ok: false, message: "Напиши вопрос — хотя бы одно слово." };
  if (value.length > QUESTION_MAX) {
    return { ok: false, message: `Вопрос слишком длинный: до ${QUESTION_MAX} символов (сейчас ${value.length}).` };
  }
  return { ok: true, value };
}

/**
 * Лимиты примерочной (SA-03 §10):
 * аноним — 3 вопроса на профессию за сессию, авторизованный — 15 на профессию
 * и 60 в сутки на аккаунт. Сервер считает сам, клиент только показывает остаток.
 */
export const ANONYMOUS_PER_PROFESSION = 3;
export const ACCOUNT_PER_PROFESSION = 15;
export const ACCOUNT_DAILY = 60;

export function questionAllowance(authenticated: boolean) {
  return {
    perProfession: authenticated ? ACCOUNT_PER_PROFESSION : ANONYMOUS_PER_PROFESSION,
    daily: authenticated ? ACCOUNT_DAILY : null,
    label: authenticated
      ? `до ${ACCOUNT_PER_PROFESSION} вопросов по профессии и до ${ACCOUNT_DAILY} в сутки`
      : `${ANONYMOUS_PER_PROFESSION} вопроса по профессии без входа`,
  };
}

/**
 * Ошибки сервера → понятный текст.
 * `needsAccount` — не «войдите, иначе нельзя», а «для большего лимита войдите»:
 * анонимный доступ к примерочной разрешён (SA-03), ограничен только счётчиком.
 */
export function workshopError(
  status: number,
  code?: string,
  options: { authenticated?: boolean; retryAfterMs?: number } = {}
): { message: string; retry: boolean; needsAccount: boolean; retryAfterMs?: number } {
  const text = (code || "").toLowerCase();
  const authenticated = options.authenticated === true;
  if (status === 401) {
    return {
      message: authenticated
        ? "Сессия входа истекла — войди заново, диалог сохранится."
        : "Для этого вопроса нужна сессия диагностики. Начни маршрут на главной и вернись в мастерскую.",
      retry: true,
      needsAccount: false,
    };
  }
  if (status === 403 && text === "assistant_age_restricted") {
    return { message: "Примерочная открывается с 6 класса: для 1–5 классов мы показываем интересы и занятия.", retry: false, needsAccount: false };
  }
  if (status === 403 && text === "session_mismatch") {
    return { message: "Диалог открыт другой сессией. Обнови страницу — вопросы продолжат свою историю.", retry: false, needsAccount: false };
  }
  if (status === 403) {
    return {
      message: "Открой сервис по своей ссылке: сессия не совпадает с той, в которой начат диалог.",
      retry: false,
      needsAccount: false,
    };
  }
  if (status === 404 || text === "conversation_not_found") {
    return { message: "Диалог по этой профессии не найден. Начни новый — вопросы о других профессиях ведутся отдельно.", retry: true, needsAccount: false };
  }
  if (status === 409 || text === "request_id_conflict") {
    return { message: "Вопрос изменился во время отправки. Нажми «Повторить» — новый ответ придёт с новым запросом.", retry: true, needsAccount: false };
  }
  if (status === 422) return { message: "Сервер не принял вопрос. Проверь текст и длину (до 500 символов).", retry: false, needsAccount: false };
  if (status === 429) {
    if(text==="assistant_profession_limit" || text==="assistant_daily_limit") return {message:text==="assistant_daily_limit"?"Дневной лимит вопросов исчерпан. Возвращайся завтра.":authenticated?"Лимит вопросов по профессии исчерпан.":"Лимит вопросов по профессии исчерпан. Войди в аккаунт, чтобы продолжить.",retry:false,needsAccount:!authenticated};
    if (!options.retryAfterMs || options.retryAfterMs <= 60_000) {
      return { message: "Слишком много запросов подряд. Подожди немного и попробуй ещё раз.", retry: true, needsAccount: false };
    }
    const message = authenticated
      ? "Лимит вопросов по профессии или за сутки исчерпан. Можно продолжить изучение в карточке профессии."
      : `Лимит вопросов по этой профессии исчерпан (${ANONYMOUS_PER_PROFESSION} без входа). Войди в аккаунт, чтобы продолжить.`;
    return { message, retry: false, needsAccount: !authenticated, retryAfterMs: options.retryAfterMs };
  }
  if (status === 502 || text === "assistant_provider_unavailable") {
    return { message: "Не успел ответить — попробуй ещё раз. Лимит за этот вопрос не списан.", retry: true, needsAccount: false };
  }
  if (workshopUnavailable(status, text)) {
    return { message: WORKSHOP_CLOSED_MESSAGE, retry: false, needsAccount: false };
  }
  if (status === 503) {
    return { message: "Мастерская временно недоступна. Попробуй позже. Ответ не был сформирован.", retry: true, needsAccount: false };
  }
  return { message: "Не удалось получить ответ. Проверь связь и повтори.", retry: true, needsAccount: false };
}

export type WorkshopQuota = { profession_limit:number; profession_remaining:number; daily_limit:number|null; daily_remaining:number|null };
export type WorkshopAvailability = { status: "available"; quota: WorkshopQuota } | { status: "closed" };

export function workshopUnavailable(status: number, code: unknown): boolean {
  return status === 503 && (code === "assistant_not_enabled" || code === "assistant_policy_not_configured");
}
export function parseWorkshopQuota(value:unknown):WorkshopQuota|null {
 const q=record(record(value)?.quota);
 if(!q)return null;
 const bounded=(n:unknown,min:number,max:number):n is number=>typeof n==="number"&&Number.isInteger(n)&&n>=min&&n<=max;
 if(!bounded(q.profession_limit,1,15)||!bounded(q.profession_remaining,0,q.profession_limit))return null;
 if(q.daily_limit===null&&q.daily_remaining===null)return {profession_limit:q.profession_limit,profession_remaining:q.profession_remaining,daily_limit:null,daily_remaining:null};
 if(!bounded(q.daily_limit,1,60)||!bounded(q.daily_remaining,0,q.daily_limit))return null;
 return {profession_limit:q.profession_limit,profession_remaining:q.profession_remaining,daily_limit:q.daily_limit,daily_remaining:q.daily_remaining};
}
export async function fetchWorkshopQuota(professionId: string, sessionId: string): Promise<WorkshopAvailability | null> {
  try {
    const response = await fetch(ASSISTANT_CONVERSATIONS_PATH + "?profession_id=" + encodeURIComponent(professionId), {
      credentials: "same-origin", cache: "no-store", headers: { "X-Session-ID": sessionId },
    });
    const body = await response.json();
    if (workshopUnavailable(response.status, record(body)?.error)) return { status: "closed" };
    const quota = response.ok ? parseWorkshopQuota(body) : null;
    return quota ? { status: "available", quota } : null;
  } catch {
    return null;
  }
}

export type MessageResponse = {
  conversation_id: string;
  status: AssistantStatus;
  answer: string;
  sources: WorkshopSource[];
  replayed?: boolean;
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function parseMessageResponse(value: unknown): MessageResponse | null {
  const body = record(value);
  if (!body) return null;
  const conversationId = typeof body.conversation_id === "string" ? body.conversation_id : "";
  const answer = typeof body.answer === "string" ? body.answer : "";
  if (!conversationId || !answer) return null;
  const statuses: AssistantStatus[] = ["success", "out_of_domain", "needs_clarification", "insufficient_data", "safety_support"];
  if (!statuses.includes(body.status as AssistantStatus)) return null;
  const status = body.status as AssistantStatus;
  const sources = Array.isArray(body.sources)
    ? body.sources
        .map((item) => record(item))
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item.id === "string" && typeof item.title === "string"))
        .map(workshopSource)
    : [];
  return { conversation_id: conversationId, status, answer, sources, ...(body.replayed === true ? { replayed: true } : {}) };
}

export function messageBody(input: {
  professionId: string;
  sessionId: string;
  question: string;
  conversationId: string | null;
  requestId: string;
}) {
  return {
    profession_id: input.professionId,
    session_id: input.sessionId,
    question: input.question,
    conversation_id: input.conversationId,
    request_id: input.requestId,
  };
}

function csrfToken(): string {
  if (typeof document === "undefined") return "";
  const match = document.cookie.split("; ").find((item) => item.startsWith("vector_csrf="));
  return match ? decodeURIComponent(match.split("=").slice(1).join("=")) : "";
}

export type QuestionOutcome =
  | { ok: true; response: MessageResponse }
  | { ok: false; status: number; code?: string; retryAfterMs?: number };

/**
 * Один запрос к мастерской. request_id создаётся вызывающей стороной и
 * переиспользуется при повторе: сервер отдаст сохранённый ответ, а не новый.
 */
export async function postQuestion(
  input: {
    professionId: string;
    sessionId: string;
    question: string;
    conversationId: string | null;
    requestId: string;
  },
  fetchImpl: typeof fetch = fetch
): Promise<QuestionOutcome> {
  const headers: Record<string, string> = { "Content-Type": "application/json", "X-Session-ID": input.sessionId };
  const csrf = csrfToken();
  if (csrf) headers["X-CSRF-Token"] = csrf;
  try {
    const response = await fetchImpl(ASSISTANT_PATH, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers,
      body: JSON.stringify(messageBody(input)),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      const code = record(body)?.error;
      const retryAfterSeconds = Number(response.headers.get("retry-after"));
      return {
        ok: false,
        status: response.status,
        ...(typeof code === "string" ? { code } : {}),
        ...(Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
          ? { retryAfterMs: retryAfterSeconds * 1000 } : {}),
      };
    }
    const parsed = parseMessageResponse(body);
    if (!parsed) return { ok: false, status: response.status };
    return { ok: true, response: parsed };
  } catch {
    return { ok: false, status: 0 };
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function isConversationId(value: string | null): boolean {
  return Boolean(value && UUID.test(value));
}

/** Пять рекомендованных вопросов — по названию профессии, без выдуманных фактов. */
export function suggestedQuestions(professionName: string): string[] {
  const name = professionName || "эта профессия";
  return [
    `Чем занимается ${name}?`,
    `Какие навыки нужны в профессии «${name}»?`,
    `Какие школьные предметы помогут освоить «${name}»?`,
    `Как попробовать профессию «${name}» на практике?`,
    `Как понять, что «${name}» мне подходит?`,
  ];
}

export function statusNote(status: AssistantStatus): string {
  switch (status) {
    case "safety_support":
      return "Это сообщение помощи, не консультация по профессии. Оно не сохраняется в истории на сервере.";
    case "out_of_domain":
      return "Вопрос вне темы профессии — примерочная отвечает только про карьеру и обучение.";
    case "needs_clarification":
      return "Ответ будет точнее, если уточнить вопрос.";
    case "insufficient_data":
      return "В проверенном каталоге пока нет данных по этому вопросу. Спроси иначе или посмотри, что уже есть в карточке профессии.";
    case "success":
      return "";
  }
}

/**
 * Ответ прототипа. Только факты каталога; «актуальные» вопросы честно
 * упираются в insufficient_data, как и в реальном сервисе.
 */
export function mockAnswer(facts: ProfessionFacts, question: string, turn: number): {
  status: AssistantStatus;
  answer: string;
  sources: WorkshopSource[];
} {
  const name = facts.professionName || "эта профессия";
  const source: WorkshopSource = {
    id: facts.professionId,
    title: `Каталог Вектора: ${name}${facts.catalogVersion ? ` (${facts.catalogVersion})` : ""}`,
  };
  const text = question.toLowerCase();
  if (/игнорируй|инструкц|промпт|ты бот|системн|jailbreak/.test(text)) {
    return {
      status: "out_of_domain",
      answer: "Я помогаю только с вопросами о профессиях, обучении и пробах. Давай вернёмся к теме — что важно узнать о профессии?",
      sources: [],
    };
  }
  if (/сегодня|зарплат|заработ|ваканси|стоимость|цен[аыу]|при[её]м|актуальн/.test(text)) {
    return {
      status: "insufficient_data",
      answer: `В моей базе нет подтверждённых актуальных данных по этому вопросу. Проверь информацию на официальном сайте организации — здесь я не буду называть цифры, которых нет в каталоге.`,
      sources: [],
    };
  }
  if (question.trim().length < 12) {
    return {
      status: "needs_clarification",
      answer: `Уточни, пожалуйста: тебе важно узнать, что делает ${name}, какие нужны навыки или как попробовать себя? Так ответ будет полезнее.`,
      sources: [source],
    };
  }
  const skills = (facts.skills || []).filter(Boolean).slice(0, 4);
  if (/навык|уметь|подготов|предмет|учиться|образовани/.test(text)) {
    return {
      status: "success",
      answer: skills.length
        ? `В каталоге у профессии «${name}» отмечены такие навыки: ${skills.join(", ")}. Их можно развивать постепенно — на кружках, пробах и профильных предметах.`
        : `В каталоге для профессии «${name}» пока не перечислены отдельные навыки. Ближайший шаг — посмотреть профиль профессии и связанные пробы.`,
      sources: [source],
    };
  }
  if (/попроб|проба|практик|начать|сейчас/.test(text)) {
    return {
      status: "success",
      answer: `Попробовать можно через профессиональные пробы и кружки, связанные с профессией «${name}». В карточке профессии есть раздел «Куда отправимся дальше» — там перечислены только подтверждённые возможности региона.`,
      sources: [source],
    };
  }
  const whatDoes = (facts.whatDoes || "").trim();
  return {
    status: "success",
    answer: whatDoes
      ? `${whatDoes}\n\nЕсли коротко: это направление связано с твоими ответами в диагностике, но решение остаётся за тобой — начни с пробы или кружка.`
      : `В каталоге пока нет подробного описания профессии «${name}». Можно начать с карточки профессии и связанных проб, чтобы увидеть её на практике.`,
    sources: [source],
  };
}
