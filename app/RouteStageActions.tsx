"use client";

import { programCategory, programKey, programWebsite, type OpportunityCategory, type OpportunityProgram } from "@/lib/opportunity-catalog";

import { routeItemAnchor, statusLabels, titleFor, type useUnifiedRoute } from "./UnifiedRouteOverview";

export const routeStageTitles = [
  "Узнай о профессиях",
  "Попробуй на практике",
  "Развивай навыки",
  "Получи опыт",
  "Сделай выбор",
];

type Trial = { id: string; title: string };
type Hypothesis = {
  professionId?: string;
  catalogProfessionId?: string;
  title?: string;
  trials?: Trial[];
  programs?: OpportunityProgram[];
};

type Props = {
  stage: number;
  grade: number;
  active?: Hypothesis;
  hypotheses: Hypothesis[];
  saved: string[];
  plan: ReturnType<typeof useUnifiedRoute>;
  onOpenProfession: (id: string) => void;
  onOpenTrial: (id: string) => void;
  onOpenCategory: (category: OpportunityCategory) => void;
};

export default function RouteStageActions({
  stage, grade, active, hypotheses, saved, plan, onOpenProfession, onOpenTrial, onOpenCategory,
}: Props) {
  const directions = hypotheses.filter(item => item.professionId && item.title);
  // Saved actions are read from the canonical plan, across all directions.
  // Recommendations below remain suggestions, not completed or saved actions.
  const items = plan.current?.kind === "ready" ? plan.current.items : [];
  const practice = items.filter(item => item.title !== null && (item.kind === "trial" || item.kind === "step"));
  const education = items.filter(item => item.title !== null && item.kind === "program");
  // An experience is a completed action, not a second copy of a planned trial.
  // Keep the same canonical item for its reflection and status.
  const experience = items.filter(item => item.title !== null && item.progress?.status === "done");
  const savedActions = stage === 2 ? education : stage === 3 ? experience : practice;
  const itemLink = (item: (typeof items)[number]) =>
    <a href={"#" + encodeURIComponent(routeItemAnchor(item.key))}>{titleFor(item, hypotheses, grade)}</a>;
  const reflectionLabels = { useful: "Полезно", unsure: "Пока не уверен", not_useful: "Не пригодилось" } as const;
  const planNotice = !plan.current
    ? <p role="status">Загружаем сохранённые действия…</p>
    : plan.current.kind === "error"
      ? <div><p role="status">Не удалось загрузить сохранённые действия.</p><button type="button" className="pill outline small" onClick={plan.refresh}>Обновить действия</button></div>
      : null;
  const savedList = savedActions.length > 0 ? <>
    <p>Выполнено: {savedActions.filter(item => item.progress?.status === "done").length} из {savedActions.length} сохранённых действий</p>
    <ul className="vector-route-stage-actions">
      {savedActions.map(item => <li key={item.key}>
        {itemLink(item)}
        {" — "}{statusLabels[item.progress?.status ?? "planned"]}
      </li>)}
    </ul>
  </> : null;

  if (stage === 0) {
    return <>
      <p>Открой интересную профессию и посмотри, чем занимается специалист.</p>
      <ul className="vector-route-stage-actions">
        {directions.map(item => <li key={item.professionId}>
          <button type="button" className="pill outline small" onClick={() => onOpenProfession(item.professionId!)}>
            {item.title}
          </button>
        </li>)}
      </ul>
    </>;
  }

  if (planNotice) return planNotice;

  if (stage === 1) {
    const trials = active?.trials?.filter(item => item.id && item.title) ?? [];
    const selected = trials.filter(item => saved.includes(String(item.id)));
    if (savedList) return <>{savedList}<button type="button" className="pill outline small" onClick={() => onOpenCategory("trials")}>Найти другие пробы</button></>;
    return <>
      <p>{trials.length ? "Выбери пробу и проверь условия участия." : "Посмотри, есть ли задания по выбранной профессии."}</p>
      <ul className="vector-route-stage-actions">
        {(selected.length ? selected : trials).slice(0, 3).map(item => <li key={item.id}>
          <button type="button" className="pill outline small" onClick={() => onOpenTrial(String(item.id))}>{item.title}</button>
        </li>)}
        <li><a href="#route-self-guided">Сохранённые самостоятельные задания</a></li>
      </ul>
    </>;
  }

  if (stage === 2) {
    const programs = (active?.programs ?? []).filter(program =>
      (program.title || program.name) && (grade >= 9 || programCategory(program) === "clubs"));
    const selected = programs.filter(program => saved.includes(programKey(program, active?.professionId)));
    const alternatives = programs.filter(program => !education.some(item => item.key === programKey(program, active?.professionId).toLowerCase()));
    return <>
      {savedList}
      {savedList && alternatives.length > 0 && <p><strong>Ещё можно попробовать</strong></p>}
      <p>{programs.length ? "Выбери занятие и проверь программу, возраст и расписание у организатора." : "По этому направлению пока нет подходящих занятий из каталога."}</p>
      <ul className="vector-route-stage-actions">
        {(savedList ? alternatives : (selected.length ? selected : programs)).slice(0, 3).map(program => {
          const website = programWebsite(program);
          const title = program.title || program.name;
          return <li key={programKey(program, active?.professionId)}>
            {website
              ? <a href={website} target="_blank" rel="noopener noreferrer">{title}</a>
              : <button type="button" className="pill outline small" onClick={() => onOpenCategory(programCategory(program))}>{title}</button>}
          </li>;
        })}
      </ul>
      {(!programs.length || savedList) && <button type="button" className="pill outline small" onClick={() => onOpenCategory("clubs")}>Посмотреть занятия</button>}
    </>;
  }

  if (stage === 3) return <>
    <p>Вспомни, что получилось и что тебе понравилось. Отметь впечатления о выполненных действиях.</p>
    {experience.length ? <ul className="vector-route-stage-actions">
      {experience.map(item => <li key={item.key}>{itemLink(item)}{" — "}
        {item.progress?.reflection ? reflectionLabels[item.progress.reflection] : "Оставить впечатление"}
      </li>)}
    </ul> : <>
      <p>Пока нет выполненных действий. Начни с сохранённой пробы или занятия.</p>
      {practice.length || education.length ? <a href="#saved-route-opportunities">Открыть свой план</a> :
        <button type="button" className="pill outline small" onClick={() => onOpenCategory("trials")}>Выбрать пробу для первого опыта</button>}
    </>}
  </>;

  return <>
    <p>Сравни направления с учётом выполненных действий и своих впечатлений. Это не окончательный выбор.</p>
    <ul className="vector-route-stage-actions">
      {directions.map(direction => {
        const keys = new Set([direction.professionId, direction.catalogProfessionId].filter(Boolean));
        const related = experience.filter(item => item.sources.some(source => keys.has(source.professionKey)));
        return <li key={direction.professionId}>
          <button type="button" className="pill outline small" onClick={() => onOpenProfession(direction.professionId!)}>{direction.title}</button>
          <p>Выполнено действий: {related.length}. Полезных по твоей оценке: {related.filter(item => item.progress?.reflection === "useful").length}.</p>
          {related.length > 0 && <ul>{related.map(item => <li key={item.key}>{itemLink(item)}</li>)}</ul>}
        </li>;
      })}
    </ul>
    {!directions.length && <p>Сначала исследуй рекомендованные направления.</p>}
    {grade >= 9 && <button type="button" className="pill outline small" onClick={() => onOpenCategory("universities")}>Посмотреть колледжи и вузы</button>}
  </>;
}
