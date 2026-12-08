"use client";
import Image from "next/image";
import { imageSize } from "@/lib/image-sizes";

const dialogArt = "/assets/vector-stories/workshop-conversation.webp";

import { useEffect, useMemo, useRef, useState } from "react";

import {
  ASSISTANT_CONVERSATIONS_PATH,
  WORKSHOP_CLOSED_MESSAGE,
  QUESTION_MAX,
  workshopSource,
  checkQuestion,
  isConversationId,
  questionAllowance,
  fetchWorkshopQuota,
  workshopUnavailable,
  type WorkshopAvailability,
  mockAnswer,
  postQuestion,
  statusNote,
  suggestedQuestions,
  workshopError,
  type AssistantStatus,
  type ProfessionFacts,
  type WorkshopMessage,
} from "@/lib/workshop";
import "./workshop.css";

type Props = {
  /** Профессия, по которой сейчас открыт профиль. Смена профессии = новый диалог. */
  professionId: string | null;
  professionName: string;
  facts?: Omit<ProfessionFacts, "professionId" | "professionName">;
  /** Идентификатор серверной сессии диагностики (X-Session-ID). */
  sessionId: string;
  /** Ученику 9–11 класса показываем мастерскую сразу; младшим — по кнопке. */
  defaultOpen?: boolean;
  grade: number;
  /** Живой запрос к серверу (иначе прототип). Анонимный доступ тоже разрешён. */
  allowLive?: boolean;
  /** Есть ли подтверждённый аккаунт — влияет только на лимиты и подсказки. */
  authenticated?: boolean;
  trialQuestion?: string;
};

type Banner = { tone: "mock" | "error" | "notice"; text: string; retry?: boolean };

