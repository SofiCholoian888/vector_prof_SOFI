import { NextRequest, NextResponse } from "next/server";

import { abuseGuard } from "@/lib/abuse-guard";
import { confirmOwnedImportGrade, deleteOwnedImport, readGradeField, readOwnedImport } from "@/lib/bvb/store";
import { isMissingSchemaError, pool, query } from "@/lib/db";
import { handleError, jsonError, rateLimited } from "@/lib/http";
import { requireExistingSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ importId: string }> };

export async function GET(request: NextRequest, context: Context) {
  try {
    const session = await requireExistingSession(request);
    if ("error" in session) return session.error;
    const { importId } = await context.params;
    const owned = await readOwnedImport(query, session.sessionId, importId);
    if (!owned) return jsonError("Import not found", 404, { code: "import_not_found" });
    return NextResponse.json({
      importId: owned.importId,
      status: "completed",
      extractionStatus: owned.extractionStatus,
      profileReadiness: owned.profileReadiness,
      documentGrade: owned.documentGrade,
      profileGrade: owned.profileGrade,
      profile: owned.document,
    });
  } catch (error) {
    if (isMissingSchemaError(error)) return jsonError("Database schema is outdated. Run npm run db:migrate", 503);
    return handleError(error);
  }
}

export async function PATCH(request: NextRequest, context: Context) {
  try {
    const session = await requireExistingSession(request);
    if ("error" in session) return session.error;
    const limited = await abuseGuard.guardWrite(session.sessionId);
    if (!limited.ok) return rateLimited(limited.retryAfterMs);
    const body = await request.json() as { grade?: unknown } | null;
    const grade = readGradeField(body?.grade);
    if (!grade.ok) return jsonError("School grade is required", 422, { code: grade.code });
    const { importId } = await context.params;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const sql = (text: string, params?: unknown[]) => client.query(text, params);
      const confirmation = await confirmOwnedImportGrade(sql, session.sessionId, importId, grade.grade);
      if (confirmation === "not_found") {
        await client.query("ROLLBACK");
        return jsonError("Import not found", 404, { code: "import_not_found" });
      }
      if (confirmation !== "confirmed") {
        await client.query("ROLLBACK");
        return confirmation === "conflict"
          ? jsonError("Grade conflict", 409, { code: "grade_conflict" })
          : jsonError("Document lacks diagnostic results", 422, { code: "insufficient_data" });
      }
      const owned = await readOwnedImport(sql, session.sessionId, importId);
      await client.query("COMMIT");
      return NextResponse.json({
        importId,
        status: "completed",
        extractionStatus: owned?.extractionStatus,
        profileReadiness: owned?.profileReadiness,
        profileGrade: owned?.profileGrade,
        profile: owned?.document,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    if (error instanceof SyntaxError) return jsonError("Request body must be valid JSON");
    if (isMissingSchemaError(error)) return jsonError("Database schema is outdated. Run npm run db:migrate", 503);
    return handleError(error);
  }
}

export async function DELETE(request: NextRequest, context: Context) {
  try {
    const session = await requireExistingSession(request);
    if ("error" in session) return session.error;
    const limited = await abuseGuard.guardWrite(session.sessionId);
    if (!limited.ok) return rateLimited(limited.retryAfterMs);
    const { importId } = await context.params;
    const client = await pool.connect();
    try {
      const deleted = await deleteOwnedImport(
        (text, params) => client.query(text, params),
        session.sessionId,
        importId,
      );
      if (!deleted) return jsonError("Import not found", 404, { code: "import_not_found" });
      return NextResponse.json({ importId, status: "deleted" });
    } finally {
      client.release();
    }
  } catch (error) {
    if (isMissingSchemaError(error)) return jsonError("Database schema is outdated. Run npm run db:migrate", 503);
    return handleError(error);
  }
}
