// Only allowlisted codes and numeric counters cross the persisted/API boundary.
// Do not persist provider error text, model output, selected answers, prompt or credentials.
export type FallbackReason =
  | "low_signal" | "empty_hypotheses" | "requested" | "validation" | "correction_failed"
  | "deadline" | "gateway_timeout" | "gateway_rate_limit" | "gateway_http"
  | "gateway_network" | "gateway_response" | "gateway_config" | "circuit_open" | "age_schema" | "internal";
export function classifyFallback(error: unknown): FallbackReason {
  const message = error instanceof Error ? error.message : "";
  if (message === "Не заданы LLM_BASE_URL, LLM_API_KEY или LLM_MODEL в .env") return "gateway_config";
  if (message === "LLM_EMPTY_HYPOTHESES") return "empty_hypotheses";
  if (message.startsWith("CIRCUIT_OPEN:")) return "circuit_open";
  if (message.startsWith("LLM_VALIDATION_FAILED:")) return "validation";
  if (message.startsWith("LLM_CORRECTION_FAILED:")) return "correction_failed";
  if (message === "LLM_DEADLINE_EXCEEDED") return "deadline";
  if (/^LLM_FAILED_ALL_ATTEMPTS: (?:ECONNABORTED|ETIMEDOUT|deadline exceeded|HTTP 408)$/.test(message)) return "gateway_timeout";
  if (/^(?:LLM_FAILED_ALL_ATTEMPTS: HTTP |FATAL_LLM_ERROR: )429$/.test(message)) return "gateway_rate_limit";
  if (/^(?:LLM_FAILED_ALL_ATTEMPTS: HTTP |FATAL_LLM_ERROR: )\d{3}$/.test(message)) return "gateway_http";
  if (/^LLM_FAILED_ALL_ATTEMPTS: (?:ECONNRESET|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|network error)$/.test(message)) return "gateway_network";
  if (message === "LLM_FAILED_ALL_ATTEMPTS: LLM returned an unexpected response shape") return "gateway_response";
  if (message === "Ответ LLM не соответствует возрастной схеме") return "age_schema";
  return "internal";
}
function counter(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function finiteNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}
const RETRIEVAL_CODES = new Set([
  "retrieval_failed", "catalog_index_stale_lexical_fallback",
  "catalog_index_model_conflict_lexical_fallback", "catalog_index_model_unverified_lexical_fallback",
  "embedding_unavailable_lexical_fallback", "embedding_deadline_exceeded_lexical_fallback",
]);
export function safeRetrievalCodes(warnings: string[]): string[] {
  return [...new Set(warnings.filter(warning => RETRIEVAL_CODES.has(warning)))];
}
export type GenerationDiagnostics = {
  cacheHit: boolean;
  fallbackReason: FallbackReason | null;
  signalAnswers: number;
  retrievalCandidates: number;
  promptCandidates: number;
  validatedHypotheses: number | null;
  finalHypotheses: number;
  finalActivities: number;
  retrievalWarnings: string[];
  embeddingDurationMs: number | null;
  pipelineDurationMs: number;
  requests: number;
  responses: number;
  validationErrors: number;
  rawHypotheses: number | null;
  lastRequestError: FallbackReason | null;
  reportedTokens: { prompt: number; completion: number; total: number } | null;
  usageComplete: boolean;
  reportedCostUsd: number | null;
  costComplete: boolean;
};
export function createGenerationCounters() {
  let requests=0, responses=0, validationErrors=0, rawHypotheses:number|null=null;
  let lastRequestError:FallbackReason|null=null, usageResponses=0, costResponses=0;
  let prompt=0, completion=0, total=0, cost=0;
  return {
    observe(event: Record<string, unknown>) {
      if(event.status !== "response" && event.status !== "request_error") return;
      requests++;
      if(event.status === "request_error") {
        lastRequestError=classifyFallback(typeof event.reason==="string"?new Error(event.reason):null);
        return;
      }
      responses++;
      if(Array.isArray(event.errors)) validationErrors+=event.errors.length;
      rawHypotheses=counter(event.rawHypothesisCount);
      const u=event.usage;
      if(u && typeof u==="object" && !Array.isArray(u)){
        const o=u as Record<string,unknown>, p=counter(o.prompt_tokens), c=counter(o.completion_tokens), t=counter(o.total_tokens);
        if(p!==null && c!==null && t!==null){prompt+=p;completion+=c;total+=t;usageResponses++;}
      }
      const reported=finiteNonNegative(event.providerCostUsd);
      if(reported!==null){cost+=reported;costResponses++;}
    },
    summary() {
      return {
        requests,responses,validationErrors,rawHypotheses,lastRequestError,
        reportedTokens:usageResponses?{prompt,completion,total}:null,
        usageComplete:requests>0 && requests===responses && usageResponses===responses,
        reportedCostUsd:costResponses?cost:null,
        costComplete:requests>0 && requests===responses && costResponses===responses,
      };
    },
  };
}

