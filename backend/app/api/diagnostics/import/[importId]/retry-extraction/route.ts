import { after, NextRequest, NextResponse } from "next/server";
import { abuseGuard } from "@/lib/abuse-guard";
import { IMPORT_LIMITS } from "@/lib/bvb/contract";
import { importError, importException, importResponse } from "@/lib/bvb/import-http";
import { isPdfReadError } from "@/lib/bvb/parse";
import { assertPdfUpload } from "@/lib/bvb/pdf-document";
import { inImportTransaction, queueExtractionRetry, runQueuedExtraction } from "@/lib/bvb/recovery";
import { pool, query } from "@/lib/db";
import { parseIdempotencyKey } from "@/lib/generation-jobs";
import { rateLimited } from "@/lib/http";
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
    if (!parseIdempotencyKey(importId).ok) return importError("Import not found", 404, "import_not_found");
    const key = parseIdempotencyKey(request.headers.get("idempotency-key"));
    if (!key.ok) return importError("Idempotency-Key must be a UUID", 400, "invalid_import_id");
    let replacement: Uint8Array | undefined;
    if (request.headers.get("content-type")?.startsWith("multipart/form-data")) {
      const file = (await request.formData()).get("file");
      if (!(file instanceof File)) return importError("Only PDF uploads are accepted", 415, "unsupported_media_type");
      if (file.size > IMPORT_LIMITS.maxBytes) return importError("PDF exceeds the size limit", 413, "file_too_large");
      replacement = new Uint8Array(await file.arrayBuffer());
      assertPdfUpload(replacement, file.type);
    }
    const state = await inImportTransaction(() => pool.connect(), (sql) => queueExtractionRetry(sql, session.sessionId, importId, replacement, key.key));
    if (state === "import_not_found") return importError("Import not found", 404, state);
    if (state === "source_file_expired") return importError("The source PDF expired", 409, state);
    if (state === "retry_limit_exceeded") return importError("Extraction retry limit exceeded", 409, state);
    if (state === "completed") return await importResponse(session.sessionId, importId, 201);
    after(async () => { await runQueuedExtraction(query, importId); });
    return NextResponse.json({ importId, status: "queued" }, { status: 201 });
  } catch (error) {
    if (isPdfReadError(error)) return importError(error.message, error.httpStatus, error.code);
    return importException(error);
  }
}
