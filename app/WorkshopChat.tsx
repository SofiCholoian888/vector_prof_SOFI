"use client";
import Image from "next/image";
import { imageSize } from "@/lib/image-sizes";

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
  postQuestion,
  suggestedQuestions,
  workshopError,
  type AssistantStatus,
  type WorkshopMessage,
} from "@/lib/workshop";
import "./workshop.css";

type Props = {
  /** Профессия, по которой сейчас открыт профиль. Смена профессии = новый диалог. */
  professionId: string | null;
  professionName: string;
  /** Идентификатор серверной сессии диагностики (X-Session-ID). */
  sessionId: string;
  /** Ученику 9–11 класса показываем мастерскую сразу; младшим — по кнопке. */
  defaultOpen?: boolean;
  grade: number;
  /** Есть ли подтверждённый аккаунт — влияет только на лимиты и подсказки. */
  authenticated?: boolean;
  trialQuestion?: string;
};

type Banner = { tone: "error" | "notice"; text: string; retry?: boolean };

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
  sessionId,
  defaultOpen = false,
  grade,
  authenticated = false,
  trialQuestion,
}: Props) {
  const [open, setOpen] = useState(defaultOpen);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<WorkshopMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<Banner>({ tone: "notice", text: "", retry: false });
  const [fieldError, setFieldError] = useState("");
  const [restored, setRestored] = useState(false);
  const [availability, setAvailability] = useState<WorkshopAvailability | null>(null);
  const quota = availability?.status === "available" ? availability.quota : null;
  const closed = availability?.status === "closed";
  const visibleBanner = closed
    ? { tone: "notice", text: WORKSHOP_CLOSED_MESSAGE, retry: false }
    : banner;
  const [quotaRevision,setQuotaRevision]=useState(0);
  const exhausted=quota!==null && (quota.profession_remaining===0 || quota.daily_remaining===0);
  const scope=JSON.stringify([sessionId,professionId,authenticated]);
  const activeScope=useRef({key:scope,epoch:0});
  if(activeScope.current.key!==scope)activeScope.current={key:scope,epoch:activeScope.current.epoch+1};
  const scopeEpoch=activeScope.current.epoch;
  const sending=useRef(false);
  const newDialog=useRef(false);

  const lastRequest = useRef<{ fingerprint: string; requestId: string } | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const questions = useMemo(() => {
    const suggested = suggestedQuestions();
    return trialQuestion ? [trialQuestion, ...suggested] : suggested;
  }, [trialQuestion]);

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
    setBanner({ tone: "notice", text: "", retry: false });
    lastRequest.current = null;
  }, [professionId, sessionId, authenticated]);

  useEffect(()=>{
    if(!open || !professionId || !sessionId)return;
    let active=true;
    void fetchWorkshopQuota(professionId, sessionId).then(value => {
      if (active && value) setAvailability(value);
    });
    return ()=>{active=false;};
  },[open,professionId,sessionId,authenticated,quotaRevision]);

  // История восстанавливается только с сервера: ни URL, ни хранилище браузера.
  useEffect(() => {
    if (!open || !conversationId || restored || !isConversationId(conversationId)) return;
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
            const status = (["success", "out_of_domain", "needs_clarification", "insufficient_data", "safety_support"] as AssistantStatus[]).includes(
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
  }, [open, conversationId, restored, sessionId, scopeEpoch]);

  useEffect(() => {
    if (!open || conversationId || !sessionId || !professionId || newDialog.current) return;
    let active=true;
    void fetch(ASSISTANT_CONVERSATIONS_PATH,{credentials:'same-origin',cache:'no-store',headers:{'X-Session-ID':sessionId}})
      .then(r=>r.ok?r.json():null).then(body=>{
       const found=body?.data?.find((row:{profession_id:string;id:string})=>row.profession_id===professionId);
       if(active&&found&&activeScope.current.epoch===scopeEpoch&&!sending.current&&!newDialog.current){setConversationId(found.id);}
      }).catch(()=>{});
    return ()=>{active=false;};
  },[open,conversationId,sessionId,professionId,scopeEpoch]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog) dialog.scrollTop = dialog.scrollHeight;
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
    setBanner({ tone: "notice", text: "", retry: false });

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
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || closed) return;
    const check = checkQuestion(draft);
    if (!check.ok) {
      setFieldError(check.message);
      return;
    }
    const requestId = crypto.randomUUID();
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
  }

  const guide = "/assets/mascots/snegurochka/snegurochka_curious.webp";
  return (
    <section className={`workshop ${grade >= 9 ? "workshop-senior" : "workshop-explorer"}`} aria-labelledby="workshop-title">
      <header className="workshop-head">
        <Image src={guide} alt="" {...imageSize(guide)} sizes="56px" />
        <div>
          <h2 id="workshop-title" tabIndex={-1}>Мастерская профессий</h2>
          <p>Хочешь узнать больше? Спроси о профессии «{professionName}».</p>
        </div>
        <button type="button" className={`pill ${open ? "outline" : "primary"} small`} onClick={() => setOpen(value => !value)}
          aria-expanded={open} aria-controls="workshop-body">
          {open ? "Свернуть" : "Открыть мастерскую"}
        </button>
      </header>

      {open && (
        <div id="workshop-body" className="workshop-body">
          {visibleBanner.text && (
            <div className={`workshop-banner workshop-banner-${visibleBanner.tone}`} role={visibleBanner.tone === "error" ? "alert" : "status"}>
              <span>{visibleBanner.text}</span>
              {visibleBanner.retry && <button type="button" className="workshop-inline-action" onClick={retry} disabled={busy}>Повторить</button>}
            </div>
          )}

          {!closed && !messages.length && !busy && (
            <div className="workshop-suggestions" aria-label="Рекомендованные вопросы">
              {questions.map(question => (
                <button type="button" key={question} className="workshop-chip" disabled={exhausted} onClick={() => {
                  const requestId = crypto.randomUUID();
                  lastRequest.current = { fingerprint: question, requestId };
                  void ask(question, requestId);
                }}>{question}</button>
              ))}
            </div>
          )}

          {(messages.length > 0 || busy) && (
            <div ref={dialogRef} className="workshop-dialog" role="log" aria-label="Диалог о профессии" aria-live="polite" tabIndex={0}>
              {messages.map(message => (
                <article key={message.id} className={`workshop-message workshop-message-${message.role}`} aria-label={message.role === "assistant" ? "Ответ мастерской" : "Твой вопрос"}>
                  <div className="workshop-bubble">
                    {message.role === "assistant" && message.status && statusBadge[message.status] && (
                      <span className={`workshop-status workshop-status-${statusBadge[message.status]!.tone}`}>
                        {statusBadge[message.status]!.label}
                      </span>
                    )}
                    <p>{message.text}</p>
                    {message.role === "assistant" && message.status === "safety_support" && (
                      <small className="workshop-note">Сообщение помощи не сохраняется в истории.</small>
                    )}
                    {message.role === "assistant" && Boolean(message.sources?.length) && (
                      <ul className="workshop-sources" aria-label="Источники">
                        {message.sources!.map(source => source.url ? (
                          <li key={source.id}>
                            <a href={source.url} rel="noopener noreferrer" target="_blank">{source.title} ↗</a>
                            <small>Внешний источник · непроверен{source.accessed_at ? ` · ${source.accessed_at.slice(0, 10)}` : ""}</small>
                          </li>
                        ) : <li key={source.id}>{source.title}<small>Каталог «Вектора»</small></li>)}
                      </ul>
                    )}
                  </div>
                  <time>{message.at}</time>
                </article>
              ))}
              {busy && <p className="workshop-typing" role="status">Формируем ответ…</p>}
            </div>
          )}

          {!closed && (
            <>
              {exhausted && <p className="workshop-limit" role="status">Лимит вопросов исчерпан. {authenticated ? "Продолжи знакомство с профессией в карточке." : "Войди, чтобы увеличить лимит."}</p>}
              <form className="workshop-form" onSubmit={submit} noValidate>
                <label htmlFor="workshop-question">Твой вопрос</label>
                <div className="workshop-composer">
                  <textarea id="workshop-question" value={draft} maxLength={QUESTION_MAX} rows={2}
                    placeholder="Задай вопрос о профессии…" onChange={event => {
                      setDraft(event.target.value);
                      if (fieldError) setFieldError("");
                    }} aria-invalid={Boolean(fieldError)} aria-describedby={fieldError ? "workshop-field-error" : undefined} />
                  <button type="submit" className="pill primary small" disabled={busy || exhausted || !draft.trim()}>Спросить</button>
                </div>
                {fieldError && <p className="workshop-field-error" id="workshop-field-error" role="alert">{fieldError}</p>}
              </form>
              {messages.length > 0 && <button type="button" className="workshop-inline-action" onClick={resetConversation} disabled={busy}>Новый диалог</button>}
            </>
          )}

          <details className="workshop-access">
            <summary>Источники, лимиты и безопасность</summary>
            <p>Мастерская отвечает о выбранной профессии. Ссылки вне каталога помечены как непроверенные.</p>
            <p>Не указывай имя, контакты и другие личные данные. История диалога доступна в этой диагностике.</p>
            {!closed && <p>{authenticated ? questionAllowance(true).label : `${questionAllowance(false).label}. С аккаунтом ${questionAllowance(true).label}.`}{quota && ` Осталось вопросов по профессии: ${quota.profession_remaining}.`}</p>}
            <p>Если тебе угрожает опасность, обратись к взрослому, которому доверяешь. В экстренной ситуации позвони 112. Мастерская не может вызвать помощь за тебя.</p>
          </details>
        </div>
      )}
    </section>
  );
}
