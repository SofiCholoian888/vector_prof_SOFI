import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { isDeepStrictEqual } from "node:util";

import { BVB_IMPORT_CONTRACT, bvbScaleGroups, readBvbScales, validateBvbImport } from "../../lib/ai/bvb-import.ts";
import { prepareBvbProfile, runBvbAssessment } from "../../lib/ai/bvb-profile-adapter.ts";
import { bvbInterpretationResponseFormat } from "../../lib/ai/bvb-interpretation-schema.ts";
import { BVB_PROMPT_VERSION } from "../../lib/ai/bvb-interpretation.ts";
import { runRecommendationPipeline } from "../../lib/sofi-pipeline.ts";
import { completeGolden, goldenImports, maskProfile, masks } from "../../tests/fixtures/bvb/profiles.ts";

const out = process.argv.slice(2).find((arg) => !arg.startsWith("--")) ?? "audit-results/bvb";
const live = process.argv.includes("--live");
const gradeFilter = process.argv.find((arg) => arg.startsWith("--grades="))?.split("=")[1].split(",").map(Number);
if (gradeFilter?.some((grade) => !Number.isInteger(grade) || grade < 6 || grade > 11)) throw new Error("--grades accepts 6 through 11");
const requestedSemantic = process.argv.find((arg) => arg.startsWith("--semantic-variants="))?.split("=")[1];
const semanticVariants = requestedSemantic ? requestedSemantic.split(",") : [];
if (semanticVariants.some((name) => !Object.hasOwn(masks, name) || name === "B0") || semanticVariants.length && !live) {
  throw new Error("--semantic-variants accepts reduced BvB masks only, with --live");
}
const embeddings = process.env.LLM_EMBEDDINGS_MODEL;
if (live && (!process.env.LLM_BASE_URL || !process.env.LLM_API_KEY || !process.env.LLM_MODEL || embeddings !== "EmbeddingsGigaR")) {
  throw new Error("Live audit requires existing gateway credentials, chat model and EmbeddingsGigaR");
}
process.env.USE_MOCK_EMBEDDINGS = "false";
process.env.EMBEDDING_QUERY_MODE = "plain";
mkdirSync(out, { recursive: true });

