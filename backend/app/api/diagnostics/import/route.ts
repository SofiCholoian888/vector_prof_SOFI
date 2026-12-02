import { NextRequest, NextResponse } from "next/server";

import { abuseGuard } from "@/lib/abuse-guard";
import { bvbV31Artifact } from "@/lib/bvb/adapter";
import { isPdfReadError } from "@/lib/bvb/parse";
import { bvbImportDetails, readGradeField, readProvenance, parseAndStoreImport } from "@/lib/bvb/store";
import { isMissingSchemaError, pool } from "@/lib/db";
import { handleError, jsonError, rateLimited } from "@/lib/http";
import { requireExistingSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(message: string, status: number, code: string) {
  return NextResponse.json({ error: message, code, details: { code } }, { status });
}

export async function POST(request: NextRequest) {
  const client = await connectOrNull();
  if (!client) return jsonError("Database schema is outdated. Run npm run db:migrate", 503);
  try {
    const session = await requireExistingSession(request);
    if ("error" in session) return session.error;
    const limited = await abuseGuard.guardWrite(session.sessionId);
    if (!limited.ok) return rateLimited(limited.retryAfterMs);

    const form = await request.formData();
    const grade = readGradeField(form.get("grade"));
    if (!grade.ok) {
      return fail(
        grade.code === "grade_required" ? "Confirmed school grade is required" : "School grade must be an integer from 6 to 11",
        422,
        grade.code,
      );
    }
    const provenance = readProvenance(form.get("gradeProvenance"));
    if (!provenance || provenance === "unknown") return fail("Grade provenance is not recognized", 422, "grade_invalid");
    const file = form.get("file");
    if (!(file instanceof File)) return fail("Only PDF uploads are accepted", 415, "unsupported_media_type");
    const bytes = new Uint8Array(await file.arrayBuffer());

    await client.query("BEGIN");
    const sql = (text: string, params?: unknown[]) => client.query(text, params);
    const stored = await parseAndStoreImport(sql, {
      sessionId: session.sessionId,
      bytes,
      declaredType: file.type || null,
      grade: grade.grade,
      provenance,
    });
    if (!stored.ok) {
      await client.query("ROLLBACK");
      return fail(stored.message, stored.status, stored.code);
    }
    await client.query("COMMIT");
    return NextResponse.json({
      importId: stored.importId,
      status: "completed",
      extractionStatus: stored.document.extraction_status,
      profileReadiness: stored.profileReadiness,
      profile: bvbV31Artifact(stored.document, []),
      ...bvbImportDetails(stored.document),
    }, { status: 201 });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (isPdfReadError(error)) return fail(error.message, error.httpStatus, error.code);
    if (isMissingSchemaError(error)) return jsonError("Database schema is outdated. Run npm run db:migrate", 503);
    return handleError(error);
  } finally {
    client.release();
  }
}

async function connectOrNull() {
  try {
    return await pool.connect();
  } catch (error) {
    if (isMissingSchemaError(error)) return null;
    throw error;
  }
}
