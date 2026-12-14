import { NextRequest, NextResponse } from "next/server";
import { generationCapacity, approximateQueueWait } from "@/lib/generation-capacity";

import { abuseGuard } from "@/lib/abuse-guard";
import { isMissingSchemaError, query } from "@/lib/db";
import { loadOwnedRecommendation, parseIdempotencyKey, publicErrorCode, publicJobAccess, READ_JOB_SQL, recoverInactiveGenerationJob, type GenerationJob } from "@/lib/generation-jobs";
import { LINKED_RECOMMENDATION_SQL } from "@/lib/sofi-generate";
import { handleError, jsonError, rateLimited } from "@/lib/http";
import { savedRecommendationBody } from "@/lib/recommendation-view";
import { requireExistingSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ requestId: string }> };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function completedBody(row: Record<string, unknown>, job: GenerationJob, trials: unknown[]) {
  const saved = savedRecommendationBody(row, trials);
  const payload = isRecord(row.ai_payload) ? row.ai_payload : {};
  return {
    ...saved,
    status: "generated",
    activities: Array.isArray(payload.activities) ? payload.activities : [],
    requestId: job.clientRequestId,
    jobStatus: "completed",
    replayed: true,
    stageTimings: job.stageTimings,
  };
}

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const session = await requireExistingSession(request);
    if ("error" in session) return session.error;
    const limited = await abuseGuard.guardRead(session.sessionId);
    if (!limited.ok) return rateLimited(limited.retryAfterMs);
    const { requestId: rawRequestId } = await context.params;
    const parsed = parseIdempotencyKey(rawRequestId);
    if (!parsed.ok || !parsed.key) return jsonError("Generation job not found", 404);

    const found = await query(READ_JOB_SQL, [session.sessionId, parsed.key]);
    const row = found.rows[0];
    if (!row || (row.status !== "pending" && row.status !== "running" && row.status !== "completed" && row.status !== "failed")) {
      return jsonError("Generation job not found", 404);
    }
    const job: GenerationJob = {
      id: String(row.id),
      sessionId: String(row.session_id),
      clientRequestId: String(row.client_request_id),
      inputHash: String(row.input_hash),
      status: row.status,
      recommendationId: row.recommendation_id == null ? null : String(row.recommendation_id),
      errorCode: typeof row.error_code === "string" ? row.error_code : null,
      stageTimings: isRecord(row.stage_timings) ? row.stage_timings : {},
      attemptCount: typeof row.attempt_count === "number" ? row.attempt_count : 0,
      lockedBy: null,
      lockedUntil: null,
    };

    let recommendationId = job.recommendationId;
    if (!recommendationId) {
      const linked = await query(LINKED_RECOMMENDATION_SQL, [job.id, session.sessionId]);
      recommendationId = linked.rows[0]?.id == null ? null : String(linked.rows[0].id);
    }
    const access = publicJobAccess(job.status, recommendationId);
    if (access === "pending") {
      // Агрегированная позиция собственной задачи без выдачи других сессий.
      let queuePosition: number | null = null;
      let activeJobs = 0;
      if (job.status === "pending") {
        const ahead = await query(`SELECT
          count(*) FILTER (WHERE status = 'pending' AND (created_at, id) <= ($1::timestamptz, $2::uuid))::int AS position,
          count(*) FILTER (WHERE status = 'running' AND locked_until >= now())::int AS active_jobs
          FROM generation_jobs
          WHERE status IN ('pending', 'running')`, [row.created_at, job.id]);
        queuePosition = Math.max(1, Number(ahead.rows[0]?.position ?? 1));
        activeJobs = Number(ahead.rows[0]?.active_jobs ?? 0);
      }
      const capacity = generationCapacity();
      return NextResponse.json({
        requestId: job.clientRequestId,
        jobStatus: job.status,
        status: "in_progress",
        retryAfterMs: job.status === "pending" ? 5000 : 2000,
        queuePosition,
        estimatedWaitSeconds: queuePosition === null ? 0 : approximateQueueWait(queuePosition, capacity.concurrency, capacity.estimateSeconds, activeJobs),
        estimateIsApproximate: true,
        stageTimings: job.stageTimings,
      }, { status: 202 });
    }
    if (access === "failed") {
      return jsonError("AI service request failed", 502, {
        requestId: job.clientRequestId,
        jobStatus: "failed",
        errorCode: publicErrorCode(job.errorCode ?? "pipeline_failed"),
      });
    }
    if (access !== "saved" || !recommendationId) {
      return jsonError("AI service request failed", 502, {
        requestId: job.clientRequestId,
        jobStatus: "failed",
        errorCode: "incomplete_result",
      });
    }
    const saved = await loadOwnedRecommendation(query, recommendationId, session.sessionId);
    if (!saved) return jsonError("Generation job not found", 404);
    if (saved.empty_senior) {
      return jsonError("Incomplete recommendation", 502, {
        requestId: job.clientRequestId, jobStatus: "failed", errorCode: "incomplete_result",
      });
    }
    if (job.status !== "completed") {
      await recoverInactiveGenerationJob(query, {
        jobId: job.id,
        sessionId: session.sessionId,
        recommendationId,
        stageTimings: job.stageTimings,
      }).catch((error: unknown) => {
        console.error("generation job completion was not recorded", error instanceof Error ? error.name : "unknown");
      });
    }
    const trialIds = Array.isArray(saved.trial_ids) ? saved.trial_ids : [];
    const trials = trialIds.length === 0 ? [] : (await query(
      `SELECT id, title, LEFT(COALESCE(description, ''), 220) AS description,
              format, duration_minutes, municipality, cost, profession_id, source_url
       FROM professional_trials WHERE id = ANY($1::uuid[])`,
      [trialIds]
    )).rows;
    return NextResponse.json(completedBody(saved, { ...job, status: "completed", recommendationId }, trials));
  } catch (error) {
    if (isMissingSchemaError(error)) {
      return jsonError("Database schema is outdated. Run npm run db:migrate", 503);
    }
    return handleError(error);
  }
}
