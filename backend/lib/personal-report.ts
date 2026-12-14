import type { PdfLine } from "./route-pdf.ts";
import { findSelfGuidedStep } from "./self-guided-steps.ts";
import { unifiedItemIdentity, progressFor, type UnifiedProgress } from "./unified-education-route.ts";
import type { NormalizedCatalog } from "./ai/catalog.ts";
import type { DbQuery } from "./recommendation-view.ts";
import { ROUTE_BOUND_RECOMMENDATION_SQL } from "./recommendation-view.ts";

export type ReportTier = "junior" | "middle" | "senior" | "unknown";

const BVB_MARKERS = ["bilet_v_budushchee", "source_result_url", "ugsn_recommendations", "learning_profiles"] as const;
const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

export type SavedOpportunity = {
  label: string;
  url?: string;
  kind: "program" | "trial" | "step" | "club" | "profession" | "other";
  detail?: string;
  unpublished?: boolean;
  progress?: UnifiedProgress;
};

export type ReportHypothesis = {
  title: string;
  reason: string | null;
  match: string | null;
  skills: string[];
  programs: Array<{ title: string; url?: string }>;
  trials: Array<{ title: string; url?: string; format?: string }>;
  whatToTry: string | null;
};

export type PersonalRecommendation = {
  createdAt: string;
  summary: string | null;
  nextStep: string | null;
  interests: Array<{ tag: string; why: string | null }>;
  hypotheses: ReportHypothesis[];
  actions: string[];
  warnings: string[];
  retrievalOnly: boolean;
  readyLimited: boolean;
  excludedBvb: boolean;
};

export type PersonalReportModel = {
  version: number;
  updatedAt: string;
  schoolGrade: number | null;
  municipality: string | null;
  professionTitle: string | null;
  completed: number[];
  saved: SavedOpportunity[];
  diagnostic: { submittedAt: string; answerCount: number } | null;
  recommendation: PersonalRecommendation | null;
  routeSkills: string[];
  catalogVersion: string | null;
  catalogBuiltAt: string | null;
};

export function reportTier(grade: number | null): ReportTier {
  if (grade == null || !Number.isInteger(grade)) return "unknown";
  if (grade >= 1 && grade <= 5) return "junior";
  if (grade >= 6 && grade <= 8) return "middle";
  if (grade >= 9 && grade <= 11) return "senior";
  return "unknown";
}

export function containsUnapprovedBvb(value: unknown): boolean {
  try {
    const text = JSON.stringify(value);
    return text != null && BVB_MARKERS.some((marker) => text.includes(marker));
  } catch {
    return false;
  }
}

export function publicLine(value: unknown, max = 700): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    .replace(EMAIL_PATTERN, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  if (BVB_MARKERS.some((marker) => cleaned.includes(marker))) return null;
  if (/riasec|риасек/i.test(cleaned)) return null;
  return cleaned.slice(0, max);
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function jsonRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      return record(JSON.parse(value)) ?? {};
    } catch {
      return {};
    }
  }
  return record(value) ?? {};
}

function jsonArray(value: unknown): unknown[] {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return Array.isArray(value) ? value : [];
}

function httpUrl(value: unknown): string | undefined {
  const text = publicLine(value, 400);
  return text && /^https?:\/\//i.test(text) ? text : undefined;
}

function matchLabel(value: unknown): string | null {
  if (value === "strong" || value === "high") return "сильное совпадение";
  if (value === "moderate" || value === "medium") return "среднее совпадение";
  if (value === "weak" || value === "low") return "слабое совпадение";
  return null;
}

function skillNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const item of value) {
    const name = typeof item === "string" ? publicLine(item, 120) : publicLine(record(item)?.name, 120);
    if (name && !names.includes(name)) names.push(name);
    if (names.length === 5) break;
  }
  return names;
}

function readPrograms(value: unknown): Array<{ title: string; url?: string }> {
  if (!Array.isArray(value)) return [];
  const programs: Array<{ title: string; url?: string }> = [];
  for (const item of value) {
    const row = record(item);
    if (!row) continue;
    const title = publicLine(row.title ?? row.name, 200);
    if (!title) continue;
    const organization = record(row.organization);
    programs.push({ title, url: httpUrl(row.website ?? row.url ?? organization?.website) });
  }
  return programs.slice(0, 8);
}

