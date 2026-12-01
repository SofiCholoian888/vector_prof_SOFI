"use client";
import Image from "next/image";

import { useEffect, useRef, useState } from "react";

import {
  IMPORT_LIMITS,
  canRetry,
  checkPdfFile,
  extractionLabel,
  formatBytes,
  importErrorText,
  importPath,
  parseImportBody,
  readinessActions,
  readinessLabel,
  readImportResponse,
  statusLabel,
  type DiagnosticsImport,
} from "@/lib/diagnostics-import";
import "./import.css";
import { activateBvbSession, beginBvbImport } from "@/lib/demo-backend";

type Props = {
  grade: number;
  onGradeChange: (grade: number) => void;
  onStartQuestionnaire: () => void;
  onContinue: (importId: string) => void;
  /** Демо-режим: тоже обычный путь, но без анкеты. */
  onOpenDemo: () => void;
};

type Phase = "idle" | "uploading" | "tracking" | "done" | "failed" | "unavailable";

const POLL_DELAY = 2500;
const POLL_LIMIT = 60;

function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

export default function DiagnosticsImport({ grade, onGradeChange, onStartQuestionnaire, onOpenDemo, onContinue }: Props) {
  const [sessionId, setSessionId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [fileError, setFileError] = useState("");
  const [message, setMessage] = useState("");
  const [attempts, setAttempts] = useState(0);
  const [current, setCurrent] = useState<DiagnosticsImport | null>(null);
  const [notice, setNotice] = useState("");
  const [dragging, setDragging] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pollsRef = useRef(0);

  useEffect(() => () => abortRef.current?.abort(), []);

  // Опрос статуса: только пока документ в работе и пользователь не отменил импорт.
  useEffect(() => {
    if (phase !== "tracking" || !current || !["queued", "processing"].includes(current.status)) return;
    if (pollsRef.current >= POLL_LIMIT) {
      setPhase("failed");
      setMessage("Документ обрабатывается дольше обычного. Можно повторить позже — импорт сохранится на сервере.");
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      pollsRef.current += 1;
      try {
        const response = await fetch(importPath(current.importId), {
          credentials: "same-origin",
          cache: "no-store",
          headers: sessionId ? { "X-Session-ID": sessionId } : {},
          signal: controller.signal,
        });
        const body = await response.json().catch(() => null);
        if (!response.ok) {
          if (response.status === 404 || response.status === 503) {
            setPhase("unavailable");
            setMessage("Сервер перестал отвечать по импорту. Ответы не потеряны — можно пройти обычную диагностику.");
            return;
          }
          setPhase("failed");
          setMessage(importErrorText(response.status, typeof body?.code === "string" ? body.code : undefined));
          return;
        }
        const parsed = parseImportBody(body);
        if (!parsed) {
          setPhase("failed");
          setMessage("Сервер вернул неожиданный ответ. Повторите проверку статуса позже.");
          return;
        }
        setCurrent(parsed);
        if (parsed.status === "completed") setPhase("done");
        else if (parsed.status === "failed") setPhase("failed");
      } catch (error) {
        if ((error as { name?: string })?.name !== "AbortError") {
          setPhase("failed");
          setMessage("Не удалось узнать статус импорта. Проверьте связь и повторите.");
        }
      }
    }, POLL_DELAY);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [phase, current, sessionId]);

  function pick(next: File | null) {
    setFileError("");
    setNotice("");
    setMessage("");
    if (!next) {
      setFile(null);
      return;
    }
    const check = checkPdfFile(next);
    if (!check.ok) {
      setFile(null);
      setFileError(check.message);
      setPhase("idle");
      return;
    }
    setFile(next);
    setCurrent(null);
    setAttempts(0);
    setPhase("idle");
  }

  async function send() {
    if (!file) {
      setFileError("Сначала выберите PDF-файл.");
      return;
    }
    if (!(grade >= 6 && grade <= 11)) {
      setFileError("Импорт доступен для 6–11 классов.");
      return;
    }
    setFileError("");
    setNotice("");
    setMessage("");
    setPhase("uploading");
    pollsRef.current = 0;
    const controller = new AbortController();
    abortRef.current = controller;
    const form = new FormData();
    form.append(IMPORT_LIMITS.field, file, file.name);
    form.append("grade", String(grade));
    try {
      const uploadSession = await beginBvbImport(grade);
      setSessionId(uploadSession);
      const response = await fetch(importPath(), {
        method: "POST",
        body: form,
        credentials: "same-origin",
        cache: "no-store",
        headers: { "X-Session-ID": uploadSession },
        signal: controller.signal,
      });
      const body = await response.json().catch(() => null);
      const outcome = readImportResponse(response.status, body);
      if (outcome.kind === "unavailable") {
        setPhase("unavailable");
        setMessage(outcome.message);
        return;
      }
      if (outcome.kind === "rejected") {
        setPhase("failed");
        setAttempts((value) => value + 1);
        setMessage(outcome.message);
        return;
      }
      setCurrent(outcome.import);
      setPhase(outcome.import.status === "completed" ? "done" : outcome.import.status === "failed" ? "failed" : "tracking");
      if (outcome.import.status === "failed") {
        setMessage(outcome.import.error || "Документ не удалось разобрать. Можно загрузить другой файл или пройти анкету.");
      }
    } catch (error) {
      if ((error as { name?: string })?.name === "AbortError") {
        setPhase("idle");
        setNotice("Загрузка отменена. Файл можно выбрать заново.");
        return;
      }
      setPhase("failed");
      setAttempts((value) => value + 1);
      setMessage("Нет связи с сервером. Проверьте интернет и повторите — файл не отправлен.");
    }
  }

  async function retryImport() {
    if (!current) {
      await send();
      return;
    }
    if (attempts >= IMPORT_LIMITS.maxRetries) return;
    setMessage("");
    setPhase("uploading");
    setAttempts((value) => value + 1);
    pollsRef.current = 0;
    try {
      const response = await fetch(importPath(current.importId, "retry"), {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: sessionId ? { "X-Session-ID": sessionId } : {},
      });
      const body = await response.json().catch(() => null);
      const outcome = readImportResponse(response.status, body);
      if (outcome.kind === "imported") {
        setCurrent(outcome.import);
        setPhase(outcome.import.status === "queued" || outcome.import.status === "processing" ? "tracking" : outcome.import.status === "completed" ? "done" : "failed");
        if (outcome.import.status === "failed") setMessage(outcome.import.error || "Повторная обработка не помогла.");
        return;
      }
      setPhase(outcome.kind === "unavailable" ? "unavailable" : "failed");
      setMessage(outcome.kind === "unavailable" ? outcome.message : outcome.message);
    } catch {
      setPhase("failed");
      setMessage("Нет связи с сервером. Повторите позже.");
    }
  }

  async function cancelImport() {
    abortRef.current?.abort();
    const target = current;
    setCurrent(null);
    setPhase("idle");
    setMessage("");
    setAttempts(0);
    setNotice(
      target
        ? "Импорт отменён. Сессия и выбранный класс сохранены — можно пройти обычную анкету."
        : "Действие отменено. Сессия сохранена."
    );
    if (target) {
      try {
        await fetch(importPath(target.importId), {
          method: "DELETE",
          credentials: "same-origin",
          cache: "no-store",
          headers: sessionId ? { "X-Session-ID": sessionId } : {},
        });
      } catch {
        // Отмена импорта не должна ломать сценарий: сессия остаётся рабочей.
      }
    }
  }

  const working = phase === "uploading" || phase === "tracking";
  const unreadProfile = current?.details?.unreadLearningProfile;
  const readyToContinue = current?.profileReadiness === "needs_clarification" &&
    (current.extractionStatus === "parsed" || (current.extractionStatus === "partial" && typeof unreadProfile === "string"));

  return (
    <section className="import-card" aria-labelledby="import-title">
      <header className="import-head">
        <div>
          <span className="import-eyebrow">ВХОД · ИМПОРТ ДОКУМЕНТА</span>
          <h1 id="import-title">Загрузить результат «Билета в будущее»</h1>
          <p>
            Если ты уже проходил диагностику на платформе «Билет в будущее», загрузи PDF с результатами — мы прочитаем ответы и
            продолжим с уточняющих вопросов. Анкету заново проходить не нужно.
          </p>
        </div>
        <Image src="/assets/mascots/leshii/leshii_checklist.png" alt="" width={1312} height={1199} sizes="(max-width: 700px) 40vw, 260px" />
      </header>

      <div className="import-limits" role="note">
        <b>Что можно загрузить</b>
        <ul>
          <li>файл PDF до {formatBytes(IMPORT_LIMITS.maxBytes)};</li>
          <li>не больше {IMPORT_LIMITS.maxPages} страниц;</li>
          <li>только документ с текстовым слоем — сканы и фото не подойдут;</li>
          <li>документ с результатами «Билет в будущее», а не справка или скриншот.</li>
        </ul>
        <small>Лимиты проверяются до отправки: неподходящий файл не уйдёт на сервер.</small>
      </div>

      <div className="import-grade">
        <label htmlFor="import-grade">В каком ты классе?</label>
        <select id="import-grade" value={grade} onChange={(event) => onGradeChange(Number(event.target.value))} disabled={working || current !== null}>
          {grade < 6 && <option value={grade}>{grade} класс</option>}
          {Array.from({ length: 6 }, (_, index) => (
            <option key={index} value={index + 6}>
              {index + 6} класс
            </option>
          ))}
        </select>
        <small>Класс обязателен: без него нельзя подобрать вопросы и рекомендации.</small>
      </div>

      <div
        className={`import-drop${dragging ? " dragging" : ""}${file ? " has-file" : ""}`}
        onDragOver={(event) => {
          event.preventDefault();
          if (!working) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          if (!working) pick(event.dataTransfer.files?.[0] ?? null);
        }}
      >
        <input
          ref={inputRef}
          id="import-file"
          className="import-file-input"
          type="file"
          accept={IMPORT_LIMITS.accept}
          disabled={working}
          onChange={(event) => pick(event.target.files?.[0] ?? null)}
        />
        <label htmlFor="import-file" className="import-file-label">
          <span className="import-file-icon" aria-hidden="true">
            ⤒
          </span>
          <span>
            <b>{file ? "Файл выбран" : "Выбрать PDF"}</b>
            <small>{file ? "Можно заменить другим файлом" : "или перетащить файл сюда"}</small>
          </span>
        </label>

        {file && (
          <div className="import-file-card">
            <div>
              <b title={file.name}>{file.name}</b>
              <span>
                {formatBytes(file.size)} · PDF
              </span>
            </div>
            <div className="import-file-actions">
              <button type="button" className="import-link" onClick={() => inputRef.current?.click()} disabled={working}>
                Заменить
              </button>
              <button
                type="button"
                className="import-link import-link-quiet"
                onClick={() => {
                  pick(null);
                  if (inputRef.current) inputRef.current.value = "";
                }}
                disabled={working}
              >
                Убрать
              </button>
            </div>
          </div>
        )}
      </div>

      {fileError && (
        <p className="import-error" role="alert">
          {fileError}
        </p>
      )}
      {notice && (
        <p className="import-notice" role="status">
          {notice}
        </p>
      )}

      {working && (
        <div className="import-progress" role="status">
          <div className="import-progress-bar">
            <span />
          </div>
          <p>{phase === "uploading" ? "Отправляем документ и читаем его…" : statusLabel(current?.status ?? "processing")}</p>
          <button type="button" className="import-link import-link-quiet" onClick={() => void cancelImport()}>
            Отменить импорт
          </button>
        </div>
      )}

      {current && (
        <div className="import-status" aria-live="polite">
          <div className="import-status-head">
            <b>Документ {shortId(current.importId)}</b>
            <span className={`import-badge import-badge-${current.status}`}>{statusLabel(current.status)}</span>
          </div>
          <dl>
            <div>
              <dt>Распознавание</dt>
              <dd>{extractionLabel(current.extractionStatus)}</dd>
            </div>
            <div>
              <dt>Профиль</dt>
              <dd>{readinessLabel(current.profileReadiness)}</dd>
            </div>
          </dl>
          {typeof unreadProfile === "string" && (
            <p className="import-notice">
              Не удалось прочитать один балл — «{unreadProfile}». Остальные результаты сохранены.
              Ответь на шесть уточняющих вопросов. Для рекомендаций нужно проверить балл.
            </p>
          )}
          {current.extractionStatus === "manual_review_required" && (
            <p className="import-notice">Не удалось надёжно сопоставить все баллы со шкалами. Можно загрузить более чёткую копию PDF.</p>
          )}
          {current.profileReadiness !== "ready" && typeof unreadProfile !== "string" && (
            <div className="import-next">
              <b>Что дальше</b>
              <ul>
                {readinessActions(current.profileReadiness).map((action) => (
                  <li key={action}>{action}</li>
                ))}
              </ul>
            </div>
          )}
          {phase === "done" && (
            <div className="import-continue">
              {readyToContinue ? (
                <button type="button" className="pill primary small" onClick={() => {
                  activateBvbSession(sessionId);
                  onContinue(current.importId);
                }}>
                  Продолжить к уточняющим вопросам →
                </button>
              ) : (
                <button type="button" className="pill primary small" onClick={onStartQuestionnaire}>
                  Продолжить с анкетой →
                </button>
              )}
            </div>
          )}
          <div className="import-status-actions">
            {canRetry(current, attempts) && (
              <button type="button" className="import-link" onClick={() => void retryImport()} disabled={working}>
                Повторить обработку ({IMPORT_LIMITS.maxRetries - attempts} из {IMPORT_LIMITS.maxRetries})
              </button>
            )}
            <button type="button" className="import-link" onClick={() => inputRef.current?.click()} disabled={working}>
              Загрузить другой файл
            </button>
            <button type="button" className="import-link import-link-quiet" onClick={() => void cancelImport()} disabled={working}>
              Отменить импорт
            </button>
          </div>
        </div>
      )}

      {message && (
        <div className={`import-message${phase === "unavailable" ? " import-message-info" : ""}`} role={phase === "unavailable" ? "status" : "alert"}>
          <p>{message}</p>
          {phase === "unavailable" && (
            <small>
              Импорт — дополнительный способ входа. Он не заменяет анкету: результаты, полученные здесь, можно пройти и вручную, без
              документа.
            </small>
          )}
        </div>
      )}

      <div className="import-actions">
        <button type="button" className="pill primary" onClick={() => void send()} disabled={working || !file}>
          {phase === "uploading" ? "Загружаем…" : "Прочитать документ →"}
        </button>
        <button type="button" className="pill outline" onClick={onStartQuestionnaire}>
          Пройти анкету вместо импорта
        </button>
        <button type="button" className="import-link import-link-quiet" onClick={onOpenDemo}>
          Или посмотреть демо
        </button>
      </div>

      <p className="import-footnote">
        Документ обрабатывается на сервере «Вектора» и не публикуется. Импорт доступен после входа в аккаунт; заменить или отменить
        загрузку можно в любой момент — пройденные ответы при этом не теряются.
      </p>
    </section>
  );
}
