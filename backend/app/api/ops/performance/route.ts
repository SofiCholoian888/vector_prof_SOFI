import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { generationCapacity } from "@/lib/generation-capacity";
import { handleError } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Только внутренний оператор. Никаких ответов учеников, ID и текстов вопросов.
export async function GET(request: NextRequest) {
  const secret = process.env.PERF_METRICS_TOKEN;
  const supplied = request.headers.get("authorization") ?? "";
  const expected = secret ? "Bearer " + secret : "";
  const allowed = secret && secret.length >= 24
    && Buffer.byteLength(supplied) === Buffer.byteLength(expected)
    && timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
  if (!allowed) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const [queue, recent] = await Promise.all([
      query("SELECT status, count(*)::int AS count FROM generation_jobs GROUP BY status"),
      query(`SELECT count(*)::int AS total,
        count(*) FILTER (WHERE status='completed')::int AS completed,
        count(*) FILTER (WHERE status='failed')::int AS failed
        FROM generation_jobs WHERE created_at >= now() - interval '15 minutes'`),
    ]);
    const capacity = generationCapacity();
    return NextResponse.json({
      sampledAt: new Date().toISOString(),
      queueCounts: Object.fromEntries(queue.rows.map(item => [String(item.status), Number(item.count)])),
      last15Minutes: recent.rows[0] ?? { total: 0, completed: 0, failed: 0 },
      settings: { concurrency: capacity.concurrency, queueLimit: capacity.queueLimit,
        globalPerMinute: capacity.globalPerMinute, dailyPipelineBudget: capacity.dailyPipelineBudget },
      caveat: "Queue counters are snapshots, not throughput, latency, or live stress-test evidence.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleError(error);
  }
}
