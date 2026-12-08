"use client";

import { useEffect, useId, useState } from "react";
import Image from "next/image";
import { imageSize } from "@/lib/image-sizes";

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
  onOpenRoute?: () => void;
  savedIds?: readonly string[];
  onToggleSaved?: (id: string) => void;
  onlySaved?: boolean;
};

type State =
  | { kind: "loading" }
  | { kind: "ready"; steps: SelfGuidedStep[] }
  | { kind: "empty" }
  | { kind: "hidden" }
  | { kind: "error"; message: string };

export default function SelfGuidedTrial({ professionId, professionName, grade, onOpenTrial, onOpenRoute, savedIds = [], onToggleSaved, onlySaved = false }: Props) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const supported = selfGuidedSupported(grade) && Boolean(professionId);
  const [revision, setRevision] = useState(0);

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
        setState(steps.length ? { kind: "ready", steps } : { kind: "empty" });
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
  }, [supported, professionId, grade, revision]);

  if (!supported || state.kind === "hidden") return null;

  if (onlySaved && state.kind !== "ready") return null;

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
        {state.kind === "error" && <button type="button" className="pill outline small" onClick={()=>setRevision(value=>value+1)}>Повторить загрузку</button>}
      </section>
    );
  }

  const visibleSteps = state.steps.filter(step => !onlySaved || savedIds.includes(step.stepId));
  if (!visibleSteps.length) return null;
  return <>{visibleSteps.map(step => <SelfGuidedCard key={step.stepId} step={step} saved={savedIds.includes(step.stepId)} onlySaved={onlySaved} onOpenTrial={onOpenTrial} onOpenRoute={onOpenRoute} onToggleSaved={onToggleSaved} />)}</>;
}

function SelfGuidedCard({ step, saved, onlySaved, onOpenTrial, onOpenRoute, onToggleSaved }: Pick<Props, "onlySaved" | "onOpenTrial" | "onOpenRoute" | "onToggleSaved"> & { step: SelfGuidedStep; saved: boolean }) {
  const headingId = useId();
  const taskLines = step.task.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const numberedTask = taskLines.length > 1 && taskLines.every((line, index) => line.startsWith(`${index + 1}. `));
  return (
    <section className={`self-guided-card${onlySaved?" self-guided-saved":""}`} aria-labelledby={headingId}>
      <div className="self-guided-head">
        <span className="self-guided-badge">{onlySaved?"✓ Сохранённое самостоятельное задание":"✦ Самостоятельная проба"}</span>
        <span className="self-guided-note">Без записи и организатора · {step.gradeBand === "9-11" ? "9–11 классы" : "6–8 классы"}</span>
      </div>
      <div className="self-guided-intro"><div><h2 id={headingId}>{step.title}</h2></div><Image src="/assets/vector-stories/self-guided-project.webp" {...imageSize("/assets/vector-stories/self-guided-project.webp")} alt="" sizes="(max-width: 600px) 140px, 220px"/></div>
      {step.safetyRule && <div className="self-guided-safety"><strong>Сначала безопасность</strong><p>{step.safetyRule}</p></div>}
      <h3 className="self-guided-section-title">Что нужно сделать</h3>
      {numberedTask ? <ol className="self-guided-task self-guided-task-list">{taskLines.map((line,index)=><li key={index}>{line.replace(/^\d+\.\s+/, "")}</li>)}</ol> : <p className="self-guided-task">{step.task || "Описание задания уточняется."}</p>}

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
      </dl>

      <div className="self-guided-actions">
        {onToggleSaved && <button type="button" className={`pill ${saved?"outline":"primary"} small`} aria-pressed={saved} onClick={()=>onToggleSaved(step.stepId)}>{saved?"✓ Задание в маршруте · убрать":"＋ Сохранить задание в маршрут"}</button>}
        {onOpenRoute && <button type="button" className="pill outline small" onClick={onOpenRoute}>К моему маршруту →</button>}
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
