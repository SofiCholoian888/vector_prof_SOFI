import assert from "node:assert/strict";
import test from "node:test";
import { fitsBvbRoute } from "../lib/ai/bvb-route-policy";
import { validateBvbImport } from "../lib/ai/bvb-import";
import { prepareBvbProfile, runBvbAssessment } from "../lib/ai/bvb-profile-adapter";
import { buildQueries } from "../lib/ai/retrieval";
import { completeGolden, goldenImports, maskProfile } from "./fixtures/bvb/profiles";

test("BVB01/02/18: validate six REVIEW V2 goldens, preserve all score blocks and missing student measures", () => {
  for (const { expected_import } of goldenImports) {
    const grade = expected_import.student_context.grade;
    const checked = validateBvbImport(expected_import);
    assert.equal(checked.valid, true, JSON.stringify(checked));
    const ready = prepareBvbProfile(completeGolden(grade));
    assert.ok("profile" in ready && ready.profile);
    assert.equal(ready.readiness, "ready");
    assert.equal(ready.profile.dossier.student.tier, grade < 9 ? "6-8" : "9-11");
    assert.equal(ready.profile.evidence.filter(({ source }) => source === "bvb_pdf").length, 27);
    assert.equal(ready.source.riasec, null);
    assert.equal(ready.source.student_skill_levels, null);
    assert.equal(ready.source.academic_performance_and_abilities, null);
    assert.deepEqual(ready.source, completeGolden(grade));
  }
});

test("BVB03/04/05/06/16: only confirmed complete profiles can receive final recommendations", async () => {
  const original = completeGolden(6);
  const partial = maskProfile(original, "B4");
  assert.equal(prepareBvbProfile(partial).readiness, "limited");
  const singleBlock = { ...maskProfile(original, "B1"), extraction_status: "parsed" };
  assert.equal(validateBvbImport(singleBlock).valid, true);
  assert.equal(prepareBvbProfile(singleBlock).readiness, "limited");
  assert.ok(prepareBvbProfile(partial).missingFields?.includes("learning_profiles.technical"));
  assert.equal((await runBvbAssessment(partial)).recommendation, null);
  assert.equal(prepareBvbProfile({ ...partial, student_context: { grade: null, grade_provenance: "unknown" } }).readiness, "needs_clarification");
  assert.equal(prepareBvbProfile(goldenImports[0].expected_import).readiness, "needs_clarification");
  const empty = prepareBvbProfile(maskProfile(original, "B8"));
  assert.equal(empty.readiness, "limited");
  assert.equal(empty.profile?.evidence.some(({ source }) => source === "bvb_pdf"), false);
  for (const status of ["failed", "manual_review_required"]) {
    const stopped = await runBvbAssessment({ ...original, extraction_status: status }, { allowPreliminary: true });
    assert.equal(stopped.readiness, "not_ready");
    assert.equal(stopped.interpretation, null);
    assert.equal(stopped.recommendation, null);
  }
});

test("BVB07/10/11: reject out-of-range scores, duplicate answers, exclusivity errors and bare other", () => {
  const base = completeGolden(6);
  const score = structuredClone(base);
  score.environments.safety = 0;
  assert.equal(validateBvbImport(score).valid, false);
  const ugsn = structuredClone(base);
  ugsn.ugsn_recommendations[0].similarity = 1.01;
  assert.equal(validateBvbImport(ugsn).valid, false);
  for (const [index, values] of [[0, ["unknown"]], [0, ["other"]], [0, ["tech", "nature", "creative", "people"]], [3, ["prog", "none"]], [5, ["free_only", "can_pay"]]] as const) {
    const edited = structuredClone(base);
    edited.clarification_answers[index].values = [...values];
    assert.equal(prepareBvbProfile(edited).readiness, "not_ready", JSON.stringify(values));
  }
  base.clarification_answers[5] = base.clarification_answers[0];
  assert.equal(validateBvbImport(base).valid, false);
});

