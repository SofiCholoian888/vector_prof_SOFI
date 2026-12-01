import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { prepareStoredBvbProfile } from "../lib/bvb/adapter.ts";
import type { BvbImportDocument } from "../lib/bvb/contract.ts";
import { parseBvbPdf } from "../lib/bvb/parse.ts";

const aliceDir = process.env.BVB_FIXTURES_DIR;
const goldenPath = `${aliceDir}/VECTOR_BVB_GOLDEN_EXAMPLES.json`;
const available = existsSync(goldenPath);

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

test("six redacted BvB PDFs match the golden numeric contract", { skip: available ? false : "Set BVB_FIXTURES_DIR to the redacted team fixtures" }, async () => {
  const golden = JSON.parse(readFileSync(goldenPath, "utf8")) as { examples: GoldenExample[] };
  assert.equal(golden.examples.length, 6);
  for (const example of golden.examples) {
    const bytes = readFileSync(`${aliceDir}/BVB_grade_${example.grade}_sample_redacted.pdf`);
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
    assert.equal(parsed.extraction_status, profileMissing ? "manual_review_required" : "parsed", `grade ${example.grade} extraction`);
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
    assert.equal(prepared?.readiness, profileMissing ? "not_ready" : "ready", `grade ${example.grade} AI readiness`);
    if (prepared && "profile" in prepared && prepared.profile) {
      assert.equal(prepared.profile.dossier.origin, "bvb_pdf");
      assert.deepEqual(prepared.profile.source.learning_profiles, parsed.learning_profiles);
      assert.equal(prepared.profile.source.riasec, null);
    }
  }
});

test("the confirmed grade is stored separately from the PDF contents", { skip: available ? false : "Set BVB_FIXTURES_DIR to the redacted team fixtures" }, async () => {
  const bytes = readFileSync(`${aliceDir}/BVB_grade_6_sample_redacted.pdf`);
  const parsed = await parseBvbPdf({
    bytes,
    declaredType: "application/pdf",
    uploadId: "grade-override",
    fileName: "BVB_grade_11_sample_redacted.pdf",
    grade: 9,
    gradeProvenance: "school_system",
  });
  const golden = JSON.parse(readFileSync(goldenPath, "utf8")) as { examples: GoldenExample[] };
  const grade6 = golden.examples.find((example) => example.grade === 6);
  assert.equal(parsed.student_context.grade, 9);
  assert.equal(parsed.student_context.grade_provenance, "school_system");
  assert.deepEqual(parsed.environments, grade6?.expected_import.environments);
  assert.equal(parsed.source.file_name, "BVB_grade_11_sample_redacted.pdf");
});
