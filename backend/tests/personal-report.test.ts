import assert from "node:assert/strict";
import test from "node:test";

import { PDFDocument } from "pdf-lib";

import type { NormalizedCatalog } from "../lib/ai/catalog.ts";
import {
  assembleRecommendation,
  buildPersonalReportLines,
  loadPersonalReportModel,
  publicLine,
  type PersonalReportModel,
} from "../lib/personal-report.ts";
import { renderRoutePdf } from "../lib/route-pdf.ts";
import { an05SelfGuidedCatalog, findAn05SelfGuidedStep } from "../lib/an05-self-guided.ts";
import { selfGuidedCatalog } from "../lib/self-guided-steps.ts";

const email = "pupil@example.test";

function recommendationRow() {
  return {
    created_at: "2026-11-30T09:00:00.000Z",
    summary: `Тебе интересно собирать механизмы. Не пиши на ${email}.`,
    next_step: "Собери простую модель.",
    pathways: [{ title: "Кружок моделирования", available: true, note: "Расписание смотри на сайте организации." }],
    generation_mode: "retrieval_only",
    hypotheses: [{
      professionId: "prof_001",
      title: "Инженер-механик",
      why: "Нравится разбирать устройства.",
      matchStrength: "moderate",
      fitScore: 87,
      salary_median_rub: 90000,
      explainability: { riasec_types: ["Realistic"] },
      skills: ["Чтение схем"],
      whatToTry: "Сравни две схемы.",
      programs: [{ title: "Колледж машиностроения", website: "https://example.edu/college" }],
      trials: [{ title: "Проба у станка", source_url: "https://example.edu/trial", format: "очно" }],
    }],
    ai_payload: {
      interestTags: [{ tag: "техника", why: "нравится разбирать", score: 4.2 }],
      source_result_url: "https://bvb.example/secret",
      learning_profiles: { technical: 9.1 },
      warnings: ["ready_limited"],
    },
  };
}

function baseModel(overrides: Partial<PersonalReportModel> = {}): PersonalReportModel {
  return {
    version: 2,
    updatedAt: "2026-11-30T10:00:00.000Z",
    schoolGrade: 10,
    municipality: "Екатеринбург",
    professionTitle: "Инженер-механик",
    completed: [0, 2],
    saved: [
      { kind: "program", label: "Колледж машиностроения", url: "https://example.edu/college" },
      { kind: "trial", label: "Проба у станка", url: "https://example.edu/trial" },
      { kind: "step", label: "Собери схему", url: "https://example.edu/step", detail: "Объясни отличие схем." },
    ],
    diagnostic: { submittedAt: "2026-11-30T08:00:00.000Z", answerCount: 6 },
    recommendation: assembleRecommendation(recommendationRow(), () => null),
    routeSkills: ["Чертежи", "Схемы", "Модели"],
    catalogVersion: "freeze-test",
    catalogBuiltAt: "2026-11-01",
    ...overrides,
  };
}

function text(model: PersonalReportModel) {
  return buildPersonalReportLines(model).map((line) => line.text).join("\n");
}

test("personal report keeps saved sections and drops scores, salary, riasec, email and bvb", () => {
  const lines = buildPersonalReportLines(baseModel());
  const report = lines.map((line) => line.text).join("\n");
  assert.match(report, /Диагностика сохранена/);
  assert.match(report, /Ответов в анкете: 6/);
  assert.match(report, /Тебе интересно собирать механизмы/);
  assert.match(report, /техника\. нравится разбирать/);
  assert.match(report, /Инженер-механик/);
  assert.match(report, /среднее совпадение/);
  assert.match(report, /Чтение схем/);
  assert.match(report, /Колледж машиностроения/);
  assert.match(report, /Проба у станка/);
  assert.match(report, /Собери схему/);
  assert.match(report, /Объясни отличие схем/);
  assert.match(report, /Гипотезы — не вердикт/);
  assert.match(report, /Предварительный результат/);
  assert.match(report, /неполные данные/);
  assert.match(report, /Билета в будущее/);
  assert.match(report, /Карточка пробы не означает запись/);
  assert.equal(report.includes("87"), false);
  assert.equal(report.includes("90000"), false);
  assert.equal(report.includes("4.2"), false);
  assert.equal(report.includes("9.1"), false);
  assert.equal(report.includes("riasec"), false);
  assert.equal(report.includes("Realistic"), false);
  assert.equal(report.includes("https://bvb.example/secret"), false);
  assert.equal(report.includes(email), false);
  assert.equal(report.includes("%"), false);
  const program = lines.find((line) => line.text === "Колледж машиностроения");
  assert.equal(program?.url, "https://example.edu/college");
});

