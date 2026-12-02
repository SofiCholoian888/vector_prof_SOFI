import { tierForGrade, type SofiModuleResult } from "../sofi-adapter";
import { runRecommendationPipeline, type SofiAudit } from "../sofi-pipeline";
import { clarificationRouteConstraints, clarificationSignalKinds, validateBvbClarifications, type BvbClarificationFact } from "./bvb-clarification";
import { BVB_IMPORT_CONTRACT, bvbScaleGroups, readBvbScales, validateBvbImport, type BvbImport, type BvbScaleGroup } from "./bvb-import";
import { BVB_V31_REVIEW, deriveBvbV31Readiness } from "./bvb-import-v31";
import { interpretBvbProfile, type BvbInterpretationOptions } from "./bvb-interpretation";
import type { BvbSignalKind } from "./bvb-interpretation-schema";
import type { Dossier, DossierAnswer } from "./dossier";
import { isCoveredMunicipality } from "./municipality";

export type RecommendationReadiness = "ready" | "limited" | "needs_clarification" | "not_ready";

export type BvbEvidence = { ref: string; allowedKinds: readonly BvbSignalKind[] } & (
  | { source: "bvb_pdf"; label: string; value: number; group: BvbScaleGroup; highlighted: boolean }
  | { source: "clarification"; answer: BvbClarificationFact }
);

export type PreparedBvbProfile = {
  source: BvbImport;
  readiness: Extract<RecommendationReadiness, "ready" | "limited">;
  evidence: BvbEvidence[];
  missingFields: string[];
  completeScoreBlocks: number;
  dossier: Dossier;
  clarifications: BvbClarificationFact[];
};

const unmeasured = ["riasec", "student_skill_levels", "academic_performance_and_abilities"];

