import { NextRequest, NextResponse } from "next/server";
import { abuseGuard } from "@/lib/abuse-guard";
import { isMissingSchemaError, query } from "@/lib/db";
import { handleError, jsonError, rateLimited } from "@/lib/http";
import { requireExistingSession } from "@/lib/session";
import { readUnifiedWithProgress, removeUnifiedItem, removeUnifiedItemSchema, updateUnifiedProgress, updateUnifiedProgressSchema } from "@/lib/unified-education-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const session = await requireExistingSession(request);
    if ("error" in session) return session.error;
    const limited = await abuseGuard.guardRead(session.sessionId);
    if (!limited.ok) return rateLimited(limited.retryAfterMs);
    const items = await readUnifiedWithProgress(query, session.sessionId, session.accountId);
    return NextResponse.json({items}, {headers:{"Cache-Control":"no-store"}});
  } catch (error) {
    if (isMissingSchemaError(error)) return jsonError("Database schema is outdated. Run npm run db:migrate", 503);
    return handleError(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const session = await requireExistingSession(request);
    if ("error" in session) return session.error;
    const limited = await abuseGuard.guardWrite(session.sessionId);
    if (!limited.ok) return rateLimited(limited.retryAfterMs);
    let body: unknown;
    try { body = await request.json(); } catch { return jsonError("Request body must be valid JSON", 400); }
    const parsed = removeUnifiedItemSchema.safeParse(body);
    if (!parsed.success) return handleError(parsed.error);
    if (!await removeUnifiedItem(query, session.sessionId, parsed.data, session.accountId)) {
      return jsonError("Education route version conflict", 409);
    }
    return NextResponse.json({removed:true}, {headers:{"Cache-Control":"no-store"}});
  } catch (error) {
    if (isMissingSchemaError(error)) return jsonError("Database schema is outdated. Run npm run db:migrate", 503);
    return handleError(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const session = await requireExistingSession(request);
    if ("error" in session) return session.error;
    const limited = await abuseGuard.guardWrite(session.sessionId);
    if (!limited.ok) return rateLimited(limited.retryAfterMs);
    let body: unknown;
    try { body = await request.json(); } catch { return jsonError("Request body must be valid JSON", 400); }
    const parsed = updateUnifiedProgressSchema.safeParse(body);
    if (!parsed.success) return handleError(parsed.error);
    if (!await updateUnifiedProgress(query, session.sessionId, parsed.data, session.accountId)) {
      return jsonError("Education route version conflict", 409);
    }
    return NextResponse.json({updated:true}, {headers:{"Cache-Control":"no-store"}});
  } catch (error) {
    if (isMissingSchemaError(error)) return jsonError("Database schema is outdated. Run npm run db:migrate", 503);
    return handleError(error);
  }
}