test("grades 1-5 and 6-8 omit the sections their tier does not show", () => {
  const junior = text(baseModel({ schoolGrade: 4, routeSkills: ["Чертежи"] }));
  assert.match(junior, /для 1–5 класса не показывается/);
  assert.match(junior, /Карточки профессий для 1–5 класса/);
  assert.match(junior, /техника/);
  assert.equal(junior.includes("Инженер-механик"), false);
  assert.equal(junior.includes("Колледж"), false);
  assert.equal(junior.includes("Проба у станка"), false);
  assert.equal(junior.includes("Чертежи"), false);

  const middle = text(baseModel({ schoolGrade: 7 }));
  assert.match(middle, /Инженер-механик/);
  assert.match(middle, /Проба у станка/);
  assert.match(middle, /Навыки выбранной профессии: Чертежи/);
  assert.match(middle, /для этого класса в отчёт не входят/);
  assert.equal(middle.includes("Колледж машиностроения"), false);
  assert.equal(middle.includes("https://example.edu/college"), false);
});

test("missing saved data stays explicit", () => {
  const report = text(baseModel({
    diagnostic: null,
    recommendation: null,
    saved: [],
    routeSkills: [],
    schoolGrade: null,
    professionTitle: "none",
  }));
  assert.match(report, /Сохранённой диагностики для этой сессии нет/);
  assert.match(report, /Сохранённой рекомендации для этой сессии нет/);
  assert.match(report, /Возможности ещё не выбраны/);
  assert.match(report, /Сохранённых профпроб нет/);
  assert.match(report, /Сохранённых самостоятельных шагов нет/);
  assert.match(report, /Профессия: none/);
  assert.equal(report.includes("Билета в будущее"), false);
});

test("loader reads only the saved diagnostic and recommendation rows", async () => {
  const step = selfGuidedCatalog().steps[0];
  assert.ok(step);
  const catalog = {
    version: "freeze-test",
    built_at: "2026-11-01",
    professions: [{
      profession_id: "prof_001",
      name: "Инженер-механик",
      skills: [{ name: "Чертежи" }, { name: "Схемы" }, { name: "Модели" }, { name: "Четвёртый" }],
    }],
    education_programs: [{ program_id: "prog_001", name: "Колледж машиностроения", organization: { website: "https://example.edu/college" } }],
    trials: [{ trial_id: "trial_001", title: "Проба у станка", source_url: "https://example.edu/trial", format: "очно" }],
  } as unknown as NormalizedCatalog;
  let recommendationReads = 0;
  const model = await loadPersonalReportModel(async (sql) => {
    if (sql.includes("FROM recommendations")) {
      recommendationReads += 1;
      assert.match(sql, /submitted_at > \$2/);
      assert.match(sql, /ORDER BY created_at DESC\s+LIMIT 1/);
      return { rowCount: 1, rows: [recommendationRow()] };
    }
    if (sql.includes("FROM diagnostics")) {
      return { rowCount: 1, rows: [{ submitted_at: "2026-11-30T08:00:00.000Z", answer_count: "6" }] };
    }
    return { rowCount: 0, rows: [] };
  }, {
    session_id: "session",
    version: 2,
    created_at: "2026-11-30T09:30:00.000Z",
    updated_at: "2026-11-30T10:00:00.000Z",
    school_grade: 10,
    municipality: "Екатеринбург",
    profession_key: "prof_001",
    profession_title: null,
    completed: [0],
    saved_ids: [step.step_id, "trial_001", "prog_001"],
  }, catalog);
  assert.equal(recommendationReads, 1);
  assert.equal(model.routeSkills.length, 3);
  assert.equal(model.saved.some((item) => item.kind === "step" && item.detail === step.grade_9_11_task), true);
  const report = buildPersonalReportLines(model).map((line) => line.text).join("\n");
  assert.match(report, new RegExp(step.title));
  assert.equal(report.includes(email), false);
  const bytes = await renderRoutePdf(buildPersonalReportLines(model));
  assert.ok((await PDFDocument.load(bytes)).getPageCount() >= 1);
  assert.equal(Buffer.from(bytes).includes(email), false);
});

