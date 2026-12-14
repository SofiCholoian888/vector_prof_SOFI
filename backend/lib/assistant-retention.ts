// A missing/invalid policy never authorizes retaining or deleting data.
export function readAssistantRetentionDays(raw: string | undefined): number | null {
  if (!raw || !/^\d{1,3}$/.test(raw)) return null;
  const days = Number(raw);
  return Number.isInteger(days) && days >= 1 && days <= 365 ? days : null;
}
type CleanupQuery = (sql: string, args: unknown[]) => Promise<{rowCount: number | null}>;
export async function purgeExpiredAssistantMessages(query: CleanupQuery, days: number) {
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error("invalid assistant retention");
  // Transaction-scoped lock prevents concurrent workers from competing for cleanup.
  // Never delete accounts, diagnostics, routes, or messages within the agreed window.
  const result = await query(`WITH cleanup_lock AS MATERIALIZED
    (SELECT pg_try_advisory_xact_lock(714113,2) AS acquired)
    DELETE FROM assistant_messages AS m USING cleanup_lock AS l
    WHERE l.acquired AND m.created_at <= now()-($1::int*interval '1 day')`, [days]);
  return result.rowCount ?? 0;
}
export async function purgeExpiredAssistantMetrics(query: CleanupQuery) {
  const result = await query(`WITH cleanup_lock AS MATERIALIZED
    (SELECT pg_try_advisory_xact_lock(714113,3) AS acquired)
    DELETE FROM assistant_metric_buckets AS m USING cleanup_lock AS l
    WHERE l.acquired AND m.bucket <= now()-interval '30 days'`, []);
  return result.rowCount ?? 0;
}
type Schedule = (tick: () => Promise<void>, delayMs: number) => () => void;
const hourlySchedule: Schedule = (tick, delayMs) => {
  const timer = setInterval(() => { void tick(); }, delayMs);
  timer.unref();
  return () => clearInterval(timer);
};
export function startAssistantRetentionCleanup(query: CleanupQuery, raw: string | undefined, schedule: Schedule = hourlySchedule) {
  const days = readAssistantRetentionDays(raw);
  if (days === null) return async () => {};
  let active: Promise<void> | null = null;
  let stopped = false;
  function tick(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (active) return active;
    active = (async () => {
      // Separate failure handling: a message cleanup error cannot skip metric cleanup.
      try {
        const deleted = await purgeExpiredAssistantMessages(query, days!);
        console.info("[assistant retention] cleanup", {days, deleted});
      } catch {
        console.error("[assistant retention] cleanup failed");
      }
      try {
        const deleted = await purgeExpiredAssistantMetrics(query);
        console.info("[assistant retention] metrics cleanup", {days:30, deleted});
      } catch {
        console.error("[assistant retention] metrics cleanup failed");
      }
    })().finally(() => { active = null; });
    return active;
  }
  void tick();
  const cancel = schedule(tick, 60 * 60 * 1000);
  return async () => { stopped = true; cancel(); await active; };
}
