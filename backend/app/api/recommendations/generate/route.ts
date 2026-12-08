import { NextRequest, NextResponse } from "next/server";
import { generationCapacity } from "@/lib/generation-capacity";

import { isMissingSchemaError, pool, query } from "@/lib/db";
import { generationBudgetApplies, parseIdempotencyKey, readGenerationJob } from "@/lib/generation-jobs";
import { handleError, jsonError } from "@/lib/http";
import { countMetric, logEvent } from "@/lib/observe";
import { executeGenerate } from "@/lib/sofi-generate";
import { limitedPipeline } from "@/lib/limited-pipeline";
import { consumeLimit } from "@/lib/request-limits";
import { requireExistingSession } from "@/lib/session";
import { readJsonBody } from "@/lib/read-json-body";
import { generateRecommendationsSchema } from "@/lib/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const idempotency = parseIdempotencyKey(request.headers.get("idempotency-key"));
    if (!idempotency.ok) {
      return jsonError("Idempotency-Key must be a UUID", 400);
    }

    const session = await requireExistingSession(request);
    if ("error" in session) {
      return session.error;
    }
    const body = generateRecommendationsSchema.parse(await readJsonBody(request, 32 * 1024, true));
    const bvbImportId = body.importId ?? body.bvbImportId;
    let requestId = idempotency.key;
    if (bvbImportId && requestId) {
      const [{ reserveBvbAnalysis }, { inImportTransaction }] = await Promise.all([
        import("@/lib/bvb/analysis-recovery"), import("@/lib/bvb/recovery"),
      ]);
      const clientKey = requestId;
      const reservation = await inImportTransaction(() => pool.connect(), (sql) =>
        reserveBvbAnalysis(sql, session.sessionId, bvbImportId, clientKey, false));
      if (reservation.code === "import_not_found") return jsonError("Import not found", 404, { code: reservation.code });
      // Preserve the generation API's existing clarification error and missingQuestionIds.
      if (reservation.requestId) requestId = reservation.requestId;
    }
    let spendBudget = true;
    if (requestId) {
      const existingJob = await readGenerationJob(query, session.sessionId, requestId);
      spendBudget = generationBudgetApplies(existingJob?.status);
    }
    if (spendBudget) {
      await consumeLimit(query, "generate:global", 60, generationCapacity().globalPerMinute);
      await consumeLimit(query, "generate:session:" + session.sessionId, 60, generationCapacity().sessionPerMinute);
    }
    const started = Date.now();
    const outcome = await executeGenerate({
      sessionId: session.sessionId,
      body,
      idempotencyKey: requestId,
      bvbImportId,
      queueEnabled: process.env.GENERATION_WORKER_ENABLED === "true",
      deps: {
        query,
        connect: () => pool.connect(),
        pipeline: limitedPipeline,
        modelName: process.env.LLM_MODEL ?? process.env.AI_MODEL ?? "sofi",
      },
    });
    if (!outcome.ok) {
      countMetric(`generation_${outcome.status}`);
      logEvent("generation_result", {
        requestId,
        httpStatus: outcome.status,
        errorCode: outcome.details && typeof outcome.details === "object" && "errorCode" in outcome.details
          ? (outcome.details as { errorCode?: unknown }).errorCode
          : undefined,
        durationMs: Date.now() - started,
      });
      const response = jsonError(outcome.error, outcome.status, outcome.details);
      if (outcome.status === 429) response.headers.set("Retry-After", "15");
      return response;
    }

    logEvent("generation_result", {
      requestId,
      httpStatus: outcome.status,
      durationMs: Date.now() - started,
    });
    return NextResponse.json(outcome.body, { status: outcome.status });
  } catch (error) {
    if (isMissingSchemaError(error)) {
      return jsonError(
        "Database schema is outdated. Run npm run db:migrate",
        503
      );
    }
    return handleError(error);
  }
}
