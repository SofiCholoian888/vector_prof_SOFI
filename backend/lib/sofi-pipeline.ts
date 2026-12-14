import agePolicy from "@/config/age_policy.json" with { type: "json" };
import llmConfig from "@/config/llm.config.json" with { type: "json" };
import ragConfig from "@/config/rag.config.json" with { type: "json" };
import validationPatterns from "@/config/validation_patterns.json" with { type: "json" };
import promptManifest from "@/prompts/manifest.json" with { type: "json" };
import { estimateAgeFromGrade, isTrialEligibleForGrade } from "@/lib/ai/age";
import { readChatGateway } from "@/lib/ai/gateway-env";
import { getFromCache, makeCacheKey, setCache, shouldCachePipelineResult } from "@/lib/ai/cache";
import { type NormalizedCatalog, type NormalizedProfession } from "@/lib/ai/catalog";
import { buildDossier, careerAnswers, retrievalAnswers, type Dossier } from "@/lib/ai/dossier";
import { fitsBvbRoute } from "@/lib/ai/bvb-route-policy";
import { interpretBvbProfile } from "@/lib/ai/bvb-interpretation";
import type { PreparedBvbProfile } from "@/lib/ai/bvb-profile-adapter";
import { diagnosticRequestId, recommendationLogger, syntheticProfileId } from "@/lib/ai/recommendation-log";
import { buildFallbackResponse, groundedRefs } from "@/lib/ai/fallback";
import { buildElementaryTargets } from "@/lib/ai/elementary";
import { EmbeddingQueryConfigError, embeddingQueryVersion, readEmbeddingQueryMode } from "@/lib/ai/embedding-query";
import { AiConfigError, assertNoMockEmbeddingsInProduction } from "@/lib/ai/runtime-guards";
import { generateValidatedResponse } from "@/lib/ai/generate";
import { classifyFallback, createGenerationCounters, safeRetrievalCodes, safeValidationReasons, type FallbackReason } from "@/lib/ai/generation-diagnostics";
import { OpenAICompatibleClient } from "@/lib/ai/llm/openaiCompatible";
import { postprocess, type PostprocessContext } from "@/lib/ai/postprocess";
import { buildPrompt } from "@/lib/ai/prompts";
import { retrieve, type RetrievalResult } from "@/lib/ai/retrieval";
import { loadRuntimeCatalog } from "@/lib/runtime-catalog";
import { extractDigitWhitelist, type ValidationContext } from "@/lib/ai/validate";

import type { LLMClient } from "./ai/llm/client";
import type { AgeTier, PreparedSofiInput, SofiModuleResult } from "./sofi-adapter.ts";

export type SofiPipelineInput = {
  requestId?: string;
  prepared: PreparedSofiInput;
  bvbProfile?: PreparedBvbProfile;
  professions: Array<{ id: string; graphProfessionId: string | null }>;
};

function buildCandidates(
  catalog: NormalizedCatalog,
  grade: number,
  tier: AgeTier
): Record<string, NormalizedProfession> {
  const institutionIds = new Set(catalog.organizations
    .filter(({ org_type }) => /^(вуз|колледж)$/iu.test(org_type?.trim() ?? ""))
    .map(({ organization_id }) => organization_id));
  return Object.fromEntries(
    catalog.professions.map((profession) => {
      const trials = profession.trials.filter((trial) =>
        isTrialEligibleForGrade(trial, grade) && (tier !== "6-8" ||
          !institutionIds.has(String(trial.organization_id ?? trial.organization?.organization_id ?? "")))
      );
      return [
        profession.profession_id,
        {
          ...profession,
          trials,
          trial_ids: trials.map((trial) => trial.trial_id),
        },
      ];
    })
  );
}

function emptyRetrieval(reason: string) {
  return {
    industryIds: [] as string[],
    professionIds: [] as string[],
    evidence: {} as Record<string, string[]>,
    professionScores: {} as Record<string, number>,
    professionRawScores: {} as Record<string, number>,
    professionSources: {} as Record<string, string[]>,
    industryScores: {} as Record<string, number>,
    coverageGap: true,
    uncoveredAnswerRefs: [] as string[],
    mode: "lexical" as const,
    embeddingDurationMs: null,
    warnings: [reason],
  };
}

