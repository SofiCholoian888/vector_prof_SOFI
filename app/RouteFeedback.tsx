"use client";

import { useEffect, useRef, useState } from "react";
import { API_BASE } from "@/lib/api";
import { routeActionError } from "@/lib/route-actions";
import { sessionHeader } from "@/lib/session-store";

const questions = [
  ["clarity", "Насколько понятна диагностика?", "Совсем непонятна", "Очень понятна"],
  ["recommendations", "Насколько подходят рекомендации?", "Совсем не подходят", "Полностью подходят"],
  ["navigation", "Насколько удобно пользоваться сайтом?", "Очень неудобно", "Очень удобно"],
  ["usefulness", "Насколько полезен маршрут?", "Совсем не полезен", "Очень полезен"],
] as const;

export default function RouteFeedback() {
  const [saved, setSaved] = useState(false);
  const [ready, setReady] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const inFlight = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    const headers = sessionHeader({ mode: "own" }, localStorage);
    if (!headers) {
      setError("Сначала пройди диагностику, чтобы оставить отзыв.");
      return;
    }
    setError("");
    void fetch(`${API_BASE}/api/feedback`, { headers, cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error(routeActionError(response.status));
        const result = await response.json();
        if (typeof result.saved !== "boolean") throw new Error("Не удалось проверить сохранение отзыва.");
        if (!controller.signal.aborted) { setSaved(result.saved); setReady(true); }
      }).catch(() => {
        if (!controller.signal.aborted) setError("Не удалось загрузить отзыв. Попробуй ещё раз.");
      });
    return () => controller.abort();
  }, [loadAttempt]);

  async function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || !ready || saved) return;
    const fields = new FormData(event.currentTarget);
    const headers = sessionHeader({ mode: "own" }, localStorage);
    if (!headers) { setError("Чтобы оставить отзыв, сначала пройди диагностику."); return; }
    const body = {
      ...Object.fromEntries(questions.map(([key]) => [key, Number(fields.get(key))])),
      comment: String(fields.get("comment") ?? "").trim(),
      // A single submission per diagnostic session survives refresh, device changes and lost responses.
      request_id: headers["X-Session-ID"],
    };
    inFlight.current = true;
    setSending(true);
    setError("");
    try {
      const response = await fetch(`${API_BASE}/api/feedback`, {
        method: "POST", credentials: "same-origin", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(routeActionError(response.status));
      const result = await response.json();
      if (result?.status !== "saved") throw new Error("Не удалось сохранить отзыв. Попробуй ещё раз.");
      setSaved(true);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Не удалось сохранить отзыв. Попробуй ещё раз.");
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  return <section className="vector-journey-panel route-actions" aria-labelledby="route-feedback-title">
    <h2 id="route-feedback-title">Как тебе Вектор?</h2>
    {saved ? <p role="status">Спасибо! Твой отзыв сохранён.</p> : ready ? <form onSubmit={send}>
      <p>Выбери оценку от 1 до 5 для каждого вопроса.</p>
      <fieldset disabled={sending} className="route-feedback-fields">
        <legend>Твои оценки</legend>
        {questions.map(([key, title, low, high]) => <fieldset className="route-rating" key={key} aria-describedby={`route-rating-${key}-scale`}>
          <legend>{title}</legend>
          <div className="route-rating-options">{[1, 2, 3, 4, 5].map(value =>
            <label key={value}><input type="radio" name={key} value={value} required /><span>{value}</span></label>
          )}</div>
          <div className="route-rating-endpoints" id={`route-rating-${key}-scale`}><span>1 — {low}</span><span>5 — {high}</span></div>
        </fieldset>)}
        <label>Комментарий — по желанию<textarea name="comment" maxLength={2000} rows={3} placeholder="Что было удобно, а что стоит улучшить? Не указывай ФИО и контакты." /></label>
      </fieldset>
      <button className="pill outline" type="submit" disabled={sending}>{sending ? "Отправляем…" : "Отправить отзыв"}</button>
    </form> : !error && <p role="status">Проверяем, сохранён ли отзыв…</p>}
    {error && <p role="alert">{error}</p>}
    {!ready && error && <button className="pill outline" type="button" onClick={() => setLoadAttempt(count => count + 1)}>Повторить проверку</button>}
  </section>;
}
