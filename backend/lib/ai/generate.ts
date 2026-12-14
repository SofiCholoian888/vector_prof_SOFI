import agePolicy from "@/config/age_policy.json" with { type: "json" };
import llmConfig from "@/config/llm.config.json" with { type: "json" };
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

// Normalize duplicate or excess entries and drop optional links to the wrong profession.
function normalizeModelResponse(raw: string, context: ValidationContext): string {
  let data;
  try {
    data = JSON.parse(extractJson(raw));
  } catch {
    return raw;
  }
  if (!Array.isArray(data?.hypotheses) || context.tier === "1-5") return raw;
  const maxItems = agePolicy.tiers.find(({ id }) => id === context.tier)?.max_items ?? 5;
  const seen = new Set<string>();
  data.hypotheses = data.hypotheses.filter((item: { profession_id?: string } | null) => {
    const id = item?.profession_id;
    if (typeof id !== "string") return true;
    if (data.hypotheses.length > maxItems && seen.has(id)) return false;
    seen.add(id);
    return true;
  }).slice(0, maxItems);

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

function prefixBeforeLongSentence(text: string, limit: number): string {
  const sentences = text.match(/[^.!?]+[.!?]*/gu) ?? [];
  const firstLong = sentences.findIndex((sentence) => sentence.trim().split(/\s+/u).length > limit);
  return firstLong === -1 ? text : sentences.slice(0, firstLong).join("").trim();
}

function dropInvalidOptionalSections(raw: string, errors: string[], tier: ValidationContext["tier"]): string {
  const invalidIndustries = new Set<number>();
  const invalidInterests = new Set<number>();
  const invalidActivities = new Set<number>();
  for (const error of errors) {
    const match = /^(?:industries\[(\d+)\]|industries\.(\d+))[.:]/.exec(error);
    if (match) invalidIndustries.add(Number(match[1] ?? match[2]));
    if (tier === "1-5") {
      const interest = /^interest_tags\[(\d+)\](?:: отрасли .* нет в реестре|\.why: предложение превышает \d+ слов)$/u.exec(error);
      if (interest) invalidInterests.add(Number(interest[1]));
      const activity = /^activity_ids\[(\d+)\]: активность .* отсутствует в каталоге$/u.exec(error);
      if (activity) invalidActivities.add(Number(activity[1]));
    }
  }
  const invalidPathNote = errors.some((error) => error.startsWith("path_note:"));
  const nextStepErrors = errors.filter((error) => error.startsWith("next_step:"));
  const longStep = /^next_step: предложение превышает (\d+) слов$/u.exec(nextStepErrors[0] ?? "");
  const trimStep = longStep && nextStepErrors.every((error) => error === longStep[0]);
  const summaryErrors = errors.filter((error) => error.startsWith("summary:"));
  const longSummary = /^summary: предложение превышает (\d+) слов$/u.exec(summaryErrors[0] ?? "");
  const trimSummary = tier === "1-5" && longSummary && summaryErrors.every((error) => error === longSummary[0]);
  const visibleRefs = errors.flatMap((error) => {
    const match = /^hypotheses\[(\d+)\]\.why: не показывай в объяснении техническую ссылку на ответ$/u.exec(error);
    return match ? [Number(match[1])] : [];
  });
  if (!invalidPathNote && !invalidIndustries.size && !trimStep && !trimSummary && !visibleRefs.length &&
      !invalidInterests.size && !invalidActivities.size) return raw;
  const data = JSON.parse(extractJson(raw));
  for (const index of visibleRefs) {
    const item = data.hypotheses?.[index];
    if (typeof item?.why !== "string") continue;
    item.why = item.why.replace(
      /((?:^|[^\p{L}])ответ(?:а|е|у|ом)?)(?:\s+на)?\s+[AА](?:\d{1,3}|один|два|три|четыре|пять|шесть|семь|восемь|девять|десять)(?![\p{L}\d])/giu,
      "$1",
    );
  }
  if (trimStep && typeof data.next_step === "string") {
    data.next_step = prefixBeforeLongSentence(data.next_step, Number(longStep[1]));
  }
  if (trimSummary && typeof data.summary === "string") {
    const prefix = prefixBeforeLongSentence(data.summary, Number(longSummary[1]));
    if (/[.!?]$/u.test(prefix)) data.summary = prefix;
  }
  if (invalidPathNote && typeof data.path_note === "string") data.path_note = "";
  if (invalidIndustries.size && Array.isArray(data.industries)) {
    data.industries = data.industries.filter((_: unknown, index: number) => !invalidIndustries.has(index));
  }
  if (invalidInterests.size && Array.isArray(data.interest_tags)) {
    data.interest_tags = data.interest_tags.filter((_: unknown, index: number) => !invalidInterests.has(index));
  }
  if (invalidActivities.size && Array.isArray(data.activity_ids)) {
    data.activity_ids = data.activity_ids.filter((_: unknown, index: number) => !invalidActivities.has(index));
  }
  return JSON.stringify(data);
}


function runtimeStatusContract(context: ValidationContext): string {
  const policy = agePolicy.tiers.find(tier => tier.id === context.tier)!;
  const enough = context.answerRefs.size >= agePolicy.min_signal_answers;
  return [
    "ОБЯЗАТЕЛЬНЫЙ КОНТРАКТ СЕРВЕРА. Сигнал уже посчитан сервером, не пересчитывай его.",
    enough ? "Значимых ответов достаточно. status low_signal запрещён." : "Значимых ответов недостаточно; не придумывай рекомендации.",
    "Если возвращаешь хотя бы одну обоснованную рекомендацию, status должен быть ok. При no_match и low_signal списки рекомендаций пусты.",
    "Каждый profession_id или industry_id в списке рекомендаций должен быть уникальным. Пересчитай уникальные идентификаторы до ответа. Не повторяй одну профессию как альтернативную. Не выдумывай недостающие варианты.",
    context.tier === "1-5" ? "Пустой candidates для младших — норма, не причина no_match: выбирай подтверждённые industries. Используй только evidence_refs конкретного направления." : "Используй только кандидатов и их подтверждающие evidence_refs.",
    `Пиши короткими отдельными предложениями: целевой предел ${Math.floor(policy.max_sentence_words * 0.6)} слов, абсолютный предел ${policy.max_sentence_words}. Не используй цифры в тексте.`,
    context.tier === "1-5"
      ? "В why объясни интерес одним простым предложением. Ссылки на ответы указывай только в evidence_refs."
      : "Для каждой гипотезы в why напиши два коротких предложения. Сначала назови интерес из ответа. Затем свяжи его с задачей профессии. В summary опиши интересы ученика без оценок и прогнозов.",
  ].join("\n");
}

// Correct only contradictory status metadata, never fabricate hypotheses or
// evidence. This is eligible only after the existing model correction attempt,
// and must still pass every original validation rule before acceptance.
function reconcileReturnedStatus(raw: string, context: ValidationContext): string {
  if (context.answerRefs.size < agePolicy.min_signal_answers) return raw;
  try {
    const data = JSON.parse(extractJson(raw));
    const items = context.tier === "1-5" ? data?.interest_tags : data?.hypotheses;
    if (data?.status !== "low_signal" || !Array.isArray(items) || items.length === 0) return raw;
    // Do not contradict the model's actual prose when it asserts insufficient answers.
    if ([data.summary,data.next_step].some(v=>typeof v==="string" && /(?:недостаточно|мало|не хватает|слишком мало).{0,35}(?:ответ|данн|сведен|информац)|(?:ответ|данн|сведен|информац).{0,35}(?:недостаточ|не хватает|слишком мало)/iu.test(v))) return raw;
    return JSON.stringify({...data,status:"ok"});
  } catch { return raw; }
}

// A duplicate identifier is a structural defect, not permission to discard
// unrelated invalid material. First verify that every original item passed
// the existing validator apart from duplicate identifiers. Only then keep
// the first occurrence; revalidate the entire normalized response.
function deduplicateValidatedItems(raw: string, context: ValidationContext): string {
  const checked = validateResponse(raw, context);
  if (checked.success || !checked.errors.length ||
      !checked.errors.every(error => /^(?:hypotheses|interest_tags)\[\d+\]: (?:повторяющийся (?:profession_id|industry_id)|профессия уже есть среди гипотез)$/.test(error))) return raw;
  const data = JSON.parse(extractJson(raw));
  const field = context.tier === "1-5" ? "interest_tags" : "hypotheses";
  const key = context.tier === "1-5" ? "industry_id" : "profession_id";
  const seen = new Set<string>();
  data[field] = data[field].filter((item: Record<string,string>) => {
    if (seen.has(item[key])) return false;
    seen.add(item[key]);
    return true;
  });
  return JSON.stringify(data);
}

function elementaryCorrectionContract(context: ValidationContext) {
  const policy = agePolicy.tiers.find(tier => tier.id === "1-5")!;
  return {
    allowed_ids: {
      industries: [...context.industryIds],
      evidence_by_industry: Object.fromEntries(Object.entries(context.industryEvidenceRefs ?? {}).map(([id, refs]) => [id, [...refs]])),
      activity_types: [...(context.activityTypes ?? [])],
    },
    forbidden_words: validationPatterns.forbidden_words_by_tier["1-5"],
    instruction: `Исправь только ответ для младшего возраста. Верни JSON с schema_version, status, summary, interest_tags, activity_ids, next_step, warnings. Не добавляй профессии, программы и activity_links. При status ok от ${policy.min_items} до ${policy.max_items} разных направлений. Укажи до трёх activity_ids. Для каждого направления используй только его разрешённые evidence_refs. Не более ${policy.max_sentence_words} слов в каждом предложении. Не используй цифры, слова из forbidden_words и оценки способностей. Не придумывай ID. При отсутствии сигнала используй status no_match и пустые списки. Сохрани версию схемы.`,
  };
}

export async function generateValidatedResponse(
  client: LLMClient,
  messages: ChatMessage[],
  context: ValidationContext,
  deadlineAt: number,
  observe?: (event: Record<string, unknown>) => void,
  auditMaxTokens?: number,
  onResponse?: (response: Awaited<ReturnType<LLMClient["chat"]>>, attempt: number) => void
): Promise<{
  validation: Extract<ValidationResult, { success: true }>;
  attempts: number;
  calls: GenerationCall[];
  sanitized: boolean;
}> {
  const statusContract = runtimeStatusContract(context);
  const baseMessages: ChatMessage[] = messages[0]?.role === "system"
    ? [{ role: "system", content: messages[0].content + "\n" + statusContract }, ...messages.slice(1)]
    : [{ role: "system", content: statusContract }, ...messages];
  let correctionMessages = baseMessages;
  let lastErrors: string[] = [];
  const calls: GenerationCall[] = [];
  const responseFormat = getRecommendationResponseFormat(context.tier);
  let sanitized = false;
  // The existing second attempt may improve a short but otherwise valid
  // response. Never discard such a response if correction fails.
  type Valid = Extract<ValidationResult, { success: true }>;
  let best: { validation: Valid; sanitized: boolean } | undefined;
  const count = (value: Valid) => "hypotheses" in value.data
    ? value.data.hypotheses.filter(item => item.match_strength !== "weak").length
    : 0;
  const supported = [...context.candidateProfessionIds].filter(id =>
    (context.supportedCandidateIds?.has(id) ?? true) &&
    context.catalogProfessionIds.has(id) &&
    [...(context.candidateEvidenceRefs?.[id] ?? [])].some(ref => context.answerRefs.has(ref))
  ).length;
  function accept(value: Valid, wasSanitized: boolean, attempt: number) {
    if (!best || count(value) > count(best.validation)) best = { validation: value, sanitized: wasSanitized };
    const short = context.tier !== "1-5" &&
      count(value) < Math.min(5, supported);
    return !short || attempt === 2 || deadlineAt - Date.now() < 4000;
  }
  function finish(attempt: number) {
    if (!best) throw new Error("No validated response");
    if (context.tier !== "1-5" && supported > 0 && !count(best.validation) && best.validation.data.status !== "no_match") {
      throw new Error("LLM_EMPTY_HYPOTHESES");
    }
    return { ...best, attempts: attempt, calls };
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0 || (attempt > 1 && remaining < 4000)) break;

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
      const transient = /LLM_FAILED_ALL_ATTEMPTS: (?:ECONNABORTED|ETIMEDOUT|ECONNRESET|EAI_AGAIN|HTTP 50[0234]|LLM returned an unexpected response shape)$/.test(cause);
      if (attempt === 1 && transient && deadlineAt - Date.now() >= 4000) continue;
      if (best) return finish(attempt);
      if (lastErrors.length > 0) {
        throw new Error(
          `LLM_CORRECTION_FAILED: ${cause}; предыдущие ошибки валидации: ${lastErrors.join("; ")}`
        );
      }
      throw error;
    }
    onResponse?.(response, attempt);
    calls.push({
      responseText: response.text,
      latencyMs: response.latencyMs,
      ...(response.usage === undefined ? {} : { usage: response.usage }),
      ...(response.providerCostUsd === undefined
        ? {}
        : { providerCostUsd: response.providerCostUsd }),
    });
    const cleaned = normalizeModelResponse(response.text, context);
    const validation = validateResponse(cleaned, context);
    let rawHypothesisCount:number|null=null;
    try {const raw=JSON.parse(extractJson(response.text));if(Array.isArray(raw?.hypotheses))rawHypothesisCount=raw.hypotheses.length;} catch { /* malformed response is counted by validation */ }
    let rejectedEmpty = supported > 0 && context.tier !== "1-5" &&
      (rawHypothesisCount === 0 || (validation.success ? count(validation) === 0 :
        validation.errors.some(error => /^(low_signal|no_match):/.test(error))));
    const emptyMessage = "Есть значимые ответы и кандидаты с подтверждением. Перепроверь low_signal/no_match. Если связь подтверждается, верни status ok и непустой hypotheses с match_strength moderate или strong. Не копируй ошибочный статус.";
    observe?.({ status: "response", attempt, latencyMs: response.latencyMs, usage: response.usage,
      providerCostUsd:response.providerCostUsd,rawHypothesisCount,
      finishReason: response.finishReason, errors: validation.success ? (rejectedEmpty ? ["empty_hypotheses"] : []) : validation.errors });

    let responseTextForCorrection = cleaned;
    if (!validation.success && attempt === 2) {
      let reconciled = reconcileReturnedStatus(cleaned, context);
      const preliminary = validateResponse(reconciled, context);
      if (!preliminary.success && preliminary.errors.some(error=>error.includes("содержит цифры"))) {
        try { reconciled = softSanitizeResponse(reconciled, context); } catch { /* full validation still required */ }
      }
      reconciled = deduplicateValidatedItems(reconciled, context);
      if (reconciled !== cleaned) {
        const checked = validateResponse(reconciled, context);
        if (checked.success) { accept(checked,true,attempt); return finish(attempt); }
      }
    }
    const shortMessage = "Повторно проверь переданные ответы и evidence_refs каждой профессии. Если связь подтверждается, дополни ответ уникальными обоснованными профессиями из кандидатов до пяти и status ok. Если подходящих профессий действительно нет, сохрани no_match. Не выдумывай недостающие варианты.";
    let errorsForCorrection: string[];
    if (validation.success) {
      if (accept(validation, sanitized, attempt)) return finish(attempt);
      errorsForCorrection = [shortMessage];
    } else errorsForCorrection = validation.errors;
    // A schema error in an optional section can hide later text-validation
    // errors. Check once more after those structural errors are removed.
    for (let pass = 0; pass < 2; pass++) {
      const repairedText = dropInvalidOptionalSections(responseTextForCorrection, errorsForCorrection, context.tier);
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

    if (best && supported > 0 && count(best.validation) === 0) rejectedEmpty = true;
    lastErrors = rejectedEmpty ? [emptyMessage, ...errorsForCorrection] : errorsForCorrection;
    if (attempt === 1) {
      const contract = context.tier === "1-5" ? elementaryCorrectionContract(context) : {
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
          "Исправь ответ. Верни ТОЛЬКО валидный JSON-объект, без markdown, без текста до или после JSON; если исправить невозможно — {}. Ошибки: " +
          lastErrors.slice(0, 8).join("; ") +
          ". Удали цифры и любые числовые значения из всех текстовых полей, сократи каждое предложение до возрастного лимита, добавь warning related_trial_warning при смежном пути. Используй только allowed_ids; industry_id должен соответствовать профессии. В каждом evidence_refs укажи хотя бы одну ссылку из evidence_by_profession для этой профессии. Сохрани цифры в идентификаторах и ссылках. Сохрани обязательные поля.",
      };
      correctionMessages = [
        ...baseMessages,
        ...(!rejectedEmpty ? [{ role: "assistant" as const, content: responseTextForCorrection }] : []),
        {
          role: "user",
          content: JSON.stringify({ validation_errors: lastErrors, ...contract, server_status_contract:statusContract }),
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
