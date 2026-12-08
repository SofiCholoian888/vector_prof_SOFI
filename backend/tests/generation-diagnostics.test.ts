import assert from "node:assert/strict";
import test from "node:test";
import { classifyFallback, createGenerationCounters, safeRetrievalCodes } from "../lib/ai/generation-diagnostics.ts";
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
