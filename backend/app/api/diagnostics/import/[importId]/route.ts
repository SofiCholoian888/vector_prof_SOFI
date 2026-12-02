import { NextRequest, NextResponse } from "next/server";

import { abuseGuard } from "@/lib/abuse-guard";
import { deleteOwnedImport } from "@/lib/bvb/store";
import { importResponse } from "@/lib/bvb/import-http";
import { parseIdempotencyKey } from "@/lib/generation-jobs";
import { isMissingSchemaError, pool } from "@/lib/db";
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
    if (!parseIdempotencyKey(importId).ok) return jsonError("Import not found", 404, { code: "import_not_found" });
    return await importResponse(session.sessionId, importId);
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
    if (!parseIdempotencyKey(importId).ok) return jsonError("Import not found", 404, { code: "import_not_found" });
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
