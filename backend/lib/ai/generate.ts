import llmConfig from "@/config/llm.config.json" with { type: "json" };
import agePolicy from "@/config/age_policy.json" with { type: "json" };
import validationPatterns from "@/config/validation_patterns.json" with { type: "json" };
import type { ChatMessage, LLMClient } from "./llm/client";
import { extractJson, type ValidationContext, type ValidationResult, validateResponse } from "./validate";
import { getRecommendationResponseFormat } from "./output-json-schema";
import { softSanitizeResponse } from "./soft-sanitize";

export interface GenerationCall {
  responseText: string;
  latencyMs: number;
  usage?: unknown;
  providerCostUsd?: number;
}

// Optional links are rendered from the catalog. Drop links the model attached
// to the wrong profession before checking the substantive recommendation.
function cleanOptionalLinks(raw: string, context: ValidationContext): string {
  let data;
  try {
    data = JSON.parse(extractJson(raw));
  } catch {
    return raw;
  }
  if (!Array.isArray(data?.hypotheses)) return raw;
  for (const item of data.hypotheses) {
    if (!item || typeof item.profession_id !== "string") continue;
    const trials = context.candidateTrialIds?.[item.profession_id];
    const programs = context.candidateProgramIds?.[item.profession_id];
    if (trials && Array.isArray(item.trial_ids)) {
      item.trial_ids = item.trial_ids.filter((id: unknown) => typeof id === "string" && trials.has(id));
    }
    if (programs && Array.isArray(item.program_ids)) {
      item.program_ids = item.program_ids.filter((id: unknown) => typeof id === "string" && programs.has(id));
    }
    if (context.activityTypes && Array.isArray(item.activity_links)) {
      item.activity_links = item.activity_links.filter((link: { type?: string; evidence_refs?: string[] } | null) =>
        link?.type && context.activityTypes?.has(link.type) &&
        Array.isArray(link.evidence_refs) && link.evidence_refs.length > 0 &&
        link.evidence_refs.every((ref) => context.answerRefs.has(ref))
      );
    }
  }
  return JSON.stringify(data);
}

function dropInvalidOptionalSections(raw: string, errors: string[]): string {
  const invalidIndustries = new Set<number>();
  for (const error of errors) {
    const match = /^(?:industries\[(\d+)\]|industries\.(\d+))[.:]/.exec(error);
    if (match) invalidIndustries.add(Number(match[1] ?? match[2]));
  }
  const invalidPathNote = errors.some((error) => error.startsWith("path_note:"));
  if (!invalidPathNote && !invalidIndustries.size) return raw;
  const data = JSON.parse(extractJson(raw));
  if (invalidPathNote && typeof data.path_note === "string") data.path_note = "";
  if (invalidIndustries.size && Array.isArray(data.industries)) {
    data.industries = data.industries.filter((_: unknown, index: number) => !invalidIndustries.has(index));
  }
  return JSON.stringify(data);
}

function elementaryCorrectionContract(context: ValidationContext) {
  const policy = agePolicy.tiers.find(tier => tier.id === "1-4")!;
  return {
    allowed_ids: {
      industries: [...context.industryIds],
      evidence_by_industry: Object.fromEntries(Object.entries(context.industryEvidenceRefs ?? {}).map(([id, refs]) => [id, [...refs]])),
      activity_types: [...(context.activityTypes ?? [])],
    },
    forbidden_words: validationPatterns.forbidden_words_by_tier["1-4"],
    instruction: `Исправь только ответ для младшего возраста. Верни JSON с schema_version, status, summary, interest_tags, activity_ids, next_step, warnings. Не добавляй профессии, программы и activity_links. При status ok от ${policy.min_items} до ${policy.max_items} разных направлений. Укажи до трёх activity_ids. Для каждого направления используй только его разрешённые evidence_refs. Не более ${policy.max_sentence_words} слов в каждом предложении. Не используй цифры, слова из forbidden_words и оценки способностей. Не придумывай ID. При отсутствии сигнала используй status no_match и пустые списки. Сохрани версию схемы.`,
  };
}

