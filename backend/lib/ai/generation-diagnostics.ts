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
