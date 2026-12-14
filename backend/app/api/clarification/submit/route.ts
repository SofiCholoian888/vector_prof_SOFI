import { NextRequest, NextResponse } from "next/server";

import { abuseGuard } from "@/lib/abuse-guard";
import {
  saveClarificationAnswers,
  validateClarificationAnswers,
} from "@/lib/clarification";
import { pool, query } from "@/lib/db";
import { handleError, jsonError, rateLimited } from "@/lib/http";
import { clarificationSubmitSchema } from "@/lib/schemas";
import { requireExistingSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const session = await requireExistingSession(request);
    if ("error" in session) {
      return session.error;
    }
    const limited = await abuseGuard.guardWrite(session.sessionId);
    if (!limited.ok) return rateLimited(limited.retryAfterMs);

    const parsed = clarificationSubmitSchema.safeParse(await request.json());
    if (!parsed.success) {
      return handleError(parsed.error);
    }

    const errors = validateClarificationAnswers(parsed.data.answers);
    if (errors.length > 0) {
      return jsonError("Invalid clarification answers", 422, errors);
    }

    const latestDiagnostic = await query(
      `SELECT id
       FROM diagnostics
       WHERE session_id = $1
       ${parsed.data.diagnosticId ? "AND id = $2" : ""}
       ORDER BY submitted_at DESC, id DESC
       LIMIT 1`,
      parsed.data.diagnosticId ? [session.sessionId, parsed.data.diagnosticId] : [session.sessionId]
    );

    if (latestDiagnostic.rowCount === 0) {
      return jsonError(
        "Complete the diagnostic before submitting clarification answers",
        409
      );
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const clarificationId = await saveClarificationAnswers(client, {
        sessionId: session.sessionId,
        diagnosticId: latestDiagnostic.rows[0]?.id ?? null,
        answers: parsed.data.answers,
      });
      await client.query("COMMIT");

      return NextResponse.json(
        {
          clarificationId,
          savedAnswers: parsed.data.answers.length,
          status: "submitted",
        },
        { status: 201 }
      );
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    if (error instanceof SyntaxError) {
      return jsonError("Request body must be valid JSON");
    }
    return handleError(error);
  }
}