function readTrials(value: unknown): Array<{ title: string; url?: string; format?: string }> {
  if (!Array.isArray(value)) return [];
  const trials: Array<{ title: string; url?: string; format?: string }> = [];
  for (const item of value) {
    const row = record(item);
    if (!row) continue;
    const title = publicLine(row.title ?? row.name, 200);
    if (!title) continue;
    const format = publicLine(row.format, 80) ?? undefined;
    trials.push({ title, url: httpUrl(row.source_url ?? row.url), format });
  }
  return trials.slice(0, 8);
}

function readInterests(payload: Record<string, unknown>): Array<{ tag: string; why: string | null }> {
  const source = Array.isArray(payload.interestTags) ? payload.interestTags : payload.interest_tags;
  if (!Array.isArray(source)) return [];
  const interests: Array<{ tag: string; why: string | null }> = [];
  for (const item of source) {
    const row = record(item);
    if (!row) continue;
    const tag = publicLine(row.tag ?? row.label ?? row.name, 120);
    if (!tag) continue;
    interests.push({ tag, why: publicLine(row.why, 400) });
  }
  return interests.slice(0, 8);
}

function readActions(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const actions: string[] = [];
  for (const item of value) {
    const row = record(item);
    if (!row) continue;
    const title = publicLine(row.title ?? row.name, 200);
    if (!title) continue;
    const note = publicLine(row.note, 300);
    const unavailable = row.available === false ? " Слот недоступен." : "";
    actions.push(note ? `${title}.${unavailable} ${note}` : `${title}.${unavailable}`.trim());
  }
  return actions.slice(0, 8);
}

function readWarnings(payload: Record<string, unknown>): { warnings: string[]; readyLimited: boolean } {
  const source = Array.isArray(payload.warnings) ? payload.warnings : [];
  const warnings: string[] = [];
  let readyLimited = payload.status === "ready_limited";
  for (const item of source) {
    if (item === "ready_limited") {
      readyLimited = true;
      continue;
    }
    const row = record(item);
    const code = row?.code ?? row?.status;
    if (code === "ready_limited") readyLimited = true;
    const text = publicLine(typeof item === "string" ? item : row?.message ?? row?.text, 300);
    if (text && text !== "ready_limited") warnings.push(text);
  }
  return { warnings: warnings.slice(0, 5), readyLimited };
}

export function assembleRecommendation(
  row: Record<string, unknown> | null,
  professionName: (id: string) => string | null,
): PersonalRecommendation | null {
  if (!row) return null;
  const payload = jsonRecord(row.ai_payload);
  const { warnings, readyLimited } = readWarnings(payload);
  const hypotheses: ReportHypothesis[] = [];
  for (const item of jsonArray(row.hypotheses)) {
    const hypothesis = record(item);
    if (!hypothesis) continue;
    const professionId = hypothesis.professionId ?? hypothesis.profession_id ?? hypothesis.catalogProfessionId;
    const title = publicLine(hypothesis.title, 200) ?? (typeof professionId === "string" ? publicLine(professionName(professionId), 200) : null);
    if (!title) continue;
    hypotheses.push({
      title,
      reason: publicLine(hypothesis.reason ?? hypothesis.why, 700),
      match: matchLabel(hypothesis.matchStrength ?? hypothesis.match_strength),
      skills: skillNames(hypothesis.skills),
      programs: readPrograms(hypothesis.programs),
      trials: readTrials(hypothesis.trials),
      whatToTry: publicLine(hypothesis.whatToTry ?? hypothesis.what_to_try, 400),
    });
    if (hypotheses.length === 5) break;
  }
  return {
    createdAt: iso(row.created_at),
    summary: publicLine(row.summary, 700),
    nextStep: publicLine(row.next_step, 700),
    interests: readInterests(payload),
    hypotheses,
    actions: readActions(row.pathways),
    warnings,
    retrievalOnly: row.generation_mode === "retrieval_only" || payload.generation === "retrieval_only",
    readyLimited,
    excludedBvb: containsUnapprovedBvb(row),
  };
}

function iso(value: unknown): string {
  const date = new Date(value instanceof Date ? value : String(value ?? ""));
  return Number.isNaN(date.getTime()) ? "дата не сохранена" : date.toISOString();
}

function allows(tier: ReportTier, kind: SavedOpportunity["kind"]): boolean {
  if(tier==="unknown")return false;
  if(tier==="junior")return kind==="club";
  if(kind==="program")return tier==="senior";
  return true;
}

function push(lines: PdfLine[], text: string, url?: string) {
  lines.push(url ? { text, url } : { text });
}

