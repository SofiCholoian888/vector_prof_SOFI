import { NextResponse } from "next/server";
import { isMissingSchemaError, query } from "../db";
import { handleError, jsonError } from "../http";
import { extractionState, MAX_IMPORT_RETRIES } from "./recovery";
import { bvbImportDetails, readOwnedImport } from "./store";

export function importError(message: string, status: number, code: string) {
  return NextResponse.json({ error: message, code, details: { code } }, { status });
}

export function importException(error: unknown) {
  if (isMissingSchemaError(error)) return jsonError("Database schema is outdated. Run npm run db:migrate", 503);
  return handleError(error);
}

export async function importResponse(sessionId: string, importId: string, httpStatus = 200) {
  const state = await extractionState(query, sessionId, importId);
  if (!state) return importError("Import not found", 404, "import_not_found");
  const owned = state.has_artifact ? await readOwnedImport(query, sessionId, importId) : null;
  return NextResponse.json({
    importId,
    status: state.status,
    extractionStatus: owned?.extractionStatus ?? state.extraction_status,
    profileReadiness: owned?.profileReadiness ?? "insufficient_data",
    profile: owned?.artifact,
    preliminaryResult: owned?.preliminaryResult,
    clarificationStatus: owned?.clarificationStatus ?? "pending",
    confirmedGrade: state.confirmed_grade,
    extractionError: state.extraction_error ?? (state.status === "failed" ? "extraction_failed" : null),
    sourceExpiresAt: state.source_expires_at,
    extractionRetriesRemaining: Math.max(0, MAX_IMPORT_RETRIES - Number(state.retries)),
    ...(owned ? bvbImportDetails(owned.document) : {}),
  }, { status: httpStatus });
}