export function prepareBvbProfile(input: unknown, municipality?: string, options: { useV31Review?: boolean; storedImport?: boolean } = {}) {
  const checked = validateBvbImport(input, options);
  if (!checked.valid) return { valid: false as const, readiness: "not_ready" as const, reason: "invalid_import", errors: checked.errors };

  const { source } = checked;
  const { grade, grade_provenance } = source.student_context;
  const routeMunicipality = municipality?.trim() || source.student_context.municipality?.trim() || "";
  const confirmed = grade !== null && grade_provenance !== "unknown";
  const scoreBlocks = bvbScaleGroups.map((group) => ({ group, fields: readBvbScales(source, group) }));
  const clarification = validateBvbClarifications(source.clarification_answers);
  const missingFields = [...new Set([
    ...unmeasured,
    ...source.missing_fields.filter((path) => path !== "clarification_answers" && /^[a-z][a-z0-9_.\[\]-]{0,99}$/.test(path)),
    ...scoreBlocks.flatMap(({ fields }) => fields.flatMap(({ ref, value }) => value === null ? [ref.slice(4)] : [])),
    ...(source.clarification_status === "completed" && clarification.status === "complete" ? [] : ["clarification_answers"]),
    ...(confirmed ? [] : ["student_context.grade"]),
  ])].sort();

  const complete = new Set(scoreBlocks.filter(({ fields }) => fields.every(({ value }) => value !== null)).map(({ group }) => group));
  const canInterpret = !["failed", "manual_review_required"].includes(source.extraction_status) &&
    source.assessment_type !== "unknown" && complete.size > 0;
  const v31 = options.useV31Review || options.storedImport;
  const profileReadiness = clarification.status === "invalid" ? "insufficient_data" : deriveBvbV31Readiness({
    ...source, clarification_status: clarification.status === "complete" ? source.clarification_status : "pending",
  });
  const meta = { valid: true as const, source, missingFields, profileReadiness };
  if (v31 && source.profile_readiness !== profileReadiness) {
    return { ...meta, valid: false as const, readiness: "not_ready" as const, reason: "profile_readiness_mismatch" };
  }
  if (source.extraction_status === "failed" || source.extraction_status === "manual_review_required") {
    return { ...meta, readiness: "not_ready" as const, reason: source.extraction_status };
  }
  if (!confirmed) return { ...meta, readiness: "needs_clarification" as const, reason: "grade_unconfirmed" };
  if (clarification.status === "invalid") {
    return { ...meta, readiness: "not_ready" as const, reason: "invalid_clarification", errors: clarification.errors };
  }
  if (clarification.status === "incomplete" || source.clarification_status !== "completed") {
    return { ...meta, readiness: "needs_clarification" as const, reason: "clarification_incomplete" };
  }

  if ((options.useV31Review || options.storedImport) && !canInterpret) {
    return { ...meta, readiness: "not_ready" as const, reason: "insufficient_data" };
  }
  const completeScoreBlocks = complete.size;
  const evidence: BvbEvidence[] = [];
  const answers: DossierAnswer[] = [];

  for (const { group, fields } of scoreBlocks) {
    const observed = fields.filter((field): field is typeof field & { value: number } => field.value !== null);
    const ranked = [...observed].sort((a, b) => b.value - a.value);
    const boundary = ranked[1]?.value;
    const lowest = ranked.at(-1)?.value;
    const spread = ranked.length && lowest !== undefined ? ranked[0].value - lowest : 0;
    for (const { key, label, value, ref } of observed) {
      const explicitlyRecommended = group === "environments" && source.environment_recommendation_status === "recommended" &&
        source.recommended_environments.includes(key);
      // Smaller differences than one point of the source scale are treated as a tie for retrieval only.
      const highlighted = explicitlyRecommended || (spread >= 1 && boundary !== undefined && value >= boundary && value !== lowest);
      evidence.push({ ref, source: "bvb_pdf", group, label, value, highlighted,
        allowedKinds: [group === "learning_profiles" ? "learning_preference" : "interest"] });
      if (!highlighted) continue;
      answers.push({
        ref, source: "bvb_pdf", provenance: "bvb_pdf", question: label, questionId: `${group}.${key}`,
        questionnaire: v31 ? BVB_V31_REVIEW.id : BVB_IMPORT_CONTRACT.id, selected: [label],
        signalType: group === "learning_profiles" ? "education_context" : "interest",
      });
    }
  }

  for (const fact of clarification.facts) {
    const allowedKinds = clarificationSignalKinds(fact);
    const kind = allowedKinds[0];
    if (!kind || kind === "learning_preference") continue;
    const ref = `clarification:${fact.questionId}`;
    evidence.push({ ref, source: "clarification", allowedKinds, answer: fact });
    const selected = fact.selected.filter(({ value }) => value !== "other" && value !== "none").map(({ label }) => label);
    if (fact.customText) selected.push(fact.customText);
    answers.push({
      ref, source: "agent", provenance: "clarification", question: fact.questionId, questionId: fact.questionId,
      questionnaire: "agent_clarification", selected, signalType: kind,
      ...(kind === "work_preference" || kind === "experience" ? { usage: "ranking" as const } : {}),
    });
  }

  if (!evidence.length) return { ...meta, readiness: "not_ready" as const, reason: "insufficient_evidence" };

  const querySignals = answers.filter(({ usage }) => usage !== "ranking").length;
  // Keep reduced inputs research-only while minimum sufficiency is being agreed.
  const readiness = (v31 ? profileReadiness === "ready"
    : source.extraction_status === "parsed" && completeScoreBlocks === 3 && querySignals >= 2) ? "ready" : "limited";
  const warnings = [...(clarification.ignoredText ? ["untrusted_clarification_text_ignored"] : []),
    ...(readiness === "limited" ? [v31 ? "limited_profile" : "preliminary_bvb_profile"] : [])];
  const dossier: Dossier = {
    student: { tier: tierForGrade(grade), grade, municipality: routeMunicipality, in_region: isCoveredMunicipality(routeMunicipality) },
    answers, constraints: clarificationRouteConstraints(clarification.facts), emptyShare: 0, warnings, origin: "bvb_pdf",
  };
  const profile: PreparedBvbProfile = {
    source, readiness, evidence, missingFields, completeScoreBlocks, dossier, clarifications: clarification.facts,
  };
  return { ...meta, readiness, profile };
}

export async function runBvbAssessment(input: unknown, options: BvbInterpretationOptions & {
  municipality?: string;
  recommendationAudit?: SofiAudit;
  allowPreliminary?: boolean;
  useV31Review?: boolean;
} = {}) {
  const prepared = prepareBvbProfile(input, options.municipality, options);
  if (!("profile" in prepared) || !prepared.profile) return { ...prepared, recommendation: null, interpretation: null };
  const { profile } = prepared;
  const interpretation = await interpretBvbProfile(profile, options);
  const recommendation = profile.readiness === "ready" || options.allowPreliminary === true
    ? await runRecommendationPipeline(profile.dossier, options.recommendationAudit,
      interpretation.status === "interpreted" ? interpretation.interpretation.profileSummary : undefined)
    : null;
  const preliminary = profile.readiness === "limited";
  return { ...prepared, interpretation,
    recommendation: preliminary && recommendation ? limitBvbHypotheses(recommendation) : recommendation, preliminary };
}

export function limitBvbHypotheses(result: SofiModuleResult): SofiModuleResult {
  return {
    ...result,
    hypotheses: result.hypotheses?.map((hypothesis) =>
      (hypothesis.match_strength ?? hypothesis.matchStrength) === "strong"
        ? { ...hypothesis, match_strength: "moderate", ...(hypothesis.matchStrength && { matchStrength: "moderate" }) }
        : hypothesis),
    warnings: [...new Set([...(result.warnings ?? []), "limited_profile"])],
    disclaimer: "Часть данных отчёта отсутствует. Гипотезы предварительные и опираются на доступные ответы.",
  };
}
