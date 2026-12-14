import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { bvbV31Artifact, prepareStoredBvbProfile } from "../lib/bvb/adapter.ts";
import { validateBvbImport } from "../lib/ai/bvb-import.ts";
import type { BvbImportDocument } from "../lib/bvb/contract.ts";
import { parseBvbPdf } from "../lib/bvb/parse.ts";
import { readLearningProfiles } from "../lib/bvb/parse-radar.ts";
import { readPdf, type PdfImage } from "../lib/bvb/pdf-document.ts";

const samplesDir = process.env.BVB_FIXTURES_DIR ?? fileURLToPath(new URL("../../public/assets/pdf_bvb/", import.meta.url));
const goldenPath = join(samplesDir, "VECTOR_BVB_GOLDEN_EXAMPLES.json");
const hasNumericGolden = existsSync(goldenPath);

function fixturePdf(grade: number) {
  return join(samplesDir, `BVB_grade_${grade}_sample_redacted.pdf`);
}

/**
 * Расхождения, которые парсер обязан сохранить, а не подменить эталоном.
 * 10 класс, гуманитарный профиль: напечатанная восьмёрка слишком близка к шестёрке.
 * 8 класс: PDF и QA-03 говорят «универсальный класс», эталон написал recommended.
 * 11 класс: в PDF полные названия кружков, эталон — укороченный каталог.
 */
const PROFILE_MEASURED: Record<number, Record<string, number | null>> = {
  10: { humanities: null },
};

const GRADE_11_EDUCATION = [
  "Кружки \"Хочу все знать\"",
  "Кружки \"Фото, видео и цифрового творчества\"",
  "Естественно-научные кружки",
  "Кружки IT и робототехники",
  "Кружки юных технарей",
  "Популярная экономика для школьников и развитие предпринимательских навыков",
  "\"Золотые руки\"",
  "Автошкола, автомобильный кружок",
];

type GoldenExample = {
  grade: number;
  expected_import: BvbImportDocument & {
    environments: Record<string, number>;
    learning_profiles: Record<string, number>;
    interests: Record<string, number>;
    ugsn_recommendations: Array<{ code: string; similarity: number; name: string }>;
    recommended_environments: string[];
    environment_recommendation_status: string;
    profile_recommendation_status: string;
    assessment_type: string;
    additional_education_recommendations: string[];
  };
};

test("six redacted BvB PDFs match the golden numeric contract", { skip: hasNumericGolden ? false : "Approved VECTOR_BVB_GOLDEN_EXAMPLES.json required in BVB_FIXTURES_DIR" }, async () => {
  const golden = JSON.parse(readFileSync(goldenPath, "utf8")) as { examples: GoldenExample[] };
  assert.equal(golden.examples.length, 6);
  for (const example of golden.examples) {
    const bytes = readFileSync(fixturePdf(example.grade));
    const parsed = await parseBvbPdf({
      bytes,
      declaredType: "application/pdf",
      uploadId: `grade-${example.grade}`,
      fileName: null,
      grade: example.grade,
      gradeProvenance: "confirmed_by_user",
    });
    const expected = example.expected_import;
    assert.equal(parsed.assessment_type, expected.assessment_type, `grade ${example.grade} assessment`);
    assert.deepEqual(parsed.environments, expected.environments, `grade ${example.grade} environments`);
    assert.deepEqual(parsed.interests, expected.interests, `grade ${example.grade} interests`);
    assert.deepEqual(parsed.recommended_environments, expected.recommended_environments, `grade ${example.grade} environments recommendation`);
    assert.equal(parsed.environment_recommendation_status, expected.environment_recommendation_status);
    assert.deepEqual(
      parsed.ugsn_recommendations.map((item) => [item.code, item.similarity, item.name]),
      expected.ugsn_recommendations.map((item) => [item.code, item.similarity, item.name]),
      `grade ${example.grade} ugsn`,
    );
    const overrides = PROFILE_MEASURED[example.grade] ?? {};
    for (const [key, want] of Object.entries(expected.learning_profiles)) {
      const got = parsed.learning_profiles[key as keyof typeof parsed.learning_profiles];
      assert.equal(got, key in overrides ? overrides[key] : want, `grade ${example.grade} ${key}`);
    }
    const profileMissing = Object.values(parsed.learning_profiles).some((value) => value == null);
    assert.equal(parsed.extraction_status, profileMissing ? "partial" : "parsed", `grade ${example.grade} extraction`);
    if (example.grade === 10) assert.ok(parsed.missing_fields.includes("learning_profiles.humanities"));
    if (example.grade === 8) {
      assert.equal(parsed.profile_recommendation_status, "undifferentiated");
      assert.equal(expected.profile_recommendation_status, "recommended");
    } else {
      assert.equal(parsed.profile_recommendation_status, expected.profile_recommendation_status);
    }
    if (example.grade === 11) assert.deepEqual(parsed.additional_education_recommendations, GRADE_11_EDUCATION);
    else assert.deepEqual(parsed.additional_education_recommendations, expected.additional_education_recommendations);
    assert.equal(parsed.riasec, null);
    assert.equal(parsed.student_skill_levels, null);
    assert.equal(parsed.academic_performance_and_abilities, null);
    assert.equal(parsed.clarification_status, "pending");
    assert.deepEqual(parsed.clarification_answers, []);
    assert.equal(parsed.student_context.grade, example.grade);
    assert.equal(parsed.source.file_name, null);
    const prepared = prepareStoredBvbProfile(parsed, [
      { questionId: "agent_q1_likes", answer: ["tech"] },
      { questionId: "agent_q2_work_style", answer: ["hybrid"] },
      { questionId: "agent_q3_tasks", answer: ["analytical"] },
      { questionId: "agent_q4_experience", answer: ["none"] },
      { questionId: "agent_q5_format", answer: ["any"] },
      { questionId: "agent_q6_constraints", answer: ["no_constraints"] },
    ], "Екатеринбург");
    assert.equal(parsed.schema_version, "0.3.1");
    assert.equal(parsed.profile_readiness, "needs_clarification");
    const artifact = validateBvbImport(bvbV31Artifact(parsed, []), { useV31Review: true });
    assert.ok(artifact.valid, JSON.stringify(artifact));
    assert.equal(prepared?.readiness, "ready", `grade ${example.grade} AI readiness`);
    if (prepared && "profile" in prepared && prepared.profile) {
      assert.equal(prepared.profile.dossier.origin, "bvb_pdf");
      assert.deepEqual(prepared.profile.source.learning_profiles, parsed.learning_profiles);
      assert.equal(prepared.profile.source.riasec, null);
    }
  }
});

