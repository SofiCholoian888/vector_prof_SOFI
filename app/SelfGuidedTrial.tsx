"use client";

import { useEffect, useState } from "react";

import { fetchSelfGuidedSteps } from "@/lib/self-guided-steps";
import {
  normalizeSelfGuidedList,
  selfGuidedEmptyReason,
  selfGuidedErrorText,
  selfGuidedSupported,
  type SelfGuidedStep,
} from "@/lib/self-guided-view";
import "./self-guided.css";

type Props = {
  /** Канонический id профессии: prof_XXX. */
  professionId: string | null;
  professionName: string;
  grade: number;
  /** Просьба открыть связанную региональную пробу, если она есть. */
  onOpenTrial?: (trialId: string) => void;
  savedIds?: string[];
  onToggleSave?: (id: string) => void;
};

type State =
  | { kind: "loading" }
  | { kind: "ready"; step: SelfGuidedStep }
  | { kind: "empty" }
  | { kind: "hidden" }
  | { kind: "error"; message: string };

export default function SelfGuidedTrial({ professionId, professionName, grade, onOpenTrial, savedIds = [], onToggleSave }: Props) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const supported = selfGuidedSupported(grade) && Boolean(professionId);

  useEffect(() => {
    if (!supported || !professionId) {
      setState({ kind: "hidden" });
      return;
    }
    const controller = new AbortController();
    let active = true;
    setState({ kind: "loading" });
    void fetchSelfGuidedSteps({ professionId, grade, fetchImpl: (input, init) => fetch(input as RequestInfo, { ...init, signal: controller.signal }) })
      .then((payload) => {
        if (!active) return;
        const steps = normalizeSelfGuidedList(payload);
        setState(steps.length ? { kind: "ready", step: steps[0] } : { kind: "empty" });
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        // lib/self-guided-steps кладёт HTTP-статус в ошибку: 404 скрываем, 5xx показываем мягко.
        const status = error instanceof Error && typeof (error as Error & { status?: number }).status === "number"
          ? (error as Error & { status: number }).status
          : 0;
        const code = error instanceof Error ? error.message : "";
        setState(selfGuidedEmptyReason(status, code) === "hide" ? { kind: "hidden" } : { kind: "error", message: selfGuidedErrorText(status, code) });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [supported, professionId, grade]);

  if (!supported || state.kind === "hidden") return null;

  if (state.kind === "loading") {
    return (
      <section className="self-guided-card self-guided-loading" aria-busy="true" aria-live="polite">
        <span className="self-guided-badge">✦ Можно попробовать самому</span>
        <p>Подбираем самостоятельное задание по профессии…</p>
      </section>
    );
  }

  if (state.kind === "empty" || state.kind === "error") {
    return (
      <section className="self-guided-card self-guided-empty" aria-live="polite">
        <span className="self-guided-badge">✦ Можно попробовать самому</span>
        <p>
          {state.kind === "empty"
            ? `Для профессии «${professionName || "выбранной"}» самостоятельное задание пока не опубликовано. Загляни в профессиональные пробы — там задания с организатором.`
            : state.message}
        </p>
      </section>
    );
  }

  const step = state.step;
  return (
    <section className="self-guided-card" aria-labelledby="self-guided-title">
      <div className="self-guided-head">
        <span className="self-guided-badge">✦ Самостоятельная проба</span>
        <span className="self-guided-note">Без записи и организатора · {step.gradeBand === "9-11" ? "9–11 классы" : "6–8 классы"}</span>
      </div>
      <h2 id="self-guided-title">{step.title}</h2>
      <p className="self-guided-task">{step.task || "Описание задания уточняется."}</p>

      <dl className="self-guided-facts">
        {step.resultArtifact && (
          <div>
            <dt>Что получится</dt>
            <dd>{step.resultArtifact}</dd>
          </div>
        )}
        {step.materials && (
          <div>
            <dt>Что понадобится</dt>
            <dd>{step.materials}</dd>
          </div>
        )}
        {step.safetyRule && (
          <div>
            <dt>Безопасность</dt>
            <dd>{step.safetyRule}</dd>
          </div>
        )}
      </dl>

      <div className="self-guided-actions">
        {onToggleSave && <button type="button" className="pill outline small" aria-pressed={savedIds.includes(step.stepId)} onClick={() => onToggleSave(step.stepId)}>
          {savedIds.includes(step.stepId) ? "✓ Задание в маршруте" : "Добавить задание в маршрут"}
        </button>}
        {step.resourceUrl && (
          <a className="pill outline small" href={step.resourceUrl} target="_blank" rel="noopener noreferrer">
            Проверенный образовательный ресурс ↗
          </a>
        )}
        {step.relatedTrialId && onOpenTrial && (
          <button type="button" className="pill primary small" onClick={() => onOpenTrial(step.relatedTrialId!)}>
            Похожая проба с организатором →
          </button>
        )}
      </div>

      {step.relatedTrialId && step.trialConnection && (
        <p className="self-guided-related">Связано с региональной пробой: {step.trialConnection}</p>
      )}
      <p className="self-guided-origin">
        Задание выполняется самостоятельно и не подтверждается организацией
        {step.contentOrigin ? ` · источник содержания: ${step.contentOrigin}` : ""}.
      </p>
    </section>
  );
}
