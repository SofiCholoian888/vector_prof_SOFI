import { NextRequest, NextResponse } from "next/server";

import { abuseGuard } from "@/lib/abuse-guard";
import { bvbImportDetails, deleteOwnedImport, readOwnedImport } from "@/lib/bvb/store";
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
      profile: owned.artifact,
      preliminaryResult: owned.preliminaryResult,
      ...bvbImportDetails(owned.document),
    });
  } catch (error) {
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
