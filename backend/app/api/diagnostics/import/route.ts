import { NextRequest, NextResponse } from "next/server";

import { abuseGuard } from "@/lib/abuse-guard";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { isPdfReadError, parseBvbPdfWithGrade } from "@/lib/bvb/parse";
import { IMPORT_LIMITS } from "@/lib/bvb/contract";
import { readGradeField, readProvenance, parseAndStoreImport } from "@/lib/bvb/store";
import { isMissingSchemaError, pool } from "@/lib/db";
import { handleError, jsonError, rateLimited } from "@/lib/http";
import { requireExistingSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(message: string, status: number, code: string) {
  return NextResponse.json({ error: message, code, details: { code } }, { status });
}

export async function POST(request: NextRequest) {
  let client: PoolClient | undefined;
  let transaction = false;
  try {
    const session = await requireExistingSession(request);
    if ("error" in session) return session.error;
    const limited = await abuseGuard.guardWrite(session.sessionId);
    if (!limited.ok) return rateLimited(limited.retryAfterMs);

    const form = await request.formData();
    const grade = readGradeField(form.get("grade"));
    if (!grade.ok && grade.code === "grade_invalid") {
      return fail("School grade must be an integer from 6 to 11", 422, grade.code);
    }
    const provenance = readProvenance(form.get("gradeProvenance"));
    if (!provenance || provenance === "unknown") return fail("Grade provenance is not recognized", 422, "grade_invalid");
    const file = form.get("file");
    if (!(file instanceof File)) return fail("Only PDF uploads are accepted", 415, "unsupported_media_type");
    if (file.size > IMPORT_LIMITS.maxBytes) return fail("PDF exceeds the file size limit", 413, "file_too_large");
    const bytes = new Uint8Array(await file.arrayBuffer());
    // Parsing is independent of database writes; do not hold a pool client or transaction while decoding a PDF.
    const selectedGrade = grade.ok ? grade.grade : null;
    const { document, documentGrade } = await parseBvbPdfWithGrade({
      bytes, declaredType: file.type || null, uploadId: randomUUID(), grade: selectedGrade, gradeProvenance: provenance,
    });
    const connected = await pool.connect();
    client = connected;
    await connected.query("BEGIN");
    transaction = true;
    const sql = (text: string, params?: unknown[]) => connected.query(text, params);
    const stored = await parseAndStoreImport(sql, {
      sessionId: session.sessionId,
      bytes,
      declaredType: file.type || null,
      grade: selectedGrade,
      documentGrade,
      provenance,
      parsedDocument: document,
    });
    if (!stored.ok) {
      await connected.query("ROLLBACK");
      transaction = false;
      return fail(stored.message, stored.status, stored.code);
    }
    await connected.query("COMMIT");
    transaction = false;
    return NextResponse.json({
      importId: stored.importId,
      status: "completed",
      extractionStatus: stored.document.extraction_status,
      profileReadiness: stored.profileReadiness,
      documentGrade: stored.documentGrade,
      profileGrade: stored.profileGrade,
      profile: stored.document,
    }, { status: 201 });
  } catch (error) {
    if (transaction && client) await client.query("ROLLBACK").catch(() => undefined);
    if (isPdfReadError(error)) return fail(error.message, error.httpStatus, error.code);
    if (isMissingSchemaError(error)) return jsonError("Database schema is outdated. Run npm run db:migrate", 503);
    return handleError(error);
  } finally {
    client?.release();
  }
}

