import { NextRequest } from "next/server";

import { abuseGuard } from "@/lib/abuse-guard";
import { readOwnedImport } from "@/lib/bvb/store";
import { isMissingSchemaError, query } from "@/lib/db";
import { handleError, jsonError, rateLimited } from "@/lib/http";
import { requireExistingSession } from "@/lib/session";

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
    const owned = await readOwnedImport(query, session.sessionId, importId);
    if (!owned) return jsonError("Import not found", 404, { code: "import_not_found" });
    return jsonError("The source PDF is not stored and cannot be parsed again", 409, { code: "source_file_expired" });
  } catch (error) {
    if (isMissingSchemaError(error)) return jsonError("Database schema is outdated. Run npm run db:migrate", 503);
    return handleError(error);
  }
}
