import assert from "node:assert/strict";
import test from "node:test";
import { classifyFallback, createGenerationCounters, safeRetrievalCodes, safeValidationReasons } from "../lib/ai/generation-diagnostics.ts";
test("fallback classification never returns raw text or secrets",()=>{
  assert.equal(classifyFallback(new Error("LLM_VALIDATION_FAILED: generated sensitive text")),"validation");
  assert.equal(classifyFallback(new Error("LLM_CORRECTION_FAILED: private response")),"correction_failed");
  assert.equal(classifyFallback(new Error("LLM_FAILED_ALL_ATTEMPTS: ECONNABORTED")),"gateway_timeout");
  assert.equal(classifyFallback(new Error("LLM_FAILED_ALL_ATTEMPTS: HTTP 429")),"gateway_rate_limit");
  assert.equal(classifyFallback(new Error("FATAL_LLM_ERROR: 401")),"gateway_http");
  assert.equal(classifyFallback(new Error("Bearer secret")),"internal");
  assert.equal(classifyFallback(new Error("Не заданы LLM_BASE_URL, LLM_API_KEY или LLM_MODEL в .env")),"gateway_config");
  assert.equal(classifyFallback(new Error("CIRCUIT_OPEN: Используется резервный ответ.")),"circuit_open");
  assert.deepEqual(safeRetrievalCodes(["embedding_unavailable_lexical_fallback","secret","embedding_unavailable_lexical_fallback"]),["embedding_unavailable_lexical_fallback"]);
});
test("partial reported usage is distinct from complete cost and token accounting",()=>{
  const c=createGenerationCounters();
  c.observe({status:"response",rawHypothesisCount:2,errors:["private generated text"],usage:{prompt_tokens:100,completion_tokens:10,total_tokens:110},providerCostUsd:.01});
  c.observe({status:"request_error",reason:"LLM_FAILED_ALL_ATTEMPTS: HTTP 503"});
  const s=c.summary();
  assert.equal(s.requests,2);assert.equal(s.responses,1);assert.equal(s.rawHypotheses,2);assert.equal(s.validationErrors,1);
  assert.deepEqual(s.reportedTokens,{prompt:100,completion:10,total:110});
  assert.equal(s.usageComplete,false);assert.equal(s.reportedCostUsd,.01);assert.equal(s.costComplete,false);
  assert.equal(s.lastRequestError,"gateway_http");assert.equal(JSON.stringify(s).includes("private"),false);
});
test("unknown provider token and cost values are never represented as zero",()=>{
  const c=createGenerationCounters();c.observe({status:"response",usage:{prompt_tokens:"10"},providerCostUsd:undefined});
  assert.equal(c.summary().reportedTokens,null);assert.equal(c.summary().reportedCostUsd,null);
  assert.equal(c.summary().usageComplete,false);assert.equal(c.summary().costComplete,false);
});

test("raw content requires opt-in and an exact synthetic fixture, with only safe provider metadata", async t => {
  const { syntheticProfileId, recommendationLogger } = await import("../lib/ai/recommendation-log.ts");
  const { getMockStudents } = await import("../lib/catalog-data.ts");
  const { prepareSofiInput } = await import("../lib/sofi-adapter.ts");
  const student = getMockStudents()[8];
  const prepared = prepareSofiInput({
    profile: { schoolGrade: student.grade, municipality: student.city },
    diagnosticAnswers: Object.entries(student.answers).map(([questionId, answer]) => ({
      questionId, answer: answer as string[], questionnaire: student.questionnaire_name,
    })),
  });
  const old = process.env.SOFI_LOG_SYNTHETIC_RESPONSES;
  t.after(() => {
    if (old === undefined) delete process.env.SOFI_LOG_SYNTHETIC_RESPONSES;
    else process.env.SOFI_LOG_SYNTHETIC_RESPONSES = old;
  });
  delete process.env.SOFI_LOG_SYNTHETIC_RESPONSES;
  assert.equal(syntheticProfileId(prepared), undefined);
  const logs: string[] = [];
  t.mock.method(console, "info", (line: string) => logs.push(line));
  const id = "d3890591-5d61-4291-9230-f97798d7e7e2";
  const response = { text: '{"hypotheses":[]}', finishReason: "stop", usage: { completion_tokens: 69, other: "private" }, latencyMs: 1 };
  process.env.SOFI_LOG_SYNTHETIC_RESPONSES = "true";
  const demo = syntheticProfileId(prepared);
  assert.equal(demo, 9);
  const log = recommendationLogger("nav-9-11@1.0.8", id, demo);
  log(response, 2);
  const safe = JSON.parse(logs[0]);
  assert.equal(safe.request_id, id);
  assert.equal(safe.content, response.text);
  assert.equal(safe.attempt, 2);
  assert.equal(safe.finish_reason, "stop");
  assert.equal(safe.usage.completion_tokens, 69);
  log({ ...response, text: "Authorization: Bearer private" }, 1);
  assert.equal(JSON.parse(logs[1]).content, "[redacted]");
  prepared.rawAnswers[0].answer = "private";
  assert.equal(syntheticProfileId(prepared), undefined);
  recommendationLogger("nav-9-11@1.0.8", id, syntheticProfileId(prepared))({ ...response, text: "private" }, 1);
  assert.equal(JSON.parse(logs[2]).content, undefined);
  assert.doesNotMatch(logs.join(""), /private/);

});
test("validation diagnostics expose only fixed categories and field paths",()=>{
 const errors=["invalid_json: private student answer", "hypotheses[2].why: предложение превышает 12 слов","hypotheses.1.profession_id: Invalid input: expected string, received undefined","hypotheses[2]: профессии SECRET нет среди кандидатов","hypotheses[1].evidence_refs: выдуманный ref SECRET","hypotheses[1]: укажи хотя бы одну ссылку из evidence_refs этой профессии","hypotheses.1.SECRET: personal information","schema_version: ожидалась 1, получена SECRET"];
 assert.deepEqual(safeValidationReasons(errors),["hypotheses.evidence_refs:unknown_evidence","hypotheses.profession_id:schema_field","hypotheses.why:sentence_length","hypotheses:not_candidate","hypotheses:profession_evidence","invalid_json","schema_other","schema_version"]);
 assert.equal(JSON.stringify(safeValidationReasons(errors)).includes("SECRET"),false);
 assert.deepEqual(safeValidationReasons(null),[]);
});
