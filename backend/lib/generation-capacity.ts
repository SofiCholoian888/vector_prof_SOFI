/** Единая конфигурация очереди. Повышение мощности шлюза требует отдельной приёмки. */
export type GenerationCapacity = {
  concurrency: number; queueLimit: number; globalPerMinute: number; sessionPerMinute: number;
  dailyPipelineBudget: number; estimateSeconds: number;
};
export function boundedGenerationInteger(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "" || !/^\d+$/.test(raw.trim())) return fallback;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback;
}
export function generationCapacity(env: NodeJS.ProcessEnv = process.env): GenerationCapacity {
  const requested = boundedGenerationInteger(env, "GENERATION_CONCURRENCY", 20, 1, 100);
  const daily = boundedGenerationInteger(env, "GENERATION_DAILY_BUDGET", 500, 1, 10000);
  return {
    concurrency: env.GENERATION_GATEWAY_CAPACITY_VERIFIED === "true" ? requested : Math.min(requested, 20),
    queueLimit: boundedGenerationInteger(env, "GENERATION_QUEUE_LIMIT", 180, 0, 500),
    globalPerMinute: boundedGenerationInteger(env, "GENERATION_GLOBAL_PER_MINUTE", 120, 1, 1000),
    sessionPerMinute: boundedGenerationInteger(env, "GENERATION_SESSION_PER_MINUTE", 5, 1, 20),
    dailyPipelineBudget: env.GENERATION_GATEWAY_BUDGET_VERIFIED === "true" ? daily : Math.min(daily, 500),
    estimateSeconds: boundedGenerationInteger(env, "GENERATION_ESTIMATE_SECONDS", 25, 5, 120),
  };
}
export function approximateQueueWait(position: number, concurrency: number, estimateSeconds: number) {
  return !Number.isFinite(position) || position < 1 || concurrency < 1 ? 0
    : Math.floor((position - 1) / concurrency) * estimateSeconds;
}