export function buildPersonalReportLines(model: PersonalReportModel): PdfLine[] {
  const tier = reportTier(model.schoolGrade);
  const lines: PdfLine[] = [];
  push(lines, "Вектор — индивидуальный маршрут");
  push(lines, `Версия маршрута: ${model.version}. Сохранён: ${model.updatedAt}`);
  push(lines, `Класс: ${model.schoolGrade ?? "не указан"}. Муниципалитет: ${model.municipality ?? "не указан"}`);
  if (tier === "junior") {
    push(lines, "Профессия: в отчёте для 1–5 класса не показывается.");
  } else {
    push(lines, `Профессия: ${model.professionTitle ?? "не указана"}`);
  }
  push(lines, `Завершённые шаги: ${model.completed.map((step) => step + 1).join(", ") || "нет"}`);

  push(lines, "Диагностика");
  if (!model.diagnostic && !model.recommendation?.summary && !model.recommendation?.interests.length) {
    push(lines, "Сохранённой диагностики для этой сессии нет.");
  } else {
    if (model.diagnostic) {
      push(lines, `Диагностика сохранена: ${model.diagnostic.submittedAt}. Ответов в анкете: ${model.diagnostic.answerCount}. Текст ответов в отчёт не входит.`);
    }
    if (model.recommendation?.summary) push(lines, model.recommendation.summary);
    for (const interest of model.recommendation?.interests ?? []) {
      push(lines, interest.why ? `${interest.tag}. ${interest.why}` : interest.tag);
    }
  }

  push(lines, "Рекомендации");
  const recommendation = model.recommendation;
  if (!recommendation) {
    push(lines, "Сохранённой рекомендации для этой сессии нет.");
  } else {
    push(lines, `Сохранена: ${recommendation.createdAt}. Это рекомендация до следующей диагностики после создания маршрута, не новый расчёт.`);
    if (tier === "junior") {
      push(lines, "Карточки профессий для 1–5 класса в отчёт не входят.");
    } else if (!recommendation.hypotheses.length) {
      push(lines, "Сохранённых гипотез нет.");
    } else {
      recommendation.hypotheses.forEach((hypothesis, index) => {
        const match = hypothesis.match ? ` ${hypothesis.match}.` : "";
        push(lines, `${index + 1}. ${hypothesis.title}.${match}`);
        if (hypothesis.reason) push(lines, hypothesis.reason);
        if (hypothesis.whatToTry) push(lines, `Что попробовать: ${hypothesis.whatToTry}`);
        if (hypothesis.skills.length) push(lines, `Навыки: ${hypothesis.skills.join("; ")}.`);
        if (tier === "senior") {
          for (const program of hypothesis.programs) push(lines, program.url ? program.title : program.title, program.url);
        }
      });
    }
    for (const warning of recommendation.warnings) push(lines, warning);
  }

  if (tier === "middle" || tier === "senior") {
    if (model.routeSkills.length) push(lines, `Навыки выбранной профессии: ${model.routeSkills.join("; ")}.`);
  }

  push(lines, "Образовательный маршрут");
  push(lines, "Выбранные возможности");
  const visible = model.saved.filter((item) => allows(tier, item.kind));
  const hiddenPrograms = tier !== "senior" && tier !== "unknown" && model.saved.some((item) => item.kind === "program");
  const hiddenTrials = tier === "junior" && model.saved.some((item) => item.kind === "trial");
  if (!visible.length) push(lines, "Возможности ещё не выбраны.");
  for (const item of visible) {
    push(lines, item.label, item.url);
    if(item.progress){
      const status={planned:"Запланировано",in_progress:"В процессе",done:"Выполнено",skipped:"Пропущено"}[item.progress.status];
      const reflection=item.progress.reflection?{useful:"Полезно",unsure:"Пока не уверен",not_useful:"Не пригодилось"}[item.progress.reflection]:null;
      push(lines,`Статус: ${status}${item.progress.completedAt?`. Дата: ${item.progress.completedAt.slice(0,10)}`:""}${reflection?`. Рефлексия: ${reflection}`:""}.`);
    }
    if (item.detail) push(lines, item.detail);
  }
  if (hiddenPrograms) push(lines, "Образовательные программы колледжей и вузов для этого класса в отчёт не входят.");
  if (hiddenTrials) push(lines, "Профпробы для 1–5 класса в отчёт не входят.");

  push(lines, "Профпробы");
  const trials = [
    ...visible.filter((item) => item.kind === "trial").map((item) => ({ title: item.label, url: item.url, format: undefined as string | undefined })),
    ...(tier === "junior" ? [] : recommendation?.hypotheses.flatMap((hypothesis) => hypothesis.trials) ?? []),
  ];
  const seenTrials = new Set<string>();
  const uniqueTrials = trials.filter((trial) => {
    const key = trial.title.toLowerCase();
    if (seenTrials.has(key)) return false;
    seenTrials.add(key);
    return true;
  });
  if (!uniqueTrials.length) push(lines, "Сохранённых профпроб нет.");
  for (const trial of uniqueTrials) {
    push(lines, trial.format ? `${trial.title}. Формат: ${trial.format}.` : trial.title, trial.url);
  }
  push(lines, "Карточка пробы не означает запись. Дата и место в отчёте не подтверждаются.");

  push(lines, "Самостоятельные шаги");
  const steps = visible.filter((item) => item.kind === "step");
  if (!steps.length) push(lines, "Сохранённых самостоятельных шагов нет.");
  for (const step of steps) {
    push(lines, step.label, step.url);
    if (step.detail) push(lines, step.detail);
    if (step.unpublished) push(lines, "Задание сохранено, но в школьный каталог не опубликовано.");
  }

  push(lines, "Следующие действия");
  if (recommendation?.nextStep) push(lines, recommendation.nextStep);
  for (const action of recommendation?.actions ?? []) push(lines, action);
  push(lines, "Проверь условия участия на сайте организации и обсуди выбор со взрослым. Маршрут можно изменить.");

  push(lines, "Пояснения");
  push(lines, "Гипотезы — не вердикт.");
  if (recommendation?.retrievalOnly) push(lines, "Предварительный результат: показаны сохранённые данные без новой генерации.");
  if (recommendation?.readyLimited) push(lines, "Для этого результата сохранены неполные данные.");
  if (recommendation?.excludedBvb) push(lines, "Неутверждённые результаты «Билета в будущее» в отчёт не включены.");
  if (model.catalogVersion) {
    const built = model.catalogBuiltAt ? `, дата каталога ${model.catalogBuiltAt}` : "";
    push(lines, `Каталог: ${model.catalogVersion}${built}.`);
  }
  return lines;
}