function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `mock-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function nowLabel(): string {
  return new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}

const statusBadge: Record<AssistantStatus, { label: string; tone: string } | null> = {
  success: null,
  out_of_domain: { label: "Вне темы профессии", tone: "warn" },
  needs_clarification: { label: "Нужно уточнение", tone: "info" },
  insufficient_data: { label: "Нет подтверждённых данных", tone: "warn" },
  safety_support: {label:"Помощь при угрозе безопасности",tone:"info"},
};

export default function WorkshopChat({
  professionId,
  professionName,
  facts,
  sessionId,
  defaultOpen = false,
  grade,
  allowLive = true,
  authenticated = false,
  trialQuestion,
}: Props) {
  const prototypeAllowed = process.env.NODE_ENV !== "production" && !allowLive;
  const [open, setOpen] = useState(defaultOpen);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<WorkshopMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<Banner>({ tone: "notice", text: "", retry: false });
  const [fieldError, setFieldError] = useState("");
  const [mode, setMode] = useState<"unknown" | "live" | "prototype">(prototypeAllowed ? "prototype" : "unknown");
  const [restored, setRestored] = useState(false);
  const [availability, setAvailability] = useState<WorkshopAvailability | null>(null);
  const quota = availability?.status === "available" ? availability.quota : null;
  const closed = availability?.status === "closed";
  const visibleBanner = closed
    ? { tone: "notice", text: WORKSHOP_CLOSED_MESSAGE, retry: false }
    : banner;
  const [quotaRevision,setQuotaRevision]=useState(0);
  const exhausted=quota!==null && (quota.profession_remaining===0 || quota.daily_remaining===0);
  const scope=JSON.stringify([sessionId,professionId,authenticated,prototypeAllowed]);
  const activeScope=useRef({key:scope,epoch:0});
  if(activeScope.current.key!==scope)activeScope.current={key:scope,epoch:activeScope.current.epoch+1};
  const scopeEpoch=activeScope.current.epoch;
  const sending=useRef(false);
  const newDialog=useRef(false);

  const lastRequest = useRef<{ fingerprint: string; requestId: string } | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  const factsForMock = useMemo<ProfessionFacts>(
    () => ({ professionId: professionId || "prof_unknown", professionName, ...facts }),
    [professionId, professionName, facts]
  );
  const questions = useMemo(() => {
    const suggested = suggestedQuestions(professionName);
    return trialQuestion ? [trialQuestion, ...suggested] : suggested;
  }, [professionName, trialQuestion]);
  const junior = grade > 0 && grade <= 5;

  // Новая профессия — новый диалог. Старая история не смешивается.
  useEffect(() => {
    setConversationId(null);
    setAvailability(null);
    sending.current=false;
    newDialog.current=false;
    setBusy(false);
    setMessages([]);
    setDraft("");
    setFieldError("");
    setRestored(false);
    setMode(prototypeAllowed ? "prototype" : "unknown");
    setBanner({ tone: "notice", text: "Начни с рекомендованного вопроса или напиши свой. Ответы появятся здесь.", retry: false });
    lastRequest.current = null;
  }, [professionId, allowLive, prototypeAllowed, sessionId, authenticated]);

  useEffect(()=>{
    if(!open || prototypeAllowed || !professionId || !sessionId)return;
    let active=true;
    void fetchWorkshopQuota(professionId, sessionId).then(value => {
      if (active && value) setAvailability(value);
    });
    return ()=>{active=false;};
  },[open,prototypeAllowed,professionId,sessionId,authenticated,quotaRevision]);

  // История восстанавливается только с сервера: ни URL, ни хранилище браузера.
  useEffect(() => {
    if (!open || mode !== "live" || !conversationId || restored || !isConversationId(conversationId)) return;
    let active = true;
    void (async () => {
      try {
        const response = await fetch(`${ASSISTANT_CONVERSATIONS_PATH}?conversation_id=${encodeURIComponent(conversationId)}`, {
          credentials: "same-origin",
          cache: "no-store",
          headers: {"X-Session-ID":sessionId},
        });
        if (!response.ok) return;
        const body = await response.json().catch(() => null);
        const rows = Array.isArray(body?.data) ? body.data : [];
        if (!active || activeScope.current.epoch!==scopeEpoch || !rows.length || sending.current) return;
        setMessages(
          rows.flatMap((row: Record<string, unknown>, index: number) => {
            const question = typeof row.question === "string" ? row.question : "";
            const answer = typeof row.answer === "string" ? row.answer : "";
            if (!question || !answer) return [];
            const status = (["success", "out_of_domain", "needs_clarification", "insufficient_data"] as AssistantStatus[]).includes(
              row.status as AssistantStatus
            )
              ? (row.status as AssistantStatus)
              : "success";
            const sources = Array.isArray(row.sources)
              ? row.sources
                  .filter((item: unknown): item is { id: string; title: string } => Boolean(item && typeof item === "object" && "id" in item && "title" in item))
                  .map((item: { id: string; title: string }) => workshopSource(item))
              : [];
            const at = typeof row.created_at === "string" ? new Date(row.created_at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) : "";
            return [
              { id: `${index}-q`, role: "user" as const, text: question, at },
              { id: `${index}-a`, role: "assistant" as const, text: answer, status, sources, at },
            ];
          })
        );
        setRestored(true);
      } catch {
        // История не критична: диалог можно продолжить, ответы придут с сервера.
      }
    })();
    return () => {
      active = false;
    };
  }, [open, mode, conversationId, restored, sessionId, scopeEpoch]);

  useEffect(() => {
    if (!open || !allowLive || conversationId || !sessionId || !professionId || newDialog.current) return;
    let active=true;
    void fetch(ASSISTANT_CONVERSATIONS_PATH,{credentials:'same-origin',cache:'no-store',headers:{'X-Session-ID':sessionId}})
      .then(r=>r.ok?r.json():null).then(body=>{
       const found=body?.data?.find((row:{profession_id:string;id:string})=>row.profession_id===professionId);
       if(active&&found&&activeScope.current.epoch===scopeEpoch&&!sending.current&&!newDialog.current){setConversationId(found.id);setMode('live');}
      }).catch(()=>{});
    return ()=>{active=false;};
  },[open,allowLive,conversationId,sessionId,professionId,scopeEpoch]);

  useEffect(() => {
    if (open && typeof endRef.current?.scrollIntoView === "function") {
      endRef.current.scrollIntoView({ block: "nearest" });
    }
  }, [messages, open, busy]);

  async function ask(questionText: string, requestId: string) {
    if (sending.current || exhausted || closed) return;
    const requestScope=scopeEpoch;
    const check = checkQuestion(questionText);
    if (!check.ok) {
      setFieldError(check.message);
      return;
    }
    setFieldError("");
    const question = check.value;
    const userMessage: WorkshopMessage = { id: `${requestId}-q`, role: "user", text: question, at: nowLabel() };
    setMessages((current) => current.some(m => m.id === userMessage.id) ? current : [...current, userMessage]);
    sending.current=true;
    setBusy(true);
    setBanner({ tone: "notice", text: "Готовим ответ…", retry: false });

    if (!prototypeAllowed) {
      const outcome = await postQuestion({
        professionId: professionId || "",
        sessionId,
        question,
        conversationId,
        requestId,
      });
      if(activeScope.current.epoch!==requestScope)return;
      sending.current=false;
      setQuotaRevision(v=>v+1);
      if (outcome.ok) {
        setMode("live");
        if(outcome.response.status!=="safety_support")setConversationId(outcome.response.conversation_id);
        else {setMessages(current=>current.filter(m=>m.id!==userMessage.id));lastRequest.current=null;}
        setBanner({ tone: "notice", text: "", retry: false });
        setMessages((current) => [
          ...current,
          {
            id: `${requestId}-a`,
            role: "assistant",
            text: outcome.response.answer,
            status: outcome.response.status,
            sources: outcome.response.sources,
            at: nowLabel(),
          },
        ]);
        setBusy(false);
        return;
      }
      const info = workshopError(outcome.status, outcome.code, { authenticated, retryAfterMs: outcome.retryAfterMs });
      if (workshopUnavailable(outcome.status, outcome.code)) {
        setAvailability({ status: "closed" });
        setMessages(current => current.filter(message => message.id !== userMessage.id));
      }
      setBusy(false);
      setBanner({ tone: "error", text: info.message, retry: info.retry });
      return;
    }

    sending.current=false;
    const answer = mockAnswer(factsForMock, question, messages.length);
    setMessages((current) => [
      ...current,
      {
        id: `${requestId}-a`,
        role: "assistant",
        text: answer.answer,
        status: answer.status,
        sources: answer.sources,
        at: nowLabel(),
        prototype: true,
      },
    ]);
    setBusy(false);
    setBanner({
      tone: "mock",
      text: "Это прототип на mock: ответы собраны из каталога, а не сгенерированы сервером.",
      retry: false,
    });
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || closed) return;
    const check = checkQuestion(draft);
    if (!check.ok) {
      setFieldError(check.message);
      return;
    }
    const requestId = newId();
    lastRequest.current = { fingerprint: check.value, requestId };
    setDraft("");
    void ask(check.value, requestId);
  }

  function retry() {
    if (busy) return;
    const pending = lastRequest.current;
    if (!pending) return;
    setBanner({ tone: "notice", text: "Повторяем запрос…", retry: false });
    void ask(pending.fingerprint, pending.requestId);
  }

  function resetConversation() {
    newDialog.current=true;
    setConversationId(null);
    setMessages([]);
    setRestored(false);
    lastRequest.current = null;
    setFieldError("");
    setBanner({ tone: "notice", text: "Начат новый диалог по этой профессии.", retry: false });
    setMode((current) => (current === "prototype" ? "prototype" : "unknown"));
  }

  return (
    <section className={`workshop ${grade>=9?"workshop-senior":"workshop-explorer"}`} aria-labelledby="workshop-title">
      <div className="workshop-head">
        <div>
          <span className="workshop-eyebrow">ПРОФЕССИОНАЛЬНАЯ ПРИМЕРОЧНАЯ</span>
          <h2 id="workshop-title" tabIndex={-1}>Спросить о профессии «{professionName || "выбранной"}»</h2>
          <p>
            Исследуй рабочий день, задачи и навыки специалиста. Задай вопрос о выбранной профессии.
          </p>
          {!closed && <p className="workshop-access">
            {authenticated
              ? "Доступно с аккаунтом: " + questionAllowance(true).label + "."
              : "Вход не обязателен: доступно " + questionAllowance(false).label + ", с аккаунтом — " +
                questionAllowance(true).label + "."}
          </p>}
          {quota && <p className="workshop-access" role="status">Осталось вопросов: {quota.profession_remaining} из {quota.profession_limit}{quota.daily_remaining!==null && ` · за сутки ${quota.daily_remaining} из ${quota.daily_limit}`}</p>}
          <details className="workshop-access"><summary>Если тебе угрожает опасность</summary><p>Обратись к взрослому, которому доверяешь. Если тебе или кому-то рядом сейчас угрожает опасность, по возможности перейди в безопасное место и позвони 112 в России. Мастерская не может вызвать помощь за тебя. Не указывай здесь личные данные.</p></details>
          {exhausted && <p className="workshop-access">Лимит исчерпан. {authenticated?"Продолжи изучение профессии в карточке.":"Войди в аккаунт, чтобы увеличить лимит."}</p>}
        </div>
        <div className="workshop-head-actions">
          {messages.length > 0 && (
            <button type="button" className="pill outline small" onClick={resetConversation} disabled={busy}>
              Новый диалог
            </button>
          )}
          <button
            type="button"
            className={open ? "pill outline small" : "pill primary small"}
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
          >
            {open ? "Свернуть" : "Открыть мастерскую"}
          </button>
        </div>
      </div>

      {open && (
        <div className="workshop-body">
          {prototypeAllowed && (mode === "prototype" || messages.some((item) => item.prototype)) && (
            <div className="workshop-banner workshop-banner-mock" role="status">
              <b>Прототип на mock-данных</b>
              <span>
                Ответы собраны из проверенного каталога «Вектора», генерация на сервере ещё не включена. История этого прототипа живёт
                до перезагрузки страницы.
              </span>
            </div>
          )}

          {visibleBanner.text && (
            <div
              className={`workshop-banner workshop-banner-${visibleBanner.tone}`}
              role={visibleBanner.tone === "error" ? "alert" : "status"}
            >
              <span>{visibleBanner.text}</span>
              {visibleBanner.retry && (
                <button type="button" className="workshop-inline-action" onClick={retry} disabled={busy}>
                  Повторить
                </button>
              )}
            </div>
          )}

          {!closed && (
            <>
              <h3 className="workshop-section-title">С чего начать исследование</h3>
              <div className="workshop-suggestions" aria-label="Рекомендованные вопросы">
                {questions.map((question) => (
                  <button
                    type="button"
                    key={question}
                    className="workshop-chip"
                    disabled={busy || exhausted}
                    onClick={() => {
                      const requestId = newId();
                      lastRequest.current = { fingerprint: question, requestId };
                      void ask(question, requestId);
                    }}
                  >
                    {question}
                  </button>
                ))}
              </div>
            </>
          )}

          {(!closed || messages.length > 0) && <div className="workshop-dialog" role="log" aria-label="Диалог о профессии" aria-live="polite">
            {messages.length === 0 && !busy && (
              <div className="workshop-empty">
                <Image src={dialogArt} alt="" {...imageSize(dialogArt)} sizes="(max-width: 700px) 84px, 160px" />
                <div>
                  <b>Что тебе хочется узнать?</b>
                  <p>
                    {junior
                      ? "Выбери вопрос о профессии или придумай свой."
                      : "Выбери один из вопросов выше или напиши свой — ответ появится здесь и сохранится в диалоге."}
                  </p>
                </div>
              </div>
            )}

            {messages.map((message) => (
              <article key={message.id} className={`workshop-message workshop-message-${message.role}`}>
                <div className="workshop-bubble">
                  {message.role === "assistant" && message.status && statusBadge[message.status] && (
                    <span className={`workshop-status workshop-status-${statusBadge[message.status]!.tone}`}>
                      {statusBadge[message.status]!.label}
                    </span>
                  )}
                  <p>{message.text}</p>
                  {message.role === "assistant" && message.status && statusNote(message.status) && (
                    <small className="workshop-note">{statusNote(message.status)}</small>
                  )}
                  {message.role === "assistant" && Boolean(message.sources?.length) && (
                    <div className="workshop-sources">
                      <span>Источники</span>
                      {message.sources!.map((source) => source.url ? (
                        <a key={source.id} href={source.url} rel="noopener noreferrer" target="_blank">
                          {source.title} · Внешний источник, не проверено · {source.accessed_at?.slice(0, 10)}
                        </a>
                      ) : <span key={source.id}>{source.title}</span>)}
                    </div>
                  )}
                </div>
                <time>{message.at}</time>
              </article>
            ))}

            {busy && (
              <article className="workshop-message workshop-message-assistant">
                <div className="workshop-bubble workshop-typing" role="status">
                  <span aria-hidden="true" />
                  <span aria-hidden="true" />
                  <span aria-hidden="true" />
                  <em>Формируем ответ…</em>
                </div>
              </article>
            )}
            <div ref={endRef} />
          </div>
          }

          {!closed && <form className="workshop-form" onSubmit={submit} noValidate>
            <label htmlFor="workshop-question" className="workshop-label">
              Твой вопрос
            </label>
            <textarea
              id="workshop-question"
              value={draft}
              maxLength={QUESTION_MAX}
              rows={3}
              placeholder="Например: какие пробы помогут понять, подходит ли мне эта профессия?"
              onChange={(event) => {
                setDraft(event.target.value);
                if (fieldError) setFieldError("");
              }}
              aria-invalid={Boolean(fieldError)}
              aria-describedby={fieldError ? "workshop-field-error workshop-privacy" : "workshop-privacy"}
            />
            <div className="workshop-form-row">
              <small className={draft.trim().length > QUESTION_MAX ? "workshop-counter over" : "workshop-counter"}>
                {draft.trim().length} / {QUESTION_MAX}
              </small>
              <button type="submit" className="pill primary small" disabled={busy || exhausted || draft.trim().length === 0}>
                {busy ? "Отправляем…" : "Спросить →"}
              </button>
            </div>
            {fieldError && (
              <p className="workshop-field-error" id="workshop-field-error" role="alert">
                {fieldError}
              </p>
            )}
          </form>}

          <p className="workshop-footnote" id="workshop-privacy">
            Мастерская отвечает только по выбранной профессии и ссылается на каталог «Вектора». Ссылки вне каталога помечаются как
            внешние и непроверенные, с датой обращения. Личные данные и идентификаторы не передаются в ссылках, а история не
            сохраняется в браузере.
          </p>
        </div>
      )}
    </section>
  );
}
