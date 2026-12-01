import { randomUUID } from "node:crypto";

import type { BvbImportDocument, ExtractionStatus, GradeProvenance } from "./contract.ts";
import { parseBvbPdf } from "./parse.ts";
import { prepareStoredBvbProfile } from "./adapter.ts";

export type Sql = (
  text: string,
  params?: unknown[],
) => Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }>;

export type ProfileReadiness =
  | "ready"
  | "ready_limited"
  | "needs_grade"
  | "needs_clarification"
  | "insufficient_data";

export function profileReadiness(
  extractionStatus: ExtractionStatus,
  grade: number | null,
  clarificationStatus: "pending" | "completed",
): ProfileReadiness {
  if (extractionStatus === "failed" || extractionStatus === "manual_review_required") return "insufficient_data";
  if (grade == null) return "needs_grade";
  if (clarificationStatus !== "completed") return "needs_clarification";
  if (extractionStatus === "parsed") return "ready";
  return "ready_limited";
}

export function readGradeField(value: unknown): { ok: true; grade: number } | { ok: false; code: "grade_required" | "grade_invalid" } {
  if (value == null || value === "") return { ok: false, code: "grade_required" };
  const grade = Number(value);
  if (!Number.isInteger(grade) || grade < 6 || grade > 11) return { ok: false, code: "grade_invalid" };
  return { ok: true, grade };
}

export function readProvenance(value: unknown): GradeProvenance | null {
  if (value == null || value === "") return "confirmed_by_user";
  if (value === "confirmed_by_user" || value === "school_system") return value;
  return null;
}

export async function parseAndStoreImport(
  sql: Sql,
  input: {
    sessionId: string;
    bytes: Uint8Array;
    declaredType: string | null;
    grade: number;
    provenance: Exclude<GradeProvenance, "unknown">;
  },
): Promise<
  | { ok: true; importId: string; document: BvbImportDocument; profileReadiness: ProfileReadiness }
  | { ok: false; status: number; code: string; message: string }
> {
  const existing = await sql("SELECT school_grade FROM profiles WHERE session_id = $1", [input.sessionId]);
  const storedGrade = existing.rows[0]?.school_grade;
  if (typeof storedGrade === "number" && storedGrade !== input.grade) {
    return {
      ok: false,
      status: 409,
      code: "grade_conflict",
      message: "Confirmed grade does not match the session profile",
    };
  }
  const document = await parseBvbPdf({
    bytes: input.bytes,
    declaredType: input.declaredType,
    uploadId: randomUUID(),
    fileName: null,
    grade: input.grade,
    gradeProvenance: input.provenance,
  });
  const inserted = await sql(
    `INSERT INTO bvb_imports (
       session_id, confirmed_grade, grade_provenance, source_system,
       extraction_status, assessment_type, profile
     )
     VALUES ($1, $2, $3, 'bilet_v_budushchee', $4, $5, $6::jsonb)
     RETURNING id`,
    [
      input.sessionId,
      input.grade,
      input.provenance,
      document.extraction_status,
      document.assessment_type,
      JSON.stringify(document),
    ],
  );
  await sql(
    `INSERT INTO profiles (session_id, school_grade)
     VALUES ($1, $2)
     ON CONFLICT (session_id) DO UPDATE
     SET school_grade = COALESCE(profiles.school_grade, EXCLUDED.school_grade)`,
    [input.sessionId, input.grade],
  );
  const importId = String(inserted.rows[0]?.id ?? "");
  return {
    ok: true,
    importId,
    document,
    profileReadiness: profileReadiness(document.extraction_status, input.grade, "pending"),
  };
}

export async function readOwnedImport(sql: Sql, sessionId: string, importId: string) {
  const result = await sql(
    `SELECT id, profile, clarification_status, extraction_status, confirmed_grade
     FROM bvb_imports
     WHERE id = $1 AND session_id = $2`,
    [importId, sessionId],
  );
  const row = result.rows[0];
  if (!row) return null;
  const answers = await sql(
    `SELECT question_id, answer
     FROM bvb_import_clarification_answers
     WHERE import_id = $1
     ORDER BY question_id`,
    [importId],
  );
  const document = row.profile as BvbImportDocument;
  const clarificationStatus = row.clarification_status === "completed" ? "completed" : "pending";
  const readiness = profileReadiness(document.extraction_status, numberOrNull(row.confirmed_grade), clarificationStatus);
  const interpreted = clarificationStatus === "completed" && readiness !== "insufficient_data"
    ? prepareStoredBvbProfile(document, answers.rows.map((answer) => ({ questionId: String(answer.question_id), answer: answer.answer })), "")
    : null;
  return {
    importId: String(row.id),
    document: { ...document, clarification_status: clarificationStatus, clarification_answers: answers.rows },
    clarificationStatus,
    extractionStatus: document.extraction_status,
    profileReadiness: clarificationStatus === "pending" || readiness === "needs_grade" ? readiness
      : interpreted?.readiness === "ready" ? "ready"
      : interpreted?.readiness === "limited" ? "ready_limited" : "insufficient_data",
  };
}

export async function deleteOwnedImport(sql: Sql, sessionId: string, importId: string): Promise<boolean> {
  const result = await sql("DELETE FROM bvb_imports WHERE id = $1 AND session_id = $2", [importId, sessionId]);
  return (result.rowCount ?? 0) > 0;
}

export async function saveOwnedClarifications(
  sql: Sql,
  sessionId: string,
  importId: string,
  answers: Array<{ questionId: string; answer: unknown }>,
): Promise<boolean> {
  const owned = await sql("SELECT id FROM bvb_imports WHERE id = $1 AND session_id = $2", [importId, sessionId]);
  if (!owned.rowCount) return false;
  await sql("DELETE FROM bvb_import_clarification_answers WHERE import_id = $1", [importId]);
  for (const item of answers) {
    await sql(
      `INSERT INTO bvb_import_clarification_answers (import_id, question_id, answer)
       VALUES ($1, $2, $3::jsonb)`,
      [importId, item.questionId, JSON.stringify(item.answer)],
    );
  }
  await sql(
    `UPDATE bvb_imports
     SET clarification_status = 'completed', updated_at = now()
     WHERE id = $1 AND session_id = $2`,
    [importId, sessionId],
  );
  return true;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}
