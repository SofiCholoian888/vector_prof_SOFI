import { NextRequest, NextResponse } from "next/server";

import { abuseGuard } from "@/lib/abuse-guard";
import { checkBvbClarifications } from "@/lib/bvb/clarifications";
import { profileReadiness, readOwnedImport, saveOwnedClarifications } from "@/lib/bvb/store";
import { isMissingSchemaError, pool } from "@/lib/db";
import { handleError, jsonError, rateLimited } from "@/lib/http";
import { requireExistingSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ importId: string }> };

export async function POST(request: NextRequest, context: Context) {
  const client = await pool.connect();
  try {
    const session = await requireExistingSession(request);
    if ("error" in session) return session.error;
    const limited = await abuseGuard.guardWrite(session.sessionId);
    if (!limited.ok) return rateLimited(limited.retryAfterMs);
    const body = await request.json() as { answers?: Array<{ questionId: string; answer: unknown }> };
    const answers = Array.isArray(body.answers) ? body.answers : null;
    if (!answers) return jsonError("Validation failed", 422, { code: "clarifications_incomplete" });
    const checked = checkBvbClarifications(answers);
    if (!checked.ok) {
      return jsonError(checked.message, checked.status, {
        code: checked.code,
        missingQuestionIds: checked.missingQuestionIds,
      });
    }
    const { importId } = await context.params;
    await client.query("BEGIN");
    const sql = (text: string, params?: unknown[]) => client.query(text, params);
    const saved = await saveOwnedClarifications(sql, session.sessionId, importId, checked.answers);
    if (!saved) {
      await client.query("ROLLBACK");
      return jsonError("Import not found", 404, { code: "import_not_found" });
    }
    await client.query("COMMIT");
    const owned = await readOwnedImport(sql, session.sessionId, importId);
    return NextResponse.json({
      importId,
      status: "completed",
      extractionStatus: owned?.extractionStatus ?? "failed",
      profileReadiness: owned?.profileReadiness ?? profileReadiness("failed", null, "pending"),
      clarificationStatus: "completed",
    });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (error instanceof SyntaxError) return jsonError("Request body must be valid JSON");
    if (isMissingSchemaError(error)) return jsonError("Database schema is outdated. Run npm run db:migrate", 503);
    return handleError(error);
  } finally {
    client.release();
  }
}
