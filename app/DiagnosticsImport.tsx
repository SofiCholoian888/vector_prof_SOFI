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
  onRetryAnalysis: (importId: string) => void;
  /** Демо-режим: тоже обычный путь, но без анкеты. */
  onOpenDemo: () => void;
};

type Phase = "idle" | "uploading" | "tracking" | "done" | "failed" | "unavailable";

const POLL_DELAY = 2500;
const POLL_LIMIT = 90;
const UPLOAD_RECOVERY_KEY = "vector-bvb-upload";

function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

export default function DiagnosticsImport({ grade, onGradeChange, onStartQuestionnaire, onOpenDemo, onContinue, onRetryAnalysis }: Props) {
  const [sessionId, setSessionId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [fileError, setFileError] = useState("");
  const [message, setMessage] = useState("");
  const [clock, setClock] = useState(0);
  const [current, setCurrent] = useState<DiagnosticsImport | null>(null);
  const [notice, setNotice] = useState("");
  const [dragging, setDragging] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pollsRef = useRef(0);
  const targetRef = useRef<{ importId: string; sessionId: string } | null>(null);
  const retryKey = useRef<string | null>(null);
  const replacementRef = useRef(false);

  function showImport(next: DiagnosticsImport) {
    setCurrent(next);
    setPhase(next.status === "completed" ? "done" : next.status === "failed" ? "failed" : "tracking");
    if (next.status === "failed") setMessage(importErrorText(422, next.extractionError));
  }

  useEffect(() => {
    const stored = sessionStorage.getItem(UPLOAD_RECOVERY_KEY);
    if (!stored) return;
    const [session, id] = stored.split(":");
    if (!session || !id) return;
    const controller = new AbortController();
    setSessionId(session);
    targetRef.current = { importId: id, sessionId: session };
    setPhase("tracking");
    void fetch(importPath(id), { cache: "no-store", headers: { "X-Session-ID": session }, signal: controller.signal })
      .then(async (response) => {
        const parsed = response.ok && parseImportBody(await response.json().catch(() => null));
        if (controller.signal.aborted) return;
        if (parsed) {
          if (parsed.confirmedGrade) onGradeChange(parsed.confirmedGrade);
          showImport(parsed);
        } else {
          if (response.status === 404 || response.status === 410) sessionStorage.removeItem(UPLOAD_RECOVERY_KEY);
          setPhase("idle");
        }
      }).catch(() => { if (!controller.signal.aborted) setPhase("idle"); });
    return () => controller.abort();
  }, [onGradeChange]);

  useEffect(() => {
    if (!current?.sourceExpiresAt) return;
    const until = Date.parse(current.sourceExpiresAt) - Date.now();
    if (until <= 0) return;
    const timer = window.setTimeout(() => setClock(Date.now()), until + 50);
    return () => window.clearTimeout(timer);
  }, [current?.sourceExpiresAt, clock]);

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
        showImport(parsed);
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
    if (!replacementRef.current) setCurrent(null);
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
    if (replacementRef.current && current) {
      await retryImport(file);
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
      if (controller.signal.aborted) return;
      const importId = crypto.randomUUID();
      targetRef.current = { importId, sessionId: uploadSession };
      sessionStorage.setItem(UPLOAD_RECOVERY_KEY, `${uploadSession}:${importId}`);
      setSessionId(uploadSession);
      const response = await fetch(importPath(), {
        method: "POST",
        body: form,
        credentials: "same-origin",
        cache: "no-store",
        headers: { "X-Session-ID": uploadSession, "Idempotency-Key": importId },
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
        setMessage(outcome.message);
        return;
      }
      showImport(outcome.import);
    } catch (error) {
      if ((error as { name?: string })?.name === "AbortError") {
        setPhase("idle");
        setNotice("Загрузка отменена. Файл можно выбрать заново.");
        return;
      }
      setPhase("failed");
      const target = targetRef.current;
      const recovered = target && await fetch(importPath(target.importId), {
        cache: "no-store", headers: { "X-Session-ID": target.sessionId },
      }).then(async (response) => response.ok && parseImportBody(await response.json())).catch(() => null);
      if (recovered && !controller.signal.aborted) showImport(recovered);
      else setMessage("Связь прервалась. Обнови страницу, чтобы проверить загрузку.");
    }
  }

  async function retryImport(replacement?: File) {
    if (!current) return;
    setMessage("");
    setPhase("uploading");
    pollsRef.current = 0;
    const controller = new AbortController();
    abortRef.current = controller;
    const form = replacement ? new FormData() : undefined;
    if (replacement) form?.append("file", replacement);
    retryKey.current ??= crypto.randomUUID();
    try {
      const response = await fetch(importPath(current.importId, "retry-extraction"), {
        method: "POST", body: form, credentials: "same-origin", cache: "no-store", signal: controller.signal,
        headers: { "X-Session-ID": sessionId, "Idempotency-Key": retryKey.current },
      });
      const body = await response.json().catch(() => null);
      retryKey.current = null;
      if (controller.signal.aborted) return;
      const outcome = readImportResponse(response.status, body);
      if (outcome.kind === "imported") {
        replacementRef.current = false;
        const next = outcome.import.status === "queued" ? { ...current, status: "queued" as const } : outcome.import;
        showImport(next);
        return;
      }
      if (outcome.kind === "rejected") {
        if (outcome.code === "source_file_expired") setCurrent({ ...current, sourceExpiresAt: null });
        if (outcome.code === "retry_limit_exceeded") setCurrent({ ...current, extractionRetriesRemaining: 0 });
      }
      setPhase(outcome.kind === "unavailable" ? "unavailable" : "failed");
      setMessage(outcome.message);
    } catch {
      if (controller.signal.aborted) return;
      setPhase("failed");
      setMessage("Нет связи с сервером. Повтори попытку.");
    }
  }

  async function cancelImport() {
    abortRef.current?.abort();
    const target = targetRef.current;
    targetRef.current = null;
    sessionStorage.removeItem(UPLOAD_RECOVERY_KEY);
    replacementRef.current = false;
    retryKey.current = null;
    setCurrent(null);
    setPhase("idle");
    setMessage("");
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
          headers: { "X-Session-ID": target.sessionId },
        });
      } catch {
        // Отмена импорта не должна ломать сценарий: сессия остаётся рабочей.
      }
    }
  }

  const working = phase === "uploading" || phase === "tracking";
  const retryAvailable = canRetry(current, 0);
  const canReplace = current && ["failed", "manual_review_required"].includes(current.extractionStatus);
  const unreadProfile = current?.details?.unreadLearningProfile;
  const readyToContinue = current?.profileReadiness === "needs_clarification" &&
    (current.extractionStatus === "parsed" || current.extractionStatus === "partial");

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
              Ответь на шесть уточняющих вопросов, чтобы получить результат по доступным данным.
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
              ) : current.clarificationStatus === "completed" && ["ready", "ready_limited"].includes(current.profileReadiness) ? (
                <button type="button" className="pill primary small" onClick={() => {
                  activateBvbSession(sessionId);
                  onRetryAnalysis(current.importId);
                }}>Открыть рекомендации →</button>
              ) : (
                <button type="button" className="pill primary small" onClick={onStartQuestionnaire}>
                  Продолжить с анкетой →
                </button>
              )}
            </div>
          )}
          <div className="import-status-actions">
            {retryAvailable && (
              <button type="button" className="import-link" onClick={() => void retryImport()} disabled={working}>
                Повторить чтение файла
              </button>
            )}
            <button type="button" className="import-link" onClick={() => {
              replacementRef.current = Boolean(canReplace);
              if (inputRef.current) inputRef.current.value = "";
              inputRef.current?.click();
            }} disabled={working}>
              {canReplace && !retryAvailable ? "Загрузить файл снова" : "Загрузить другой файл"}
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
