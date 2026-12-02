export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    if (!process.env.DATABASE_URL) return;
    const { pool, query } = await import('./lib/db');
    const state = globalThis as typeof globalThis & { vectorWorkerStarted?: boolean; bvbRecoveryStarted?: boolean };
    if (!state.bvbRecoveryStarted) {
      const { startBvbRecoveryWorker } = await import('./lib/bvb/recovery');
      state.bvbRecoveryStarted = true;
      startBvbRecoveryWorker(query);
    }
    if (process.env.GENERATION_WORKER_ENABLED === 'true') {
      const { startGenerationWorker } = await import('./lib/generation-worker');
      const { limitedPipeline } = await import('./lib/limited-pipeline');
      if (state.vectorWorkerStarted) return;
      state.vectorWorkerStarted = true;
      // Preserve the generation worker bootstrap independently of the BvB extraction worker.
      for (let i = 0; i < 8; i++) startGenerationWorker({ query: (sql, params) => pool.query(sql, params), connect: () => pool.connect(), pipeline: limitedPipeline,
        modelName: process.env.LLM_MODEL ?? process.env.AI_MODEL ?? 'sofi' });
    }
  }
}