function paintBadge(chart: PdfImage, cx: number, cy: number, rows: string[] = []) {
  for (let dy = -10; dy <= 10; dy += 1) {
    for (let dx = -10; dx <= 10; dx += 1) {
      if (Math.hypot(dx, dy) > 10) continue;
      const ink = rows[dy + 5]?.[dx + 4] === "#";
      const offset = ((cy + dy) * chart.width + cx + dx) * 4;
      chart.rgba.fill(ink ? 183 : 231, offset, offset + 3);
    }
  }
}

test("radar rereads one faint badge and leaves multiple unresolved badges for review", async () => {
  const { images } = await readPdf(readFileSync(fixturePdf(9)));
  const source = images.find(({ width, height }) => width === 624 && height === 560);
  assert.ok(source);
  const chart = { ...source, rgba: Uint8Array.from(source.rgba) };
  const full = readLearningProfiles([source]);
  assert.equal(full.reliable, true);

  // The actual leading digit of the gray defense/sports badge is six.
  // Here we use a controlled seven at the same location to distinguish OCR
  // from reading the underlying polygon radius.
  const faintSeven = [
    "########", "########", "....###.", "....###.", "...###..",
    "...###..", "..###...", "..###...", ".###....", ".###....",
  ];
  paintBadge(chart, 122, 274, faintSeven);
  assert.deepEqual(readLearningProfiles([chart]), {
    reliable: true, scores: { ...full.scores, defense_sports: 7 },
  });

  const twoFaint = { ...chart, rgba: Uint8Array.from(chart.rgba) };
  paintBadge(twoFaint, 501, 274, faintSeven);
  const expected = { ...full.scores };
  delete expected.economics;
  delete expected.defense_sports;
  assert.deepEqual(readLearningProfiles([twoFaint]), { reliable: false, scores: expected });

  // Remove the second badge with its ring, so its placement cannot be confirmed.
  for (let dy = -22; dy <= 22; dy += 1) {
    for (let dx = -22; dx <= 22; dx += 1) {
      if (Math.hypot(dx, dy) > 22) continue;
      const offset = ((140 + dy) * chart.width + 445 + dx) * 4;
      chart.rgba.fill(0, offset, offset + 3);
    }
  }
  const ambiguous = readLearningProfiles([chart]);
  assert.deepEqual(ambiguous, { reliable: false, scores: {} });

  const unclearChart = readLearningProfiles([source, chart]);
  assert.deepEqual(unclearChart, { reliable: false, scores: {} });
});

test("the confirmed grade is stored separately from the PDF contents", async () => {
  const bytes = readFileSync(fixturePdf(6));
  const baseline = await parseBvbPdf({
    bytes,
    declaredType: "application/pdf",
    uploadId: "grade-original",
    fileName: null,
    grade: 6,
    gradeProvenance: "confirmed_by_user",
  });
  const parsed = await parseBvbPdf({
    bytes,
    declaredType: "application/pdf",
    uploadId: "grade-override",
    fileName: "BVB_grade_11_sample_redacted.pdf",
    grade: 9,
    gradeProvenance: "school_system",
  });
  assert.equal(parsed.student_context.grade, 9);
  assert.equal(parsed.student_context.grade_provenance, "school_system");
  assert.deepEqual(parsed.environments, baseline.environments);
  assert.equal(parsed.source.file_name, "BVB_grade_11_sample_redacted.pdf");
});