test("BVB08: valid unknown UGSN code creates no profession query", () => {
  const source = maskProfile(completeGolden(6), "B7");
  source.ugsn_recommendations = [{ code: "99.00.00", similarity: 0.8 }];
  const withUgsn = prepareBvbProfile(source);
  const withoutUgsn = prepareBvbProfile(maskProfile(completeGolden(6), "B8"));
  assert.equal(withUgsn.source?.ugsn_recommendations[0].code, "99.00.00");
  assert.deepEqual(withUgsn.profile?.dossier.answers, withoutUgsn.profile?.dossier.answers);
});

test("route and experience answers preserve provenance without expanding retrieval", async (t) => {
  const left = completeGolden(9);
  const right = structuredClone(left);
  right.clarification_answers[1].values = ["team"];
  right.clarification_answers[3].values = ["volunteer"];
  right.clarification_answers[4].values = ["online"];
  right.clarification_answers[5].values = ["free_only"];
  const a = prepareBvbProfile(left, "Екатеринбург").profile!;
  const b = prepareBvbProfile(right, "Екатеринбург").profile!;
  assert.deepEqual(buildQueries(a.dossier), buildQueries(b.dossier));
  assert.ok(b.dossier.answers.some(({ ref, usage }) => ref === "clarification:agent_q4_experience" && usage === "ranking"));
  assert.ok(b.dossier.answers.some(({ provenance }) => provenance === "bvb_pdf"));
  assert.ok(!b.dossier.answers.some(({ questionId }) => /agent_q[56]/.test(questionId)));
  assert.deepEqual(b.dossier.constraints, { format: "online", free_only: true });
  assert.equal(fitsBvbRoute({ format: "очно", cost: "бесплатно" }, b.dossier.constraints, "Екатеринбург"), false);
  assert.equal(fitsBvbRoute({ format: "онлайн", cost: "бесплатно" }, b.dossier.constraints, "Екатеринбург"), true);
  const previousEmbedding = process.env.LLM_EMBEDDINGS_MODEL;
  delete process.env.LLM_EMBEDDINGS_MODEL;
  t.after(() => {
    if (previousEmbedding !== undefined) process.env.LLM_EMBEDDINGS_MODEL = previousEmbedding;
  });
  const options = {
    municipality: "Екатеринбург",
    client: { async chat() { throw new Error("Gateway disabled for test"); } },
    recommendationAudit: { retrievalOnly: true },
  };
  const first = await runBvbAssessment(left, options);
  const second = await runBvbAssessment(right, options);
  assert.ok(first.recommendation?.hypotheses?.length, JSON.stringify(first.recommendation));
  assert.equal(first.recommendation.generation?.retrievalMode, "lexical");
  assert.deepEqual(first.recommendation.hypotheses.map(({ profession_id }) => profession_id),
    second.recommendation?.hypotheses?.map(({ profession_id }) => profession_id));
  assert.ok(second.recommendation?.hypotheses?.flatMap(({ evidence_refs }) => evidence_refs ?? []).some((ref) => ref.startsWith("bvb:")));
});

test("SA-02 V3.1 review separates extraction from readiness and rejects inconsistent statuses", async () => {
  const options = { useV31Review: true };
  const full = { ...completeGolden(6), schema_version: "0.3.1", profile_readiness: "ready" };
  assert.equal(validateBvbImport(full).valid, false);
  assert.equal(prepareBvbProfile(full, "", options).profileReadiness, "ready");
  const gradeUnknown = { ...full, student_context: { grade: null, grade_provenance: "unknown" }, profile_readiness: "needs_grade" };
  assert.equal(validateBvbImport(gradeUnknown, options).valid, true);
  assert.equal(prepareBvbProfile(gradeUnknown, "", options).profileReadiness, "needs_grade");
  assert.equal((await runBvbAssessment(gradeUnknown, options)).recommendation, null);
  assert.equal(validateBvbImport({ ...full, student_context: { grade: 5, grade_provenance: "confirmed_by_user" } }, options).valid, false);

  const partial = { ...maskProfile(completeGolden(6), "B1"), schema_version: "0.3.1", profile_readiness: "ready_limited" };
  assert.equal(prepareBvbProfile(partial, "", options).profileReadiness, "ready_limited");
  assert.equal(validateBvbImport({ ...partial, extraction_status: "parsed" }, options).valid, false);
  assert.equal(validateBvbImport({ ...full, profile_readiness: "ready_limited" }, options).valid, false);
  const failed = { ...partial, extraction_status: "failed", profile_readiness: "insufficient_data" };
  assert.equal((await runBvbAssessment(failed, { ...options, allowPreliminary: true })).recommendation, null);
  const manual = { ...partial, extraction_status: "manual_review_required" };
  assert.equal(prepareBvbProfile(manual, "", options).reason, "profile_readiness_mismatch");
  const mismatch = { ...full, profile_readiness: "needs_clarification" };
  assert.equal(prepareBvbProfile(mismatch, "", options).reason, "profile_readiness_mismatch");
  const pending = { ...full, clarification_status: "pending", profile_readiness: "needs_clarification",
    clarification_answers: full.clarification_answers.slice(0, 5) };
  assert.equal(prepareBvbProfile(pending, "", options).profileReadiness, "needs_clarification");
  assert.equal((await runBvbAssessment(pending, options)).recommendation, null);
});

