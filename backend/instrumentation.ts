import { embeddedGenerationWorkerEnabled, embeddedGenerationWorkerConcurrency } from "./lib/generation-capacity";

export async function register() {
  // Next.js compiles this literal positive runtime guard out of the Edge bundle.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { assertNoMockEmbeddingsInProduction } = await import("./lib/ai/runtime-guards");
    assertNoMockEmbeddingsInProduction();
    const { logRuntimeConfig } = await import("./lib/runtime-config");
    logRuntimeConfig();
    const { startSmtpProbeOnce } = await import("./lib/auth/email-delivery");
    startSmtpProbeOnce();
    if (!process.env.DATABASE_URL) return;
    const state = globalThis as typeof globalThis & { vectorWorkerStarted?: boolean; bvbRecoveryStarted?: boolean };
    const { pool, query } = await import("./lib/db");
    if (!state.bvbRecoveryStarted) {
      const { startBvbRecoveryWorker } = await import("./lib/bvb/recovery");
      state.bvbRecoveryStarted = true;
      startBvbRecoveryWorker(query);
    }
    if (!embeddedGenerationWorkerEnabled()) return;
    const { startGenerationWorker } = await import("./lib/generation-worker");
    const { limitedPipeline } = await import("./lib/limited-pipeline");
    if (state.vectorWorkerStarted) return;
    state.vectorWorkerStarted = true;
    // One bounded embedded pool for local/explicitly enabled deployments only.
    startGenerationWorker({ query: (sql, params) => pool.query(sql, params), connect: () => pool.connect(), pipeline: limitedPipeline,
      concurrency: embeddedGenerationWorkerConcurrency(),
      modelName: process.env.LLM_MODEL ?? process.env.AI_MODEL ?? "sofi" });
  }
}
