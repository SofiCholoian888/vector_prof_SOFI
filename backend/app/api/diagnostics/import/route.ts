import { NextRequest } from "next/server";

import { abuseGuard } from "@/lib/abuse-guard";
import { importError, importException, importResponse } from "@/lib/bvb/import-http";
import { IMPORT_LIMITS } from "@/lib/bvb/contract";
import { isPdfReadError } from "@/lib/bvb/parse";
import { inImportTransaction, runQueuedExtraction, stageBvbUpload } from "@/lib/bvb/recovery";
import { readGradeField, readProvenance } from "@/lib/bvb/store";
import { pool, query } from "@/lib/db";
import { parseIdempotencyKey } from "@/lib/generation-jobs";
import { rateLimited } from "@/lib/http";
import { requireExistingSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const session = await requireExistingSession(request);
    if ("error" in session) return session.error;
    const limited = await abuseGuard.guardWrite(session.sessionId);
    if (!limited.ok) return rateLimited(limited.retryAfterMs);

    const form = await request.formData();
    const grade = readGradeField(form.get("grade"));
    if (!grade.ok) return importError("Confirmed school grade from 6 to 11 is required", 422, grade.code);
    const provenance = readProvenance(form.get("gradeProvenance"));
    if (!provenance || provenance === "unknown") return importError("Grade provenance is not recognized", 422, "grade_invalid");
    const uploadId = parseIdempotencyKey(request.headers.get("idempotency-key"));
    if (!uploadId.ok) return importError("Idempotency-Key must be a UUID", 400, "invalid_import_id");
    const file = form.get("file");
    if (!(file instanceof File)) return importError("Only PDF uploads are accepted", 415, "unsupported_media_type");
    if (file.size > IMPORT_LIMITS.maxBytes) return importError("PDF exceeds the size limit", 413, "file_too_large");

    const bytes = new Uint8Array(await file.arrayBuffer());
    const id = await inImportTransaction(() => pool.connect(), (sql) => stageBvbUpload(sql, {
      sessionId: session.sessionId, bytes, declaredType: file.type || null,
      grade: grade.grade, provenance, importId: uploadId.key ?? undefined,
    }));
    if (!id) return importError("Confirmed grade does not match the session profile", 409, "grade_conflict");
    const failure = await runQueuedExtraction(query, id);
    if (failure) return importError(failure.message, failure.httpStatus, failure.code);
    return await importResponse(session.sessionId, id, 201);
  } catch (error) {
    if (isPdfReadError(error)) return importError(error.message, error.httpStatus, error.code);
    return importException(error);
  }
}