function isSofiResult(value: unknown): value is SofiModuleResult {
  return Boolean(
    value &&
      typeof value === "object" &&
      "summary" in value &&
      "generation" in value
  );
}

export type SofiAudit = {
  onRetrieval?: (retrieval: RetrievalResult) => void;
  onGeneration?: (event: Record<string, unknown>) => void;
  retrievalOnly?: boolean;
  diversification?: PostprocessContext["auditDiversification"];
  client?: LLMClient;
  maxTokens?: number;
  candidateLimit?: number;
};

export async function runSofiPipeline(
  input: SofiPipelineInput,
  audit?: SofiAudit
): Promise<SofiModuleResult> {
  const { prepared, bvbProfile } = input;
  if (bvbProfile) {
    const interpretation = await interpretBvbProfile(bvbProfile, { client: audit?.client });
    return runRecommendationPipeline(bvbProfile.dossier, audit,
      interpretation.status === "interpreted" ? interpretation.interpretation.profileSummary : undefined, input.requestId);
  }
  return runRecommendationPipeline(buildDossier(prepared.rawAnswers, prepared.student), audit, undefined, input.requestId, syntheticProfileId(prepared));
}

export async function runRecommendationPipeline(dossier: Dossier, audit?: SofiAudit, profileInterpretation?: string, requestId?: string, syntheticId?: number): Promise<SofiModuleResult> {
  assertNoMockEmbeddingsInProduction();
  const pipelineStartedAt=Date.now();
  const counters=createGenerationCounters();
  let fallbackReason:FallbackReason|null=null;
  let promptCandidates=0;
  let validatedHypotheses:number|null=null;
  const { grade, tier, municipality = "" } = dossier.student;
  const external = dossier.origin === "bvb_pdf";
  const signalAnswers = careerAnswers(dossier);
  const searchSignals = retrievalAnswers(dossier);
  const sufficientSearchSignals = searchSignals.length >= agePolicy.min_signal_answers;
  const catalog = loadRuntimeCatalog().catalog;
  if (catalog.schema_version !== "hybrid_v2") {
    throw new Error(`Ожидалась схема каталога hybrid_v2, получена ${catalog.schema_version}`);
  }

  const candidates = buildCandidates(catalog, grade, tier);
  if (external) {
    for (const candidate of Object.values(candidates)) {
      candidate.trials = candidate.trials.filter((trial) => fitsBvbRoute(trial, dossier.constraints, municipality));
      candidate.trial_ids = candidate.trials.map(({ trial_id }) => trial_id);
      candidate.programs = candidate.programs.filter((program) => fitsBvbRoute(program, dossier.constraints, municipality));
      candidate.program_ids = candidate.programs.map(({ program_id }) => program_id);
    }
  }
  const elementary = tier === "1-5" ? buildElementaryTargets(dossier, catalog) : null;
  const elementaryActivityIds = new Set(elementary?.targets.flatMap(target=>target.activity_ids) ?? []);
  const industriesMap = Object.fromEntries(
    catalog.industries.map((industry) => [industry.slug, industry.name])
  );
  const answersMap = Object.fromEntries(
    dossier.answers.map((answer) => [
      answer.ref,
      {
        question: answer.question,
        questionId: answer.questionId,
        questionnaire: answer.questionnaire,
        selected: answer.selected,
      },
    ])
  );

  let retrieval: RetrievalResult;
  try {
    retrieval = await retrieve(dossier, {
      deadlineAt: Date.now() + ragConfig.embedding_timeout_ms,
    });
  } catch (error) {
    // Ошибка конфигурации не должна превращаться в тихую деградацию поиска.
    if (error instanceof EmbeddingQueryConfigError || error instanceof AiConfigError) throw error;
    console.warn(
      "[AI] Подбор по каталогу не выполнен; включён retrieval-only fallback.",
      { code: "retrieval_failed" }
    );
    retrieval = emptyRetrieval("retrieval_failed");
  }

  audit?.onRetrieval?.(retrieval);
  const catalogVersion = catalog.version;
  const promptVersion = promptManifest[tier].prompt;
  const configVersion =
    `${agePolicy.version}+rag-${ragConfig.version}+llm-${llmConfig.version}` +
    `+validation-${validationPatterns.version}` +
    // Разные режимы инструкции не должны переиспользовать кэш друг друга.
    `+emb-${embeddingQueryVersion(readEmbeddingQueryMode())}`;
  const cacheKey = makeCacheKey(
    [dossier, { ...retrieval, embeddingDurationMs: undefined }, readChatGateway(process.env)?.model, profileInterpretation],
    promptVersion,
    catalogVersion,
    configVersion
  );
  const cached = getFromCache(cacheKey);
  if (!audit && isSofiResult(cached) && (tier === "1-5" || (cached.hypotheses?.length ?? 0) > 0)) {
    const diagnostics=cached.generation?.diagnostics;
    return diagnostics && cached.generation ? {...cached, generation:{...cached.generation, diagnostics:{...diagnostics,cacheHit:true,requests:0,responses:0,validationErrors:0,lastRequestError:null,reportedTokens:null,usageComplete:false,reportedCostUsd:null,costComplete:false,embeddingDurationMs:retrieval.embeddingDurationMs??null,pipelineDurationMs:Date.now()-pipelineStartedAt}}} : cached;
  }

  const postprocessContext: PostprocessContext = {
    tier,
    auditDiversification: audit?.diversification,
    dossierRefs: new Set(signalAnswers.map((answer) => answer.ref)),
    answersMap,
    candidatesMap: candidates,
    industriesMap,
    industryIds: new Set(Object.keys(industriesMap)),
    retrievedIndustryIds: new Set(retrieval.industryIds),
    retrievalScores: retrieval.professionScores,
    retrievalRawScores: retrieval.professionRawScores,
    emptyShare: dossier.emptyShare,
    coverageGap: retrieval.coverageGap,
    inRegion: dossier.student.in_region,
    catalogVersion,
  };

  const supportedCandidateIds = new Set(retrieval.professionIds.filter(id =>
    groundedRefs(id, retrieval, postprocessContext).length > 0));
  const fallback = () => buildFallbackResponse({ dossier, retrieval, ctx: postprocessContext, catalogVersion });
  let result: SofiModuleResult;
  let mode: "llm" | "retrieval_only" = "llm";
  let attempts = 0;
  const juniorWhy = new Map<string, string>();

  if (audit?.retrievalOnly || !sufficientSearchSignals) {
    audit?.onGeneration?.({ status: !sufficientSearchSignals ? "low_signal" : "retrieval_only_requested" });
    mode = "retrieval_only";
    fallbackReason=!sufficientSearchSignals ? "low_signal" : "requested";
    result = await fallback();
  } else {
    try {
      const fullCatalog = catalog.professions.length <= ragConfig.full_catalog_threshold;
      const candidateIds = elementary ? [] : fullCatalog
        ? catalog.professions.map((profession) => profession.profession_id)
        : retrieval.professionIds.slice(0, audit?.candidateLimit ?? llmConfig.candidate_limit);
      const industryCandidateIds = elementary
        ? elementary.targets.map((target) => target.industry_id)
        : fullCatalog
        ? Object.keys(industriesMap)
        : [...new Set([
            ...retrieval.industryIds.slice(0, ragConfig.top_k_industries),
            ...candidateIds.map((id) => candidates[id].industry_id),
          ])];
      const candidateSet = new Set(tier === "1-5" ? [] : candidateIds);
      const tierCandidates = tier === "1-5"
        ? []
        : candidateIds.flatMap((id) => {
            const candidate = candidates[id];
            if (!candidate) return [];
            return [{
              profession_id: candidate.profession_id,
              industry_id: candidate.industry_id,
              name: candidate.name,
              description: tier === "6-8"
                ? candidate.description_5_8
                : candidate.description_9_11,
              key_skills: candidate.key_skills,
              evidence_refs: (retrieval.evidence[id] ?? []).filter((ref) => postprocessContext.dossierRefs.has(ref)),
              trials: (external ? [] : candidate.trials.slice(0, 2)).map((trial) => ({
                trial_id: trial.trial_id,
                title: trial.title,
                trial_type: trial.trial_type,
                fit_level: trial.fit_level,
              })),
              programs: !external && tier === "9-11" ? candidate.programs.slice(0, 2).map((program) => ({
                program_id: program.program_id, title: program.name, fit_level: program.fit_level,
              })) : [],
            }];
          });
      promptCandidates=tierCandidates.length;
      const supportingRefs = new Set(tierCandidates.flatMap((candidate) => candidate.evidence_refs));
      const promptAnswers = elementary
        ? signalAnswers
        : signalAnswers.filter((answer) => supportingRefs.has(answer.ref) || answer.signalType === "interest" || answer.usage === "ranking");
      const juniorActivities = tier === "1-5"
        ? catalog.trials.filter((trial) => elementaryActivityIds.has(trial.trial_id) && isTrialEligibleForGrade({ ...trial, trial_type: trial.trial_type ?? null }, grade))
        : [];
      const activityOptions = tier === "1-5" ? juniorActivities : [];
      const validationContext: ValidationContext = {
        tier,
        catalogProfessionIds: new Set(Object.keys(candidates)),
        candidateProfessionIds: candidateSet,
        supportedCandidateIds,
        industryIds: new Set(industryCandidateIds),
        ...(elementary ? { industryEvidenceRefs: Object.fromEntries(elementary.targets.map(target => [target.industry_id, new Set(target.evidence_refs)])) } : {}),
        answerRefs: new Set(promptAnswers.map((answer) => answer.ref)),
        activityTypes: new Set(activityOptions.map((trial) => trial.trial_id)),
        candidateEvidenceRefs: Object.fromEntries(tierCandidates.map((p) => [p.profession_id, new Set(p.evidence_refs)])),

        professionIndustryById: Object.fromEntries(
          catalog.professions.map((profession) => [
            profession.profession_id,
            profession.industry_id,
          ])
        ),
        candidateTrialIds: Object.fromEntries(
          tierCandidates.map((p) => [p.profession_id, new Set(p.trials.map((trial) => trial.trial_id))])
        ),
        candidateProgramIds: Object.fromEntries(
          tierCandidates.map((p) => [p.profession_id, new Set(p.programs.map((program) => program.program_id))])
        ),
        candidateTrialFitLevels: Object.fromEntries(
          [...candidateSet].map((id) => [
            id,
            Object.fromEntries(
              (candidates[id]?.trials ?? []).map((trial) => [
                trial.trial_id,
                trial.fit_level ?? null,
              ])
            ),
          ])
        ),
        candidateProgramFitLevels: Object.fromEntries(
          [...candidateSet].map((id) => [
            id,
            Object.fromEntries(
              (candidates[id]?.programs ?? []).map((program) => [
                program.program_id,
                program.fit_level ?? null,
              ])
            ),
          ])
        ),
        candidateDescriptions: Object.fromEntries(tierCandidates.map(({ profession_id, description, key_skills }) =>
          [profession_id, [description, ...key_skills].join(" ")])),
        digitWhitelist: extractDigitWhitelist(tierCandidates),
        ...(external && { selfReportOnly: true }),
      };
      const logId = diagnosticRequestId(requestId);
      const generated = await generateValidatedResponse(
        audit?.client ?? new OpenAICompatibleClient(),
        [
          { role: "system", content: (await buildPrompt(tier)) + (external
            ? "\nПрофиль из БвБ. Используй интерпретацию профиля, стиль работы и самоотчёт об опыте как контекст. Доказательства бери из переданных исходных сигналов. Сошлись хотя бы на одном поисковом доказательстве самой профессии. Говори о том, что ученику интересно или что он пробовал, и не утверждай, что он уже умеет это делать. Оставь trial_ids и program_ids пустыми. Маршрут подбирает отдельный этап."
            : "") + (dossier.warnings.includes("limited_profile")
              ? "\nДанные отчёта неполны. Отметь предварительный характер гипотез и не используй match_strength strong."
              : "") },
          {
            role: "user",
            content: JSON.stringify({
              student: {
                tier,
                grade,
                in_region: dossier.student.in_region,
                estimated_age: estimateAgeFromGrade(grade),
              },
              answers: promptAnswers.map(({ ref, signalType, selected, provenance, usage }) => ({
                ref, signal_type: signalType, selected,
                ...(external && { provenance, usage: usage ?? "retrieval" }),
              })),
              ...(profileInterpretation && { profile_interpretation: profileInterpretation }),
              constraints: external ? {} : dossier.constraints,
              industries: industryCandidateIds.map((industryId) => ({
                industry_id: industryId,
                name: industriesMap[industryId] ?? industryId,
                hit_strength: retrieval.industryScores[industryId] ?? 0,
                ...(elementary ? { evidence_refs: elementary.targets.find(target => target.industry_id === industryId)?.evidence_refs ?? [] } : {}),
              })),
              candidates: tierCandidates,
              ...(!elementary && supportedCandidateIds.size > 0 && {
                evidence_check: {
                  signal_answers: searchSignals.length,
                  supported_candidates: candidateIds.filter(id => supportedCandidateIds.has(id)),
                  instruction: "Достаточно ответов для анализа. Проверь связь интересов с задачами этих профессий. При наличии подтверждений верни status ok и до пяти разных обоснованных гипотез. Не используй слова склонность и способности.",
                },
              }),
              activity_link_contract: tier === "1-5" ? "activity_ids must contain only supplied activity_id values; no activity_links field" : "activity_links[].type must be an activity_id from activity_types; use only supplied evidence refs",
              activity_types: activityOptions.map((trial) => ({
                activity_id: trial.trial_id,
                title: trial.title,
                description: tier === "1-5" ? trial.description_1_4 : tier === "6-8" ? trial.description_5_8 : trial.description_9_11,
                format: trial.format,
                municipality: trial.municipality,
                cost: trial.cost,
              })),
            }),
          },
        ],
        validationContext,
        Date.now() + llmConfig.total_deadline_ms,
        (event) => {
          if (typeof event.attempt === "number") attempts = event.attempt;
          counters.observe(event);
          if(event.status==="response" && Array.isArray(event.errors) && event.errors.length) {
            const finish=typeof event.finishReason==="string" && ["stop","length","content_filter","tool_calls"].includes(event.finishReason)?event.finishReason:"other";
            console.warn("[AI] validation diagnostics", {request_id:logId,tier,attempt:event.attempt,finish,rawHypotheses:typeof event.rawHypothesisCount==="number"?event.rawHypothesisCount:null,reasonCodes:safeValidationReasons(event.errors)});
          }
          audit?.onGeneration?.(event);
        },
        audit?.maxTokens,
        recommendationLogger(promptVersion, logId, syntheticId)
      );
      attempts = generated.attempts;
      const { data, warnings: validationWarnings } = generated.validation;
      validatedHypotheses = "hypotheses" in data ? data.hypotheses.length : null;
      audit?.onGeneration?.({ status: "validated", data, warnings: validationWarnings });

      if (tier === "1-5" && "interest_tags" in data) {
        for (const tag of data.interest_tags) {
          const target = elementary?.targets.find((item) => item.industry_id === tag.industry_id);
          if (tag.why.trim() && target && tag.evidence_refs.every((ref) => target.evidence_refs.includes(ref))) {
            juniorWhy.set(tag.industry_id, tag.why);
          }
        }
        result = {
          status: data.interest_tags.length === 0 && data.status === "ok"
            ? "no_match"
            : data.status,
          summary: data.summary,
          industries: [],
          interest_tags: data.interest_tags,
          activity_ids: data.activity_ids,
          hypotheses: [],
          next_step: data.next_step,
          warnings: [...new Set([
            ...dossier.warnings,
            ...retrieval.warnings,
            ...data.warnings,
          ])],
          disclaimer: "Это предварительная подсказка, а не диагностика.",
        };
      } else if ("hypotheses" in data && "industries" in data) {
        const supported = data.hypotheses.filter((hypothesis) => hypothesis.match_strength !== "weak");
        const routed = external ? supported.map((hypothesis) => {
          const candidate = candidates[hypothesis.profession_id];
          return {
            ...hypothesis,
            trial_ids: candidate.trial_ids.slice(0, 2),
            ...(tier === "9-11" ? { program_ids: candidate.program_ids.slice(0, 2) } : {}),
          };
        }) : supported;
        const processed = await postprocess(routed, postprocessContext);
        const nextStep = "path_note" in data
          ? `${data.path_note} ${data.next_step}`.trim()
          : data.next_step;
        result = {
          status: processed.hypotheses.length === 0 && data.status === "ok"
            ? "no_match"
            : data.status,
          summary: data.summary,
          industries: data.industries.map((industry) => ({
            industryId: industry.industry_id,
            name: industriesMap[industry.industry_id] ?? industry.industry_id,
            why: industry.why,
          })),
          interest_tags: [],
          hypotheses: processed.hypotheses,
          next_step: nextStep,
          warnings: [...new Set([
            ...dossier.warnings,
            ...retrieval.warnings,
            ...data.warnings,
            ...validationWarnings,
            ...processed.warnings,
            ...(supported.length < data.hypotheses.length ? ["weak_hypotheses_omitted"] : []),
            ...(retrieval.coverageGap ? ["coverage_gap"] : []),
          ])],
          disclaimer: "Это предварительная подсказка, а не диагностика.",
        };
      } else {
        throw new Error("Ответ LLM не соответствует возрастной схеме");
      }
    } catch (error) {
      mode = "retrieval_only";
      fallbackReason=classifyFallback(error);
      audit?.onGeneration?.({ status: "fallback", reason: error instanceof Error ? error.message : "unknown" });
      console.warn(
        "[AI] Генерация не прошла; включён retrieval-only fallback.",
        { code: fallbackReason }
      );
      result = await fallback();
    }
  }

  if (!elementary && mode === "llm") {
    const selected = result.hypotheses ?? [];
    const target = agePolicy.tiers.find(policy => policy.id === tier)!.max_items;
    if (!selected.length) {
      mode = "retrieval_only";
      fallbackReason = "empty_hypotheses";
      result = await fallback();
    } else if (selected.length < target && supportedCandidateIds.size) {
      // Preserve valid model explanations. Only append eligible, independently
      // ranked catalog results, never duplicate a profession or fabricate an ID.
      const reserve = await fallback();
      const seen = new Set(selected.map(item => item.profession_id));
      const extra = reserve.hypotheses.filter(item => !seen.has(item.profession_id))
        .slice(0, target - selected.length);
      if (extra.length) {
        const combined = [...selected, ...extra.map((item, index) => ({ ...item, rank: selected.length + index + 1 }))];
        result.hypotheses = combined;
        result.warnings = [...(result.warnings ?? []).filter(code =>
          code !== "insufficient_profession_hypotheses" || combined.length < target
        ), "catalog_supplemented"];
      }
    }
  }

  // Preserve the ZIP elementary.ts evidence threshold and explicit trial mappings.
  // The LLM writes age-friendly explanations, not the final catalog ID selection.
  if (elementary && signalAnswers.length >= agePolicy.min_signal_answers) {

    const mappedTags = elementary.targets.map(target=>({
      industry_id:target.industry_id,
      tag:target.tag,
      why: juniorWhy.get(target.industry_id) || "Это направление связано с твоими ответами.",
      evidence_refs:target.evidence_refs
    }));
    const selectedIds = [...new Set(elementary.targets.flatMap(target=>target.activity_ids))].slice(0,3);
    result.interest_tags = mappedTags;
    result.activity_ids = selectedIds;
    result.warnings = [...new Set([...(result.warnings ?? []),...elementary.warnings])];
    if (!mappedTags.length) result.status = "no_match";
    else if (result.status === "low_signal" || result.status === "no_match") {
      result.status = mode === "llm" ? "ok" : "fallback";
      result.next_step = "Выбери занятие и обсуди его со взрослым.";
    }
  }
  if (external && dossier.constraints.needs_helper === true && result.hypotheses?.length) {
    result.next_step = [result.next_step, "Попроси взрослого помочь выбрать занятие или записаться."].filter(Boolean).join(" ");
  }
  result.generation = {
    retrievalMode: retrieval.mode,
    mode,
    tier,
    promptVersion: mode === "llm" ? promptVersion : result.generation?.promptVersion ?? null,
    catalogVersion,
    configVersion,
    attempts,
    diagnostics: {
      cacheHit:false,fallbackReason,signalAnswers:signalAnswers.length,
      retrievalCandidates:retrieval.professionIds.length,promptCandidates,validatedHypotheses,
      finalHypotheses:result.hypotheses?.length??0,finalActivities:result.activity_ids?.length??0,
      retrievalWarnings:safeRetrievalCodes(retrieval.warnings),embeddingDurationMs:retrieval.embeddingDurationMs??null,
      pipelineDurationMs:Date.now()-pipelineStartedAt,...counters.summary(),
    },
  };
  // Do not cache degraded retrieval-only responses: a transient gateway outage
  // must not keep masking a recovered LLM or semantic retrieval service.
  if (!audit && shouldCachePipelineResult({ generationMode: mode, retrievalMode: retrieval.mode, warnings: result.warnings, hasContent: tier === "1-5" || !!result.hypotheses?.length })) {
    setCache(cacheKey, result);
  }
  return result;
}