function json(file, data) {
  writeFileSync(`${out}/${file}`, JSON.stringify(data, null, 2) + "\n");
}
function jsonl(file, rows) {
  writeFileSync(`${out}/${file}`, rows.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
}
function csv(file, rows) {
  const keys = Object.keys(rows[0]);
  const quote = (value) => value == null ? "" : '"' + String(value).replaceAll('"', '""') + '"';
  writeFileSync(`${out}/${file}`, [keys.join(","), ...rows.map((row) => keys.map((key) => quote(row[key])).join(","))].join("\n") + "\n");
}
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const ids = (result) => result.hypotheses?.map(({ profession_id }) => profession_id) ?? [];
const describe = (result) => (result?.hypotheses ?? []).map((item) => ({
  id: item.profession_id, name: item.name, industry: item.industry_id,
  evidenceRefs: item.evidence_refs, why: item.why,
  trialIds: item.trial_ids, programIds: item.program_ids ?? [],
}));
const ratio = (n, d) => d ? Number((n / d).toFixed(4)) : null;
function jaccard(left, right) {
  const union = new Set([...left, ...right]);
  return union.size ? ratio(left.filter((id) => right.includes(id)).length, union.size) : null;
}
function percentile(rows, p) {
  const times = rows.map(({ latencyMs }) => latencyMs).sort((a, b) => a - b);
  return times[Math.ceil(times.length * p) - 1] ?? null;
}

const expectedMissing = ["riasec", "student_skill_levels", "academic_performance_and_abilities"];
const validations = [];
const interpretations = [];
const ablation = [];
const integration = [];
const semanticAblation = [];
for (const { sample_id, expected_import } of goldenImports) {
  const grade = expected_import.student_context.grade;
  if (gradeFilter && !gradeFilter.includes(grade)) continue;
  const complete = completeGolden(grade);
  const before = prepareBvbProfile(expected_import);
  const checked = validateBvbImport(expected_import);
  const completed = prepareBvbProfile(complete);
  validations.push({
    sample: sample_id, grade, schemaPass: checked.valid, pendingReadiness: before.readiness,
    completedReadiness: completed.readiness,
    counts: Object.fromEntries(bvbScaleGroups.map((group) => [group, Object.keys(expected_import[group]).length])),
    ugsn: expected_import.ugsn_recommendations.length,
    additionalEducation: expected_import.additional_education_recommendations.length,
    numericAndNullPreserved: isDeepStrictEqual(checked.source, expected_import) && isDeepStrictEqual(completed.source, complete),
    unmeasuredNull: expectedMissing.every((field) => completed.source[field] === null),
    pendingMissingFields: before.missingFields,
  });

  if (live && embeddings) process.env.LLM_EMBEDDINGS_MODEL = embeddings;
  else delete process.env.LLM_EMBEDDINGS_MODEL;
  const started = performance.now();
  let observed;
  const attempts = [];
  const recommendationEvents = [];
  const outcome = await runBvbAssessment(complete, {
    municipality: "Екатеринбург", onAudit: (event) => attempts.push(event),
    ...(live ? {} : { client: { async chat() { throw new Error("offline audit"); } } }),
    recommendationAudit: {
      retrievalOnly: !live,
      onRetrieval: (result) => { observed = result; },
      onGeneration: ({ data, ...event }) => { recommendationEvents.push(event); },
    },
  });
  const interpreted = outcome.interpretation;
  if (!interpreted) throw new Error(`Interpretation was blocked for ${sample_id}`);
  interpretations.push({
    sample: sample_id, grade, ...interpreted, attemptAudit: attempts, evidence: outcome.profile.evidence,
    unknownMeasuresPreserved: expectedMissing.every((key) => outcome.source[key] === null),
  });

  const result = outcome.recommendation;
  integration.push({
    sample: sample_id, grade, readiness: outcome.readiness, preliminary: outcome.preliminary,
    sourceUnchanged: isDeepStrictEqual(outcome.source, complete),
    interpretationMode: interpreted.status,
    retrievalMode: result?.generation?.retrievalMode,
    generationMode: result?.generation?.mode,
    generationAttempts: result?.generation?.attempts,
    recommendationEvents,
    catalogVersion: result?.generation?.catalogVersion,
    candidateCount: observed?.professionIds.length,
    completed: Boolean(result),
    latencyMs: Math.round(performance.now() - started),
    hypotheses: describe(result),
    warnings: result?.warnings ?? [],
  });

  if (semanticVariants.length) {
    const full = ids(result);
    for (const variant of ["B0", ...semanticVariants]) {
      const masked = variant === "B0" ? complete : maskProfile(complete, variant);
      const startedVariant = performance.now();
      const events = variant === "B0" ? recommendationEvents : [];
      const tested = variant === "B0" ? outcome : await runBvbAssessment(masked, {
        municipality: "Екатеринбург", allowPreliminary: true,
        recommendationAudit: { onGeneration: ({ data, ...event }) => { events.push(event); } },
      });
      const recommendation = tested.recommendation;
      const recommendations = recommendation ? ids(recommendation) : [];
      const refs = new Set(tested.profile?.dossier.answers.map(({ ref }) => ref));
      const links = (recommendation?.hypotheses ?? []).flatMap((item) => item.evidence_refs ?? []);
      const fallback = events.find(({ status }) => status === "fallback" || status === "low_signal");
      semanticAblation.push({
        sample: sample_id, grade, variant, readiness: tested.readiness,
        retrievalMode: recommendation?.generation?.retrievalMode ?? null,
        generationMode: recommendation?.generation?.mode ?? null,
        interpretationMode: tested.interpretation?.status ?? null,
        resultCount: recommendations.length, top1: recommendations[0],
        top1Stable: full[0] && recommendations[0] ? full[0] === recommendations[0] : null,
        topKJaccard: jaccard(full, recommendations),
        validExplanationRefs: ratio(links.filter((ref) => refs.has(ref)).length, links.length),
        generationFallbackReason: fallback?.reason ?? fallback?.status ?? "",
        latencyMs: variant === "B0" ? integration.at(-1).latencyMs : Math.round(performance.now() - startedVariant),
        warnings: (recommendation?.warnings ?? []).join(" "), recommendationIds: recommendations.join(" "),
      });
    }
    csv("semantic-ablation.csv", semanticAblation);
  }

  // Keep the retrieval algorithm and generation mode identical for every ablation.
  delete process.env.LLM_EMBEDDINGS_MODEL;
  const variants = [];
  for (const name of Object.keys(masks)) {
    const masked = maskProfile(complete, name);
    const ready = prepareBvbProfile(masked, "Екатеринбург");
    const profile = ready.profile;
    const missing = new Set([...expectedMissing, ...bvbScaleGroups.filter((group) => !masks[name].includes(group))
      .flatMap((group) => readBvbScales(complete, group).map(({ ref }) => ref.slice(4)))]);
    const actualMissing = ready.missingFields ?? [];
    const actual = new Set(actualMissing);
    const truePositives = actualMissing.filter((field) => missing.has(field)).length;
    const run = await runRecommendationPipeline(profile.dossier, { retrievalOnly: true });
    const recommendationIds = ids(run);
    const references = new Set(profile.dossier.answers.map(({ ref }) => ref));
    const links = (run.hypotheses ?? []).flatMap((item) => item.evidence_refs ?? []);
    variants.push({ sample: sample_id, grade, variant: name, readiness: ready.readiness,
      completeScoreBlocks: profile.completeScoreBlocks,
      availablePdfSignals: profile.evidence.filter(({ source }) => source === "bvb_pdf").length,
      retrievalSignals: profile.dossier.answers.filter(({ usage }) => usage !== "ranking").length,
      numericPreservation: isDeepStrictEqual(ready.source, masked),
      missingPrecision: ratio(truePositives, actual.size), missingRecall: ratio(truePositives, missing.size),
      validExplanationRefs: ratio(links.filter((ref) => references.has(ref)).length, links.length),
      retrievalMode: run.generation?.retrievalMode, status: run.status,
      resultCount: recommendationIds.length, top1: recommendationIds[0], ids: recommendationIds,
    });
  }

  const full = variants[0].ids;
  for (const { ids: variant, ...row } of variants) {
    ablation.push({ ...row, top1Stable: full[0] && variant[0] ? full[0] === variant[0] : null,
      topKJaccard: jaccard(full, variant), recommendationIds: variant.join(" "),
    });
  }
}

const withOutput = interpretations.filter(({ attempts, reason }) => attempts && reason !== "gateway" && reason !== "prompt");
const schemaPass = withOutput.filter(({ reason }) => reason !== "invalid_json" && reason !== "invalid_schema");
const metric = (metric, numerator, denominator) => ({ metric, numerator, denominator, value: ratio(numerator, denominator) });
const metrics = [
  metric("golden_json_schema_pass_rate", validations.filter(({ schemaPass }) => schemaPass).length, validations.length),
  metric("model_json_schema_pass_rate", schemaPass.length, withOutput.length),
  metric("model_semantic_rule_pass_rate", schemaPass.filter(({ status }) => status === "interpreted").length, schemaPass.length),
  metric("model_evidence_reference_case_validity", schemaPass.filter(({ status }) => status === "interpreted").length, schemaPass.filter(({ reason }) => reason !== "unsupported_claim").length),
  metric("model_invalid_output_rate", withOutput.filter(({ status }) => status !== "interpreted").length, withOutput.length),
  metric("numeric_and_null_preservation_case_rate", validations.filter(({ numericAndNullPreserved }) => numericAndNullPreserved).length + ablation.filter(({ numericPreservation }) => numericPreservation).length, validations.length + ablation.length),
  metric("perfect_missing_field_precision_case_rate", ablation.filter(({ missingPrecision }) => missingPrecision === 1).length, ablation.length),
  metric("perfect_missing_field_recall_case_rate", ablation.filter(({ missingRecall }) => missingRecall === 1).length, ablation.length),
  metric("detected_unsupported_claim_case_rate", withOutput.filter(({ reason }) => reason === "unsupported_claim").length, withOutput.length),
  metric("readiness_expectation_accuracy", validations.filter(({ pendingReadiness, completedReadiness }) => pendingReadiness === "needs_clarification" && completedReadiness === "ready").length + ablation.filter(({ variant, readiness }) => (variant === "B0" ? "ready" : "limited") === readiness).length, validations.length + ablation.length),
  metric("recommendation_pipeline_completion_rate", integration.filter(({ completed }) => completed).length, integration.length),
  metric("semantic_retrieval_rate", integration.filter(({ retrievalMode }) => retrievalMode === "semantic").length, integration.length),
  metric("interpretation_llm_success_rate", interpretations.filter(({ status }) => status === "interpreted").length, interpretations.length),
  metric("recommendation_llm_success_rate", integration.filter(({ generationMode }) => generationMode === "llm").length, integration.length),
  ...[["interpretation", interpretations], ["integration", integration]].flatMap(([stage, rows]) =>
    [0.5, 0.95].map((p) => ({ metric: `${stage}_p${p * 100}_ms`, numerator: null, denominator: rows.length, value: percentile(rows, p) }))),
];

json("interpretation-output.schema.json", bvbInterpretationResponseFormat.json_schema.schema);
json("golden-validation-results.json", validations);
jsonl("interpretation-results.jsonl", interpretations);
csv("partial-profile-ablation.csv", ablation);
csv("quality-metrics.csv", metrics);
jsonl("integration-results.jsonl", integration);
json("experiment-manifest.json", {
  date: new Date().toISOString().slice(0, 10),
  baseCommit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  contract: BVB_IMPORT_CONTRACT,
  prompt: BVB_PROMPT_VERSION,
  chatModel: live ? process.env.LLM_MODEL : null, embeddingModel: live ? embeddings : null,
  inputFixture: "tests/fixtures/bvb/golden-imports.json",
  live, semanticVariants, semanticTrials: semanticAblation.length, ablationMode: "lexical + retrieval_only", ablationTrials: ablation.length,
  sha256: Object.fromEntries(["data/contracts/bvb-import-review-v2.json", `prompts/bvb-interpretation/${BVB_PROMPT_VERSION.split("@").at(-1)}.md`, "tests/fixtures/bvb/golden-imports.json",
    "tests/fixtures/bvb/profiles.ts", "data/catalog.index.json"].map((file) => [file, sha256(file)])),
});
console.log(JSON.stringify(metrics, null, 2));