type RouteRow = Record<string, unknown>;

function gradeOf(value: unknown): number | null {
  if (value == null || value === "") return null;
  const grade = Number(value);
  return Number.isInteger(grade) ? grade : null;
}

async function legacySaved(query: DbQuery, saved: string): Promise<{ title?: string; url?: string }> {
  const key = saved.replace(/^program:/, "");
  if (!/^[0-9a-f-]{36}$/i.test(key)) return {};
  const table = saved.startsWith("program:") ? "education_programs" : "professional_trials";
  const columns = table === "education_programs" ? "title, url" : "title";
  const found = await query(`SELECT ${columns} FROM ${table} WHERE id = $1`, [key]);
  const row = found.rows[0] ?? {};
  return {
    title: typeof row.title === "string" ? row.title : undefined,
    url: typeof row.url === "string" ? row.url : undefined,
  };
}

export async function resolveSavedRouteItems(query: DbQuery, savedIds: string[], catalog: NormalizedCatalog, tier: ReportTier = "unknown") {
  const saved: (SavedOpportunity & { id: string })[] = [];
  for (const id of savedIds) {
    if (id.startsWith("profession:")) {
      const profession = catalog.professions.find((item) => item.profession_id === id.slice(11));
      saved.push({ id, kind: "profession", label: profession?.name ?? "Сохранённая гипотеза пока недоступна" });
      continue;
    }
    const key = unifiedItemIdentity(id).id;
    const program = catalog.education_programs.find((item) => item.program_id === key);
    const trial = catalog.trials.find((item) => item.trial_id === key);
    const step = findSelfGuidedStep(id);
    if (!step && /^step_(?:\d{3}|demo_prof_\d{3,4})$/i.test(id)) {
      saved.push({ id, kind: "step", label: "Самостоятельное задание пока недоступно", unpublished: true });
      continue;
    }
    const legacy = program || trial || step ? {} : await legacySaved(query, id);
    if (program || id.startsWith("program:")) {
      const url = httpUrl(program?.organization?.website ?? legacy.url);
      saved.push({ id, kind: "program", label: program?.name ?? legacy.title ?? "Сохранённая программа пока недоступна", url });
      continue;
    }
    if (trial) {
      saved.push({ id, kind: "trial", label: trial.title, url: httpUrl(trial.source_url), detail: publicLine(trial.format, 80) ?? undefined });
      continue;
    }
    if (step) {
      const detail = tier === "middle" ? step.grade_5_8_task : tier === "senior" ? step.grade_9_11_task : undefined;
      saved.push({ id,
        kind: "step",
        label: step.title,
        url: httpUrl(step.verified_educational_resource_url),
        detail: publicLine(detail, 700) ?? undefined,
      });
      continue;
    }
    if (/^trial_\d{3,4}$/i.test(key)) {
      saved.push({ id, kind: "trial", label: legacy.title ?? "Сохранённая проба пока недоступна", url: httpUrl(legacy.url) });
      continue;
    }
    saved.push({ id, kind: "other", label: legacy.title ?? "Сохранённая возможность пока недоступна", url: httpUrl(legacy.url) });
  }
  return saved;
}