test("public text drops an address and a bvb marker", () => {
  assert.equal(publicLine(`напиши ${email} позже`), "напиши позже");
  assert.equal(publicLine("смотри source_result_url"), null);
});

function catalogFor(stepId: string): NormalizedCatalog {
  return {
    version: "freeze-152",
    built_at: "2026-11-22",
    professions: [{ profession_id: "prof_001", name: "Инженер-механик", skills: [{ name: "Чертежи" }] }],
    education_programs: [],
    trials: [],
  } as unknown as NormalizedCatalog;
}

test("a later diagnosis B is not attached to a route saved after diagnosis A", async () => {
  const recA = { ...recommendationRow(), created_at: "2026-11-30T09:00:00.000Z", summary: "Рекомендация A" };
  const model = await loadPersonalReportModel(async (sql, params = []) => {
    assert.equal(String(params[1]), "2026-11-30T10:00:00.000Z");
    if (sql.includes("FROM recommendations")) {
      assert.match(sql, /submitted_at > \$2/);
      return { rowCount: 1, rows: [recA] };
    }
    if (sql.includes("FROM diagnostics")) {
      assert.match(sql, /submitted_at > \$2/);
      return { rowCount: 1, rows: [{ submitted_at: "2026-11-30T08:00:00.000Z", answer_count: 6 }] };
    }
    return { rowCount: 0, rows: [] };
  }, {
    session_id: "session",
    version: 1,
    created_at: "2026-11-30T10:00:00.000Z",
    updated_at: "2026-11-30T10:00:00.000Z",
    school_grade: 10,
    municipality: "Екатеринбург",
    profession_key: "prof_001",
    profession_title: null,
    completed: [],
    saved_ids: [],
  }, catalogFor("step_001"));
  const report = buildPersonalReportLines(model).map((line) => line.text).join("\n");
  assert.match(report, /Рекомендация A/);
  assert.equal(report.includes("Рекомендация B"), false);
  assert.match(report, /до следующей диагностики после создания маршрута/);
});

test("editing route A after diagnosis B still does not attach recommendation B", async () => {
  const recA = { ...recommendationRow(), created_at: "2026-11-30T09:00:00.000Z", summary: "Рекомендация A" };
  const seen: Array<{ sql: string; bound: unknown }> = [];
  const model = await loadPersonalReportModel(async (sql, params = []) => {
    seen.push({ sql, bound: params[1] });
    assert.equal(String(params[1]), "2026-11-30T10:00:00.000Z");
    assert.notEqual(String(params[1]), "2026-12-01T16:00:00.000Z");
    if (sql.includes("FROM recommendations")) {
      return { rowCount: 1, rows: [recA] };
    }
    if (sql.includes("FROM diagnostics")) {
      return { rowCount: 1, rows: [{ submitted_at: "2026-11-30T08:00:00.000Z", answer_count: 6 }] };
    }
    return { rowCount: 0, rows: [] };
  }, {
    session_id: "session",
    version: 4,
    created_at: "2026-11-30T10:00:00.000Z",
    updated_at: "2026-12-01T16:00:00.000Z",
    school_grade: 10,
    municipality: "Екатеринбург",
    profession_key: "prof_001",
    profession_title: null,
    completed: [0],
    saved_ids: ["step_001"],
  }, catalogFor("step_001"));
  const report = buildPersonalReportLines(model).map((line) => line.text).join("\n");
  assert.equal(seen.every((item) => String(item.bound) === "2026-11-30T10:00:00.000Z"), true);
  assert.match(report, /Рекомендация A/);
  assert.equal(report.includes("Рекомендация B"), false);
  assert.equal(model.recommendation?.summary.includes("Рекомендация A"), true);
});

