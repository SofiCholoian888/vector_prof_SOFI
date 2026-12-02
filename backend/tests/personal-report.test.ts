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
    if (sql.includes("FROM diagnostics")) {
      return { rowCount: 1, rows: [{ submitted_at: "2026-11-30T08:00:00.000Z", answer_count: "6" }] };
    }
    if (sql.includes("FROM recommendations")) {
      recommendationReads += 1;
      assert.match(sql, /ORDER BY created_at DESC\s+LIMIT 1/);
      return { rowCount: 1, rows: [recommendationRow()] };
    }
    return { rowCount: 0, rows: [] };
  }, {
    session_id: "session",
    version: 2,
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