export async function loadPersonalReportModel(
  query: DbQuery,
  route: RouteRow,
  catalog: NormalizedCatalog,
): Promise<PersonalReportModel> {
  const sessionId = String(route.session_id);
  const routeCreatedAt = typeof route.created_at === "string" && route.created_at.trim()
    ? route.created_at
    : route.created_at instanceof Date
      ? route.created_at.toISOString()
      : null;
  const empty = { rowCount: 0, rows: [] as Array<Record<string, unknown>> };
  const diagnosticResult = routeCreatedAt
    ? await query(
        `SELECT d.submitted_at, COUNT(a.id)::int AS answer_count
     FROM diagnostics d
     LEFT JOIN diagnostic_answers a ON a.diagnostic_id = d.id
     WHERE d.session_id = $1
       AND $2::timestamptz IS NOT NULL
       AND d.submitted_at < COALESCE(
         (SELECT MIN(later.submitted_at) FROM diagnostics later
          WHERE later.session_id = $1 AND later.submitted_at > $2),
         'infinity'::timestamptz
       )
     GROUP BY d.id, d.submitted_at
     ORDER BY d.submitted_at DESC
     LIMIT 1`,
        [sessionId, routeCreatedAt],
      )
    : empty;
  const diagnosticRow = diagnosticResult.rows[0];
  const recommendationResult = routeCreatedAt
    ? await query(ROUTE_BOUND_RECOMMENDATION_SQL, [sessionId, routeCreatedAt])
    : empty;
  const names = new Map(catalog.professions.map((profession) => [profession.profession_id, profession.name]));
  const recommendation = assembleRecommendation(recommendationResult.rows[0] ?? null, (id) => names.get(id) ?? null);
  const grade = gradeOf(route.school_grade);
  const tier = reportTier(grade);
  const profession = catalog.professions.find((item) => item.profession_id === route.profession_key);
  const rawIds=Array.isArray(route.unified_saved_ids)?route.unified_saved_ids:Array.isArray(route.saved_ids)?route.saved_ids:[];
  const savedIds=[...new Map(rawIds.map(String).map(id=>[unifiedItemIdentity(id).key,id])).values()];
  const saved = (await resolveSavedRouteItems(query, savedIds, catalog, tier)).map(({ id, ...item }) => ({
    ...item,
    ...(route.education_route_progress != null
      ? { progress: progressFor(unifiedItemIdentity(id).key, route.education_route_progress) } : {}),
  }));
  const routeSkills = tier === "middle" || tier === "senior"
    ? (profession?.skills ?? []).map((skill) => skill.name).filter((name) => name.trim()).slice(0, 3)
    : [];
  return {
    version: Number(route.snapshot_version??route.version),
    updatedAt: iso(route.snapshot_updated_at??route.updated_at),
    schoolGrade: grade,
    municipality: typeof route.municipality === "string" && route.municipality.trim() ? route.municipality : null,
    professionTitle: typeof route.profession_title === "string" && route.profession_title
      ? route.profession_title
      : profession?.name ?? null,
    completed: Array.isArray(route.completed) ? route.completed.map(Number).filter((step) => Number.isInteger(step)) : [],
    saved,
    diagnostic: diagnosticRow
      ? { submittedAt: iso(diagnosticRow.submitted_at), answerCount: Number(diagnosticRow.answer_count) || 0 }
      : null,
    recommendation,
    routeSkills,
    catalogVersion: catalog.version || null,
    catalogBuiltAt: catalog.built_at || null,
  };
}