test("a route without created_at does not guess the latest recommendation", async () => {
  let boundReads = 0;
  const model = await loadPersonalReportModel(async (sql) => {
    if (sql.includes("FROM recommendations") || sql.includes("FROM diagnostics")) {
      boundReads += 1;
      return { rowCount: 1, rows: [{ created_at: "2026-12-01T12:00:00.000Z", submitted_at: "2026-12-01T11:00:00.000Z", answer_count: 6, summary: "Рекомендация B" }] };
    }
    return { rowCount: 0, rows: [] };
  }, {
    session_id: "session",
    version: 1,
    updated_at: "2026-12-01T16:00:00.000Z",
    school_grade: 10,
    municipality: null,
    profession_key: "prof_001",
    profession_title: null,
    completed: [],
    saved_ids: [],
  }, catalogFor("step_001"));
  const report = buildPersonalReportLines(model).map((line) => line.text).join("\n");
  assert.equal(boundReads, 0);
  assert.equal(model.recommendation, null);
  assert.equal(model.diagnostic, null);
  assert.match(report, /Сохранённой рекомендации для этой сессии нет/);
});

test("saved self-guided steps keep their age band and show unavailable entries without internal IDs", async () => {
  const catalog = selfGuidedCatalog();
  assert.ok(catalog.steps.length >= 1);
  const step = catalog.steps[0]!;
  const savedIds = [step.step_id, "step_missing", "trial_184"];
  async function read(grade: number) {
    return loadPersonalReportModel(async (sql) => {
      if (sql.includes("FROM diagnostics") || sql.includes("FROM recommendations") || sql.includes("FROM education_programs") || sql.includes("FROM professional_trials")) {
        return { rowCount: 0, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    }, {
      session_id: "session",
      version: 3,
      created_at: "2026-12-02T09:00:00.000Z",
      updated_at: "2026-12-02T10:00:00.000Z",
      school_grade: grade,
      municipality: null,
      profession_key: step.profession_id,
      profession_title: step.profession_name,
      completed: [0],
      saved_ids: savedIds,
    }, {
      version: "freeze-152",
      built_at: "2026-11-22",
      professions: Array.from({ length: 152 }, (_, index) => ({
        profession_id: `prof_${String(index + 1).padStart(3, "0")}`,
        name: `Профессия ${index + 1}`,
        skills: [],
      })),
      education_programs: [],
      trials: [],
    } as unknown as NormalizedCatalog);
  }
  const middle = await read(7);
  const senior = await read(10);
  assert.equal(middle.saved.some((item) => item.kind === "step" && item.label === step.title && item.detail === step.grade_5_8_task), true);
  assert.equal(senior.saved.some((item) => item.kind === "step" && item.label === step.title && item.detail === step.grade_9_11_task), true);
  assert.equal(middle.saved.length, savedIds.length);
  assert.equal(middle.saved.some((item) => item.label === "Сохранённая возможность пока недоступна"), true);
  assert.equal(middle.saved.some((item) => item.label.includes("step_missing") || item.label.includes("trial_184")), false);
  assert.equal(senior.saved.map((item) => item.label).join("|"), middle.saved.map((item) => item.label).join("|"));
});

test("AN-05.16 candidate has 152 self-guided steps separate from 152 professions", () => {
  const freeze = selfGuidedCatalog();
  const an05 = an05SelfGuidedCatalog();
  assert.equal(freeze.steps.length, 42);
  assert.equal(an05.size, 152);
  assert.equal(new Set([...an05.values()].map((step) => step.profession_id)).size, 152);
  assert.equal([...an05.values()].every((step) => step.publication_allowed !== true), true);
  const demo = findAn05SelfGuidedStep("step_demo_prof_001");
  assert.ok(demo);
  assert.equal(demo.age_min_grade, 6);
  assert.equal(demo.age_max_grade, 11);
  assert.notEqual(demo.grade_5_8_task, demo.grade_9_11_task);
});

test("PDF preserves a legacy reference but never exposes an unpublished AN-05 task", async () => {
  const demo = findAn05SelfGuidedStep("step_demo_prof_001");
  assert.ok(demo);
  const model = await loadPersonalReportModel(async () => ({ rowCount: 0, rows: [] }), {
    session_id: "session",
    version: 1,
    created_at: "2026-12-02T09:00:00.000Z",
    updated_at: "2026-12-02T10:00:00.000Z",
    school_grade: 10,
    municipality: null,
    profession_key: demo.profession_id,
    profession_title: demo.profession_name,
    completed: [],
    saved_ids: ["step_demo_prof_001"],
  }, {
    version: "freeze-152",
    built_at: "2026-11-22",
    professions: [{ profession_id: demo.profession_id, name: demo.profession_name, skills: [] }],
    education_programs: [],
    trials: [],
  } as unknown as NormalizedCatalog);
  const saved = model.saved.find((item) => item.kind === "step");
  assert.equal(saved?.label, "Самостоятельное задание пока недоступно");
  assert.equal(saved?.detail, undefined);
  assert.equal(saved?.url, undefined);
  assert.equal(saved?.unpublished, true);
  const report = buildPersonalReportLines(model).map((line) => line.text).join("\n");
  assert.equal(report.includes(demo.title), false);
  assert.equal(report.includes(publicLine(demo.grade_9_11_task, 700) ?? "__missing__"), false);
  assert.match(report, /не опубликовано/);
  const bytes = await renderRoutePdf(buildPersonalReportLines(model));
  assert.ok((await PDFDocument.load(bytes)).getPageCount() >= 1);
});

test("unified saved opportunities from multiple hypotheses are deduplicated and carry completion state",async()=>{
  const step=selfGuidedCatalog().steps[0];
  const catalog={version:"test",built_at:"2026-12-08",professions:[],education_programs:[{program_id:"prog_001",name:"Учебная программа"}],trials:[{trial_id:"trial_001",title:"Учебная проба"}]} as unknown as NormalizedCatalog;
  const model=await loadPersonalReportModel(async()=>({rowCount:0,rows:[]}),{
    session_id:"synthetic",version:1,snapshot_version:4,school_grade:10,
    saved_ids:["program:prog_001"],
    unified_saved_ids:["program:prog_001","prog_001","trial_001",step.step_id],
    education_route_progress:{"trial:trial_001":{status:"done",reflection:"useful",completedAt:"2026-12-08T09:00:00Z",updatedAt:"2026-12-08T09:00:00Z"}}
  },catalog);
  assert.equal(model.version,4);
  assert.equal(model.saved.length,3);
  assert.equal(model.saved.find(x=>x.kind==="trial")?.progress?.status,"done");
  const lines=buildPersonalReportLines(model);
  const report=lines.map(x=>x.text).join("\n");
  assert.match(report,/Учебная программа/);
  assert.match(report,/Учебная проба/);
  assert.match(report,/Статус: Выполнено. Дата: 2026-12-08. Рефлексия: Полезно/);
  const junior=text({...model,schoolGrade:5});
  assert.equal(junior.includes(step.title),false);
  assert.equal(junior.includes("Учебная программа"),false);
  assert.equal(junior.includes("Учебная проба"),false);
  const bytes=await renderRoutePdf(lines);
  assert.ok((await PDFDocument.load(bytes)).getPageCount()>0);
});
