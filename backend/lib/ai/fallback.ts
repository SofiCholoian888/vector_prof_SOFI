import agePolicy from "@/config/age_policy.json" with { type: "json" };
import { retrievalAnswers, type Dossier } from "./dossier";
import { evidenceReason, postprocess, type PostprocessContext } from "./postprocess";
import type { RetrievalResult } from "./retrieval";

export interface FallbackOptions {
  dossier: Dossier;
  retrieval: RetrievalResult;
  ctx: PostprocessContext;
  catalogVersion?: string;
}

function firstEvidence(refs: string[], ctx: PostprocessContext) {
  return refs.map((ref) => ctx.answersMap[ref]).find(Boolean);
}

// Only independent answers or an explicit interest can justify catalog supplementation.
// Repeated hits from the same generic query do not constitute a second signal.
export function groundedRefs(id: string, retrieval: RetrievalResult, ctx: PostprocessContext): string[] {
  const candidate = ctx.candidatesMap[id];
  if (!candidate || !ctx.industryIds.has(candidate.industry_id)) return [];
  const refs = [...new Set(retrieval.evidence[id] ?? [])].filter(ref =>
    ctx.dossierRefs.has(ref) && ctx.answersMap[ref]?.selected.some(value => value.trim())
  );
  const questions = new Set(refs.map(ref => ctx.answersMap[ref].questionId || ref));
  const directInterest = retrieval.professionEvidence?.[id]?.some(({ answerRef, queryGroup }) =>
    queryGroup === "direction" && refs.includes(answerRef));
  return questions.size >= 2 || directInterest ? refs : [];
}

export async function buildFallbackResponse(opts: FallbackOptions) {
  const { dossier, retrieval, ctx } = opts;
  const warnings = new Set(dossier.warnings);
  retrieval.warnings.forEach((warning) => warnings.add(warning));
  warnings.add("llm_fallback_used");
  const retrievalUnavailable = retrieval.warnings.includes("retrieval_failed");
  if (retrievalUnavailable) warnings.add("retrieval_unavailable");
  if (retrieval.coverageGap || ctx.coverageGap) warnings.add("coverage_gap");

  if (retrievalAnswers(dossier).length < agePolicy.min_signal_answers) {
    return {
      status: "low_signal",
      generation: {
        mode: "retrieval_only" as const,
        tier: dossier.student.tier,
        promptVersion: null,
        catalogVersion: opts.catalogVersion ?? null,
        attempts: 0,
      },
      summary: "Пока мало ответов для рекомендаций. Ответь ещё на несколько вопросов.",
      industries: [],
      interest_tags: [],
      activity_ids: [],
      hypotheses: [],
      next_step: "Продолжи анкету, чтобы собрать больше подсказок.",
      warnings: [...warnings],
      disclaimer: "Это предварительная подсказка, а не диагностика.",
    };
  }

  if (dossier.student.tier === "1-5") {
    const interestTags = retrieval.industryIds.slice(0, 3).flatMap((industryId) => {
      const refs = retrieval.evidence[industryId] ?? [];
      const answer = firstEvidence(refs, ctx);
      if (!answer) return [];
      return [{
        industry_id: industryId,
        tag: ctx.industriesMap?.[industryId] ?? industryId,
        why: "Это направление связано с твоими ответами.",
        evidence_refs: refs,
      }];
    });

    return {
      status: interestTags.length || retrievalUnavailable ? "fallback" : "no_match",
      generation: {
        mode: "retrieval_only" as const,
        tier: dossier.student.tier,
        promptVersion: null,
        catalogVersion: opts.catalogVersion ?? null,
        attempts: 0,
      },
      summary: interestTags.length
        ? "Вот направления, которые можно исследовать."
        : retrievalUnavailable
          ? "Сейчас не удалось получить данные для подбора. Это техническая проблема, а не оценка твоих интересов."
          : "Пока не нашли близкое направление. Давай попробуем что-то новое.",
      industries: [],
      interest_tags: interestTags,
      activity_ids: [],
      hypotheses: [],
      next_step: "Обсуди с взрослым, что из этого хочется попробовать.",
      warnings: [...warnings],
      disclaimer: "Это предварительная подсказка, а не диагностика.",
    };
  }

  const rawHypotheses = retrieval.professionIds.flatMap((professionId) => {
    const candidate = ctx.candidatesMap[professionId];
    const refs = groundedRefs(professionId, retrieval, ctx);
    if (!refs.length) return [];

    return [{
      profession_id: professionId,
      industry_id: candidate.industry_id,
      why: "Эта профессия связана с твоими ответами.",
      evidence_refs: refs,
      activity_links: [],
      // Similarity points to an avenue to explore. It cannot validate a
      // student's fit or distinguish a broad interest from a specific intent.
      match_strength: "weak" as const,
      what_to_try: "Посмотри, чем занимаются в этой профессии, и выбери небольшую пробу.",
      trial_ids: (candidate.trial_ids ?? []).map((item: unknown) =>
        typeof item === "string" ? item : (item as { trial_id?: string })?.trial_id
      ).filter((item: unknown): item is string => typeof item === "string"),
      ...(dossier.student.tier === "9-11"
        ? {
            program_ids: candidate.program_ids ?? [],
            watch_out: "Проверь, подходит ли тебе повседневная работа в этой сфере.",
          }
        : {}),
    }];
  });

  const { hypotheses, warnings: postprocessWarnings } = await postprocess(rawHypotheses, {
    ...ctx,
    coverageGap: ctx.coverageGap || retrieval.coverageGap,
    retrievalScores: retrieval.professionScores,
    retrievalRawScores: retrieval.professionRawScores,
  });
  postprocessWarnings.forEach((warning) => warnings.add(warning));
  // Explain the pick with the answers that produced it, not with a placeholder.
  hypotheses.forEach((hypothesis) => {
    hypothesis.why = evidenceReason(hypothesis) || hypothesis.why;
  });

  return {
    status: hypotheses.length || retrievalUnavailable ? "fallback" : "no_match",
    generation: {
      mode: "retrieval_only" as const,
      tier: dossier.student.tier,
      promptVersion: null,
      catalogVersion: opts.catalogVersion ?? null,
      attempts: 0,
    },
    summary: hypotheses.length
      ? "Подсказки собраны по ответам и данным каталога."
      : retrievalUnavailable
        ? "Сервис временно не смог подобрать профессии. Это не означает, что подходящих вариантов нет."
        : "Пока не нашли близкие варианты в каталоге.",
    industries: retrieval.industryIds.slice(0, 3).map((id) => ({
      industryId: id,
      name: ctx.industriesMap?.[id] ?? id,
      why: "Это направление отмечено среди результатов подбора.",
    })),
    interest_tags: [],
    activity_ids: [],
    hypotheses,
    next_step: hypotheses.length
      ? "Выбери один вариант и узнай о нём больше."
      : retrievalUnavailable
        ? "Повтори получение рекомендаций позже — ответы можно сохранить."
        : "Попробуй ответить на уточняющие вопросы или вернуться позже.",
    warnings: [...warnings],
    disclaimer: "Это предварительная подсказка, а не диагностика.",
  };
}
