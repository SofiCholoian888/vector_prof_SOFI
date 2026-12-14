"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { imageSize } from "@/lib/image-sizes";
import { checkPdfFile, IMPORT_LIMITS, importPath, readImportResponse, type DiagnosticsImport } from "@/lib/diagnostics-import";
import "./import.css";

type Props = {
  sessionId: string;
  initialImportId: string | null;
  onImportChange: (importId: string | null) => void;
  onContinueImport: (importId: string, grade: number) => void;
  onStartQuestionnaire: () => void;
  onNewSession: () => void;
};

const guide = "/assets/mascots/leshii/leshii_checklist.png";

export default function ImportScreen({ sessionId, initialImportId, onImportChange, onContinueImport, onStartQuestionnaire, onNewSession }: Props) {
  const [current, setCurrent] = useState<DiagnosticsImport | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [working, setWorking] = useState(Boolean(initialImportId));
  const [grade, setGrade] = useState(0);
  const [message, setMessage] = useState("");
  const [dragging, setDragging] = useState(false);
  const [replacement, setReplacement] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const polls = useRef(0);

  function accept(result: DiagnosticsImport) {
    setCurrent(result);
    setGrade(result.profileGrade ?? 0);
    setWorking(result.status === "queued" || result.status === "processing");
    if (result.status === "failed") setMessage("Не удалось прочитать отчёт. Загрузи файл ещё раз.");
  }

  async function load(id: string, signal: AbortSignal) {
    const response = await fetch(importPath(id), {
      credentials: "same-origin", cache: "no-store", headers: { "X-Session-ID": sessionId }, signal,
    });
    const outcome = readImportResponse(response.status, await response.json().catch(() => null));
    if (signal.aborted) return;
    if (outcome.kind !== "imported" || outcome.import.importId !== id) {
      setWorking(false);
      setMessage(outcome.kind === "imported" ? "Не удалось открыть результаты." : outcome.message);
      return;
    }
    accept(outcome.import);
  }

  useEffect(() => {
    if (!initialImportId || !sessionId || current?.importId === initialImportId) return;
    const controller = new AbortController();
    setWorking(true);
    void load(initialImportId, controller.signal).catch(() => {
      if (!controller.signal.aborted) {
        setWorking(false);
        setMessage("Не удалось открыть результаты. Проверь интернет и попробуй снова.");
      }
    });
    return () => controller.abort();
    // On return from clarification or F5, look up only the owned parsed results.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialImportId, sessionId]);

  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => {
    if (!working || !current || !["queued", "processing"].includes(current.status)) return;
    if (polls.current >= 60) {
      setWorking(false);
      setMessage("Это заняло больше времени, чем обычно. Попробуй открыть результаты позже.");
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      polls.current += 1;
      void load(current.importId, controller.signal).catch(() => {
        if (!controller.signal.aborted) {
          setWorking(false);
          setMessage("Не удалось открыть результаты. Проверь интернет и попробуй снова.");
        }
      });
    }, 2500);
    return () => { window.clearTimeout(timer); controller.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, working, sessionId]);

  async function send(next: File) {
    const check = checkPdfFile(next);
    if (!check.ok) { setMessage(check.message); return; }
    if (!sessionId || working) return;
    const controller = new AbortController();
    operation.current?.abort();
    operation.current = controller;
    setFile(next);
    setMessage("");
    setWorking(true);
    polls.current = 0;
    const form = new FormData();
    form.append(IMPORT_LIMITS.field, next, next.name);
    const headers = { "X-Session-ID": sessionId };
    try {
      const setup = await fetch("/api/track/select", {
        method: "POST", credentials: "same-origin", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ trackType: "explore" }), signal: controller.signal,
      });
      if (!setup.ok) throw new Error("Could not start import");
      const response = await fetch(importPath(), {
        method: "POST", body: form, credentials: "same-origin", headers, signal: controller.signal,
      });
      const outcome = readImportResponse(response.status, await response.json().catch(() => null));
      if (controller.signal.aborted) return;
      if (outcome.kind !== "imported") {
        setMessage(outcome.message);
        setWorking(false);
        return;
      }
      setReplacement(false);
      accept(outcome.import);
      onImportChange(outcome.import.importId);
    } catch {
      if (!controller.signal.aborted) {
        setMessage("Не удалось загрузить результаты. Проверь интернет и попробуй снова.");
        setWorking(false);
      }
    }
  }

  async function confirmGrade() {
    if (!current || grade < 6 || grade > 11 || working) return;
    const controller = new AbortController();
    operation.current = controller;
    setWorking(true);
    setMessage("");
    try {
      const response = await fetch(importPath(current.importId), {
        method: "PATCH", credentials: "same-origin", signal: controller.signal,
        headers: { "X-Session-ID": sessionId, "Content-Type": "application/json" },
        body: JSON.stringify({ grade }),
      });
      const outcome = readImportResponse(response.status, await response.json().catch(() => null));
      if (controller.signal.aborted) return;
      if (outcome.kind === "imported") accept(outcome.import);
      else setMessage(outcome.message);
    } catch {
      if (!controller.signal.aborted) setMessage("Не удалось сохранить класс. Попробуй ещё раз.");
    } finally {
      if (!controller.signal.aborted) setWorking(false);
    }
  }

  async function remove() {
    if (!current || working || !window.confirm("Удалить загруженные результаты диагностики?")) return;
    const controller = new AbortController();
    operation.current = controller;
    setWorking(true);
    setMessage("");
    try {
      const response = await fetch(importPath(current.importId), {
        method: "DELETE", credentials: "same-origin", signal: controller.signal, headers: { "X-Session-ID": sessionId },
      });
      if (!response.ok) throw new Error("Could not remove import");
      if (controller.signal.aborted) return;
      setCurrent(null);
      setFile(null);
      onImportChange(null);
    } catch {
      if (!controller.signal.aborted) setMessage("Не удалось удалить результаты. Попробуй ещё раз.");
    } finally {
      if (!controller.signal.aborted) setWorking(false);
    }
  }

  const complete = current?.status === "completed" && !replacement && !working;
  const needsGrade = complete && current.profileReadiness === "needs_grade";
  const gradeConflict = needsGrade && current.documentGrade !== null && current.profileGrade !== null && current.profileGrade !== current.documentGrade;
  const insufficient = complete && current.profileReadiness === "insufficient_data";
  const ready = complete && !needsGrade && !insufficient && current.grade !== null;

  return (
    <section className="import-card" aria-labelledby="import-title">
      <header className="import-head">
        <div>
          <h1 id="import-title">Загрузи результаты диагностики</h1>
          {(!current || replacement) && !working && <p>Если ты уже прошёл «Билет в будущее», используй готовые результаты.</p>}
        </div>
        <Image src={guide} alt="" {...imageSize(guide)} sizes="(max-width: 700px) 90px, 140px" />
      </header>

      {working && (
        <div className="import-progress" role="status">
          <div className="import-progress-bar" aria-hidden="true"><span /></div>
          <p>Изучаем результаты твоей диагностики…</p>
        </div>
      )}

      {!working && !complete && (
        <>
          <div className={`import-drop${dragging ? " dragging" : ""}`}
            onDragOver={event => { event.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={event => {
              event.preventDefault();
              setDragging(false);
              const selected = event.dataTransfer.files[0];
              if (selected) void send(selected);
            }}>
            <input id="import-file" aria-describedby="import-file-help" className="import-file-input" type="file" accept={IMPORT_LIMITS.accept}
              onChange={event => {
                const selected = event.target.files?.[0];
                event.target.value = "";
                if (selected) void send(selected);
              }} />
            <label htmlFor="import-file" className="import-file-label">
              <span className="import-file-icon" aria-hidden="true">↑</span>
              <strong>Выбрать PDF</strong>
              <span>или перетащи файл сюда</span>
            </label>
          </div>
          <p id="import-file-help" className="import-hint">Подойдёт оригинал отчёта «Билет в будущее» до {IMPORT_LIMITS.maxBytes / (1024 * 1024)} МБ и {IMPORT_LIMITS.maxPages} страниц. Сам PDF после обработки не хранится.</p>
          <div className="import-actions">
            {message && file && <button className="pill outline" type="button" onClick={() => void send(file)}>Повторить загрузку</button>}
            {replacement && current && <button className="pill outline" type="button" onClick={() => { setReplacement(false); setFile(null); setMessage(""); }}>К загруженным результатам</button>}
            <button type="button" className="import-link" onClick={onStartQuestionnaire}>Пройти диагностику в «Векторе»</button>
          </div>
        </>
      )}

      {complete && (
        <div className="import-outcome" aria-live="polite">
          <h2>{insufficient ? "Не удалось прочитать результаты" : "Результаты загружены"}</h2>
          {current.extractionStatus === "partial" && !insufficient && <p>Часть данных прочитать не удалось. На рекомендации повлияют только распознанные результаты и твои ответы.</p>}
          {needsGrade && (
            <form className="import-grade" onSubmit={event => { event.preventDefault(); void confirmGrade(); }}>
              <p>{gradeConflict
                ? `В отчёте указан ${current.documentGrade} класс, а для этой диагностики выбран ${current.profileGrade}. Уточни, какой класс использовать.`
                : "Уточни свой класс, чтобы получить подходящие рекомендации."}</p>
              <label htmlFor="import-grade">Твой класс</label>
              <select id="import-grade" value={grade} onChange={event => setGrade(Number(event.target.value))}>
                <option value={0} disabled>Выбери класс</option>
                {Array.from({ length: 6 }, (_, index) => index + 6)
                  .filter(value => current.profileGrade === null || value === current.profileGrade)
                  .map(value => <option key={value} value={value}>{value} класс</option>)}
              </select>
              <div className="import-actions">
                <button type="submit" className="pill primary" disabled={grade < 6 || grade > 11}>Подтвердить класс</button>
                {current.profileGrade !== null && <button type="button" className="import-link" onClick={onNewSession}>Начать для другого класса</button>}
              </div>
            </form>
          )}
          {ready && <p>Ответь на несколько вопросов, чтобы мы смогли точнее подобрать твой маршрут.</p>}
          {insufficient && <p>В отчёте недостаточно данных для рекомендаций. Можно пройти диагностику в «Векторе».</p>}
          <div className="import-actions">
            {ready && <button type="button" className="pill primary" onClick={() => current.grade && onContinueImport(current.importId, current.grade)}>Продолжить</button>}
            {insufficient && <button type="button" className="pill primary" onClick={onStartQuestionnaire}>Пройти диагностику</button>}
            <button type="button" className="import-link" onClick={() => { setReplacement(true); setFile(null); setMessage(""); }}>Заменить файл</button>
          </div>
          <details className="import-privacy">
            <summary>Управление результатами</summary>
            <button type="button" className="import-link" onClick={() => void remove()}>Удалить загруженные результаты</button>
          </details>
        </div>
      )}
      {message && <p className="import-error" role="alert">{message}</p>}
    </section>
  );
}