test("SA-02 V3.1 accepts only exclusive no_constraints and excludes logistics from retrieval", () => {
  const options = { useV31Review: true };
  const base = completeGolden(10);
  const source = { ...base, schema_version: "0.3.1", profile_readiness: "ready",
    ugsn_recommendations: [{ code: "99.00.00" }] };
  function withQ6(values: string[]) {
    return { ...source, clarification_answers: source.clarification_answers.map((entry) =>
      entry.question_id === "agent_q6_constraints" ? { ...entry, values } : entry) };
  }
  const noConstraints = prepareBvbProfile(withQ6(["no_constraints"]), "", options).profile!;
  const limitedBudget = prepareBvbProfile(withQ6(["free_only"]), "", options).profile!;
  assert.ok(noConstraints && limitedBudget);
  assert.equal(noConstraints.dossier.constraints.free_only, undefined);
  assert.equal(noConstraints.dossier.constraints.no_constraints, undefined);
  assert.equal(limitedBudget.dossier.constraints.free_only, true);
  assert.deepEqual(buildQueries(noConstraints.dossier), buildQueries(limitedBudget.dossier));
  assert.equal(validateBvbImport(withQ6(["no_constraints", "time_limit"]), options).valid, false);
  assert.equal(validateBvbImport(withQ6(["free_only", "can_pay"]), options).valid, false);
});

test("a near-flat PDF block preserves numbers without promoting a category to retrieval", () => {
  const source = completeGolden(6);
  const interests = Object.fromEntries(Object.keys(source.interests).map((key, index) => [key, 5 + index / 20]));
  const prepared = prepareBvbProfile({ ...source, interests }).profile!;
  assert.deepEqual(prepared.source.interests, interests);
  assert.equal(prepared.evidence.some((item) => item.source === "bvb_pdf" && item.group === "interests" && item.highlighted), false);
});

test("SA-02 V3.1 uses imported municipality for local opportunities without changing retrieval", () => {
  const options = { useV31Review: true };
  const base = completeGolden(10);
  const source = { ...base, schema_version: "0.3.1", profile_readiness: "ready",
    student_context: { ...base.student_context, municipality: " Нижний Тагил " },
    clarification_answers: base.clarification_answers.map((entry) =>
      entry.question_id === "agent_q6_constraints" ? { ...entry, values: ["location"] } : entry),
  };
  const imported = prepareBvbProfile(source, undefined, options).profile!;
  const overridden = prepareBvbProfile(source, "Пермь", options).profile!;
  assert.equal(imported.source.student_context.municipality, " Нижний Тагил ");
  assert.equal(imported.dossier.student.municipality, "Нижний Тагил");
  assert.equal(imported.dossier.student.in_region, true);
  assert.equal(overridden.dossier.student.municipality, "Пермь");
  assert.equal(overridden.dossier.student.in_region, false);
  assert.deepEqual(buildQueries(imported.dossier), buildQueries(overridden.dossier));
  const trial = { format: "очно", municipality: "Нижний Тагил" };
  assert.equal(fitsBvbRoute(trial, imported.dossier.constraints, imported.dossier.student.municipality), true);
  assert.equal(fitsBvbRoute(trial, overridden.dossier.constraints, overridden.dossier.student.municipality), false);
});
