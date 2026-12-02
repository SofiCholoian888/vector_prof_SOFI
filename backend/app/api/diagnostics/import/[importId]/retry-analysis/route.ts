import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { abuseGuard } from "@/lib/abuse-guard";
import { reserveBvbAnalysis } from "@/lib/bvb/analysis-recovery";
import { importError, importException } from "@/lib/bvb/import-http";
import { inImportTransaction } from "@/lib/bvb/recovery";
import { pool, query } from "@/lib/db";
import { parseIdempotencyKey, readGenerationJob } from "@/lib/generation-jobs";
import { generationCapacity } from "@/lib/generation-capacity";
import { rateLimited } from "@/lib/http";
import { limitedPipeline } from "@/lib/limited-pipeline";
import { consumeLimit } from "@/lib/request-limits";
import { requireExistingSession } from "@/lib/session";
import { executeGenerate } from "@/lib/sofi-generate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ importId: string }> };

export async function POST(request: NextRequest, context: Context) {
  try {
    const session = await requireExistingSession(request);
    if ("error" in session) return session.error;
    const limited = await abuseGuard.guardWrite(session.sessionId);
    if (!limited.ok) return rateLimited(limited.retryAfterMs);
    const { importId } = await context.params;
    if (!parseIdempotencyKey(importId).ok) return importError("Import not found", 404, "import_not_found");
    const key = parseIdempotencyKey(request.headers.get("idempotency-key"));
    if (!key.ok) return importError("Idempotency-Key must be a UUID", 400, "invalid_import_id");
    const reservation = await inImportTransaction(() => pool.connect(), (sql) =>
      reserveBvbAnalysis(sql, session.sessionId, importId, key.key ?? randomUUID(), true));
    if (reservation.code === "import_not_found") return importError("Import not found", 404, reservation.code);
    if (reservation.code === "insufficient_data") return importError("The imported profile is not ready", 422, reservation.code);
    if (reservation.code === "retry_limit_exceeded") return importError("Analysis retry limit exceeded", 409, reservation.code);
    const requestId = reservation.requestId;
    if (!reservation.existing) {
      await consumeLimit(query, "generate:global", 60, generationCapacity().globalPerMinute);
      await consumeLimit(query, "generate:session:" + session.sessionId, 60, generationCapacity().sessionPerMinute);
      const outcome = await executeGenerate({
        sessionId: session.sessionId, bvbImportId: importId, body: {}, idempotencyKey: requestId,
        queueEnabled: process.env.GENERATION_WORKER_ENABLED === "true",
        deps: { query, connect: () => pool.connect(), pipeline: limitedPipeline,
          modelName: process.env.LLM_MODEL ?? process.env.AI_MODEL ?? "sofi" },
      });
      // A persisted failed job can be recovered or retried through the same job status UI.
      if (!outcome.ok && !await readGenerationJob(query, session.sessionId, requestId)) {
        return importError(outcome.error, outcome.status, outcome.status === 429 ? "rate_limited" : "analysis_failed");
      }
    }
    return NextResponse.json({ importId, status: "queued", requestId }, { status: 201 });
  } catch (error) {
    return importException(error);
  }
}
