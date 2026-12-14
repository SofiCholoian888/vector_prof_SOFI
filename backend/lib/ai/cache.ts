// lib/ai/cache.ts
import { createHash } from "node:crypto";

interface CacheEntry {
  data: unknown;
  cachedAt: number;
}

const cache = new Map<string, CacheEntry>();
const MAX_CACHE_ENTRIES = 128;
const CACHE_TTL_MS = 60 * 60 * 1000; // One hour; never reuse an unbounded fallback.
let clock = (): number => Date.now();

export function setCacheClock(next: () => number): void {
  clock = next;
}

export function shouldCachePipelineResult(input: {
  generationMode: string;
  retrievalMode: string;
  warnings?: string[];
  hasContent?: boolean;
}): boolean {
  return input.hasContent !== false && input.generationMode === "llm" && input.retrievalMode === "semantic" &&
    !input.warnings?.includes("catalog_supplemented");
}

/**
 * Генерирует ключ кэша на основе ответов, версий промта, каталога и конфига.
 */
export function makeCacheKey(
  answers: unknown[],
  promptVersion: string,
  catalogVersion: string,
  configVersion: string
): string {
  const raw = JSON.stringify({ answers, promptVersion, catalogVersion, configVersion });
  return createHash("sha256").update(raw).digest("hex");
}

/**
 * Получает закэшированный результат, если он есть.
 */
export function getFromCache(key: string): unknown | null {
  const entry = cache.get(key);
  if (!entry) return null;

  if (clock() - entry.cachedAt >= CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }

  return entry.data;
}

/**
 * Сохраняет результат в кэш.
 */
export function setCache(key: string, data: unknown): void {
  const now = clock();
  for (const [id, entry] of cache) if (now - entry.cachedAt >= CACHE_TTL_MS) cache.delete(id);
  cache.delete(key);
  while (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
  cache.set(key, { data, cachedAt: now });
}

/**
 * Очищает кэш (для тестов).
 */
export function clearCache(): void {
  cache.clear();
}