export async function generateValidatedResponse(
  client: LLMClient,
  messages: ChatMessage[],
  context: ValidationContext,
  deadlineAt: number,
  observe?: (event: Record<string, unknown>) => void,
  auditMaxTokens?: number
): Promise<{
  validation: Extract<ValidationResult, { success: true }>;
  attempts: number;
  calls: GenerationCall[];
  sanitized: boolean;
}> {
  let correctionMessages = messages;
  let lastErrors: string[] = [];
  const calls: GenerationCall[] = [];
  const responseFormat = getRecommendationResponseFormat(context.tier);
  let sanitized = false;
  // The existing second attempt may improve a short but otherwise valid
  // response. Never discard such a response if correction fails.
  type Valid = Extract<ValidationResult, { success: true }>;
  let best: { validation: Valid; sanitized: boolean } | undefined;
  const count = (value: Valid) => "hypotheses" in value.data ? value.data.hypotheses.length : 0;
  const supported = [...context.candidateProfessionIds].filter(id =>
    context.catalogProfessionIds.has(id) &&
    [...(context.candidateEvidenceRefs?.[id] ?? [])].some(ref => context.answerRefs.has(ref))
  ).length;
  function accept(value: Valid, wasSanitized: boolean, attempt: number) {
    if (!best || count(value) > count(best.validation)) best = { validation: value, sanitized: wasSanitized };
    // The pipeline already checked the minimum number of career answers.
    // Reconsider even a schema-valid abstention when there is linked evidence.
    const short = context.tier !== "1-4" && count(value) < Math.min(5, supported);
    return !short || attempt === 2 || deadlineAt - Date.now() < 4000;
  }
  function finish(attempt: number) {
    if (!best) throw new Error("No validated response");
    return { ...best, attempts: attempt, calls };
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) break;

    let response: Awaited<ReturnType<LLMClient["chat"]>>;
    try {
      response = await client.chat(correctionMessages, {
        timeoutMs: Math.min(llmConfig.attempt_timeout_ms, remaining),
        deadlineAt,
        maxAttempts: 1,
        temperature: attempt === 1 ? llmConfig.temperature : 0,
        topP: llmConfig.top_p,
        maxTokens: auditMaxTokens ?? llmConfig.max_tokens_by_tier[context.tier],
        responseFormat,
      });
    } catch (error) {
      observe?.({ status: "request_error", attempt, reason: error instanceof Error ? error.message : "unknown" });
      const cause = error instanceof Error ? error.message : "unknown LLM error";
      const transient = /LLM_FAILED_ALL_ATTEMPTS: (?:ECONNABORTED|ETIMEDOUT|ECONNRESET|EAI_AGAIN|HTTP 50[0234])$/.test(cause);
      if (attempt === 1 && transient && deadlineAt - Date.now() >= 4000) continue;
      if (best) return finish(attempt);
      if (lastErrors.length > 0) {
        throw new Error(
          `LLM_CORRECTION_FAILED: ${cause}; предыдущие ошибки валидации: ${lastErrors.join("; ")}`
        );
      }
      throw error;
    }
    calls.push({
      responseText: response.text,
      latencyMs: response.latencyMs,
      ...(response.usage === undefined ? {} : { usage: response.usage }),
      ...(response.providerCostUsd === undefined
        ? {}
        : { providerCostUsd: response.providerCostUsd }),
    });
    const cleaned = cleanOptionalLinks(response.text, context);
    const validation = validateResponse(cleaned, context);
    let rawHypothesisCount:number|null=null;
    try {const raw=JSON.parse(extractJson(response.text));if(Array.isArray(raw?.hypotheses))rawHypothesisCount=raw.hypotheses.length;} catch { /* malformed response is counted by validation */ }
    observe?.({ status: "response", attempt, latencyMs: response.latencyMs, usage: response.usage,
      providerCostUsd:response.providerCostUsd,rawHypothesisCount,
      finishReason: response.finishReason, errors: validation.success ? [] : validation.errors });

    let responseTextForCorrection = cleaned;
    const shortMessage = "Дополните ответ уникальными обоснованными профессиями из кандидатов с evidence_refs до пяти, если связь подтверждается. Не выдумывайте недостающие варианты.";
    let errorsForCorrection: string[];
    if (validation.success) {
      if (accept(validation, sanitized, attempt)) return finish(attempt);
      errorsForCorrection = [validation.data.status === "ok" ? shortMessage :
        "Проверь отказ от подбора. Сопоставь ответы с evidence_by_profession. Если есть подтверждённые варианты, верни status ok. Без подтверждения сохрани отказ. " + shortMessage];
    } else errorsForCorrection = validation.errors;
    // A schema error in an optional section can hide later text-validation
    // errors. Check once more after those structural errors are removed.
    for (let pass = 0; pass < 2; pass++) {
      const repairedText = dropInvalidOptionalSections(responseTextForCorrection, errorsForCorrection);
      if (repairedText === responseTextForCorrection) break;
      responseTextForCorrection = repairedText;
      const repaired = validateResponse(repairedText, context);
      if (repaired.success) {
        if (accept(repaired, true, attempt)) return finish(attempt);
        errorsForCorrection = [shortMessage];
        break;
      }
      errorsForCorrection = repaired.errors;
    }
    if (errorsForCorrection.some((error) => error.includes("содержит цифры"))) {
      try {
        const sanitizedText = softSanitizeResponse(responseTextForCorrection, context);
        const sanitizedValidation = validateResponse(sanitizedText, context);
        if (sanitizedValidation.success) {
          sanitized = true;
          if (accept(sanitizedValidation, true, attempt)) return finish(attempt);
          errorsForCorrection = [shortMessage];
        } else errorsForCorrection = sanitizedValidation.errors;
        responseTextForCorrection = sanitizedText;
        sanitized = true;
      } catch (error) {
        const cause = error instanceof Error ? error.message : "неизвестная ошибка";
        errorsForCorrection = [...errorsForCorrection, `softSanitize: ${cause}`];
      }
    }

    lastErrors = errorsForCorrection;
    if (attempt === 1) {
      const contract = context.tier === "1-4" ? elementaryCorrectionContract(context) : {
        allowed_ids: {
          industries: [...context.industryIds],
          professions: [...context.candidateProfessionIds],
          profession_industries: Object.entries(context.professionIndustryById ?? {})
            .filter(([professionId]) => context.candidateProfessionIds.has(professionId))
            .map(([profession_id, industry_id]) => ({ profession_id, industry_id })),
          evidence_refs: [...context.answerRefs],
          activity_types: [...(context.activityTypes ?? [])],
          evidence_by_profession: Object.fromEntries(Object.entries(context.candidateEvidenceRefs ?? {}).map(([id, refs]) => [id, [...refs]])),
        },
        instruction:
          "При непустом hypotheses укажи status ok. Скопируй для каждой профессии хотя бы одну ссылку из evidence_by_profession. Если совпадений нет, верни no_match с пустым hypotheses. Верни ТОЛЬКО валидный JSON-объект, без markdown, без текста до или после JSON; если исправить невозможно — {}. Ошибки: " +
          lastErrors.slice(0, 8).join("; ") +
          ". Удали цифры и любые числовые значения из всех текстовых полей, сократи каждое предложение до возрастного лимита, добавь warning related_trial_warning при смежном пути. Используй только allowed_ids; industry_id должен соответствовать профессии. Сохрани обязательные поля.",
      };
      correctionMessages = [
        ...messages,
        { role: "assistant", content: responseTextForCorrection },
        {
          role: "user",
          content: JSON.stringify({ validation_errors: lastErrors, ...contract }),
        },
      ];
    }
  }

  if (best) return finish(calls.length || 1);
  throw new Error(
    lastErrors.length
      ? `LLM_VALIDATION_FAILED: ${lastErrors.join("; ")}`
      : "LLM_DEADLINE_EXCEEDED"
  );
}