// Only fixed categories and normalized schema paths are returned; model text,
// unknown keys, values, evidence IDs and provider error fragments never leave the process.
export function safeValidationReasons(errors: unknown): string[] {
  if (!Array.isArray(errors)) return [];
  const codes = new Set<string>();
  const rules: [RegExp,string][] = [
    [/^empty_hypotheses$/,"empty_hypotheses"], [/^no_json:/,"no_json"], [/^invalid_json:/,"invalid_json"],
    [/^schema_version:/,"schema_version"],
    [/^status: ok требует минимум/,"too_few_hypotheses"],
    [/^status: превышен возрастной лимит/,"too_many_hypotheses"],
    [/^status: low_signal противоречит/,"false_low_signal"],
    [/^(?:low_signal|no_match): списки рекомендаций/,"status_inconsistent"],
  ];
  for (const error of errors) {
    if(typeof error!=="string") continue;
    const direct=rules.find(([re])=>re.test(error));
    if(direct){codes.add(direct[1]);continue;}
    const field=/^(summary|next_step|path_note|warnings|industries|hypotheses|interest_tags|activity_ids)(?:\[\d+\]|\.\d+)?(?:\.(why|what_to_try|watch_out|evidence_refs|industry_id|profession_id|trial_ids|program_ids|match_strength|activity_links|tag)(?:\[\d+\]|\.\d+)?(?:\.(type|evidence_refs)(?:\[\d+\]|\.\d+)?)?)?:\s*([^\n]*)/.exec(error);
    if(!field){codes.add("schema_other");continue;}
    const path=[field[1],field[2],field[3]].filter(Boolean).join(".");
    const msg=field[4];
    const reason =
      /^запрещенное слово/.test(msg)?"forbidden_term":
      /^содержит цифры/.test(msg)?"digits":
      /^предложение превышает/.test(msg)?"sentence_length":
      /^выдуманный ref/.test(msg)?"unknown_evidence":
      /^укажи хотя бы одну ссылку/.test(msg)?"profession_evidence":
      /^evidence_refs не подтверждают/.test(msg)?"industry_evidence":
      /^повторяющийся profession_id/.test(msg)?"duplicate_profession":
      /^повторяющийся industry_id/.test(msg)?"duplicate_industry":
      /^профессии .* нет среди кандидатов$/.test(msg)?"not_candidate":
      /^профессии .* нет в каталоге$/.test(msg)?"unknown_profession":
      /^отрасль не соответствует/.test(msg)?"industry_mismatch":
      /^отрасли .* нет в реестре$/.test(msg)?"unknown_industry":
      /^неподтверждённое утверждение/.test(msg)?"unsupported_student_claim":
      /^объяснение пустое/.test(msg)?"empty_explanation":
      /^(?:проба|программа) .* отсутствует в каталоге профессии$/.test(msg)?"invalid_catalog_link":
      /^(?:вид деятельности|активность) .* отсутствует в каталоге$/.test(msg)?"invalid_activity":
      "schema_field";
    codes.add(path+":"+reason);
  }
  return [...codes].sort().slice(0,40);
}
