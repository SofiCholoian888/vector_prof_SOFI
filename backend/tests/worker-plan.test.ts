import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import { planWorkerCandidate } from "../lib/generation-worker.ts";
import { embeddedGenerationWorkerEnabled, embeddedGenerationWorkerConcurrency } from "../lib/generation-capacity.ts";
import { RETRYABLE_ERROR_CODES } from "../lib/generation-jobs.ts";

const now = 1_000_000;

test("a live lease is left to its owner", () => {
  assert.equal(planWorkerCandidate({
    status: "running",
    attemptCount: 1,
    lockedUntilMs: now + 10_000,
    hasRecommendation: false,
    nowMs: now,
  }), "leave");
});

test("an expired running job is claimed, exhausted, or attached to a saved result", () => {
  assert.equal(planWorkerCandidate({
    status: "running",
    attemptCount: 1,
    lockedUntilMs: now - 1,
    hasRecommendation: false,
    nowMs: now,
  }), "claim");
  assert.equal(planWorkerCandidate({
    status: "running",
    attemptCount: 3,
    lockedUntilMs: now - 1,
    hasRecommendation: false,
    nowMs: now,
  }), "exhaust");
  assert.equal(planWorkerCandidate({
    status: "running",
    attemptCount: 3,
    lockedUntilMs: now - 1,
    hasRecommendation: true,
    nowMs: now,
  }), "attach");
  assert.equal(planWorkerCandidate({
    status: "pending",
    attemptCount: 0,
    lockedUntilMs: null,
    hasRecommendation: false,
    nowMs: now,
  }), "claim");
  assert.equal(RETRYABLE_ERROR_CODES.has("pipeline_failed"), true);
  assert.equal(RETRYABLE_ERROR_CODES.has("persist_failed"), false);
});


test("Railway queue remains enabled without starting an embedded worker by default", () => {
  assert.equal(embeddedGenerationWorkerEnabled({ GENERATION_WORKER_ENABLED: "true", RAILWAY_ENVIRONMENT_ID: "production" }), false);
  assert.equal(embeddedGenerationWorkerEnabled({ GENERATION_WORKER_ENABLED: "true" }), true);
  assert.equal(embeddedGenerationWorkerEnabled({ GENERATION_WORKER_ENABLED: "true", GENERATION_EMBEDDED_WORKER_ENABLED: "false" }), false);
  assert.equal(embeddedGenerationWorkerEnabled({ GENERATION_WORKER_ENABLED: "true", RAILWAY_ENVIRONMENT_ID: "test", GENERATION_EMBEDDED_WORKER_ENABLED: "true" }), true);
  assert.equal(embeddedGenerationWorkerEnabled({ GENERATION_WORKER_ENABLED: "false", GENERATION_EMBEDDED_WORKER_ENABLED: "true" }), false);
  assert.equal(embeddedGenerationWorkerEnabled({}), false);
});
test("embedded worker is one bounded pool, not eight pools", () => {
  const env = { GENERATION_CONCURRENCY: "20" };
  assert.equal(embeddedGenerationWorkerConcurrency(env), 8);
  assert.equal(embeddedGenerationWorkerConcurrency({ GENERATION_CONCURRENCY: "3" }), 3);
  assert.equal(embeddedGenerationWorkerConcurrency({ GENERATION_CONCURRENCY: "100", GENERATION_GATEWAY_CAPACITY_VERIFIED: "true" }), 8);
  const source = readFileSync(new URL("../instrumentation.ts", import.meta.url), "utf8");
  assert.equal((source.match(/startGenerationWorker\s*\(/g) ?? []).length, 1);
  assert.match(source, /if \(!embeddedGenerationWorkerEnabled\(\)\) return/);
});
