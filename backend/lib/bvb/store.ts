import { randomUUID } from "node:crypto";

import type { BvbImportDocument, GradeProvenance, ProfileReadiness } from "./contract.ts";
import { parseBvbPdf } from "./parse.ts";
import { attachV31Fields, deriveBvbV31Readiness, liveAnswerToV31 } from "./v31.ts";

export type Sql = (
  text: string,
  params?: unknown[],
) => Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }>;

export type { ProfileReadiness };

export function profileReadiness(document: BvbImportDocument): ProfileReadiness {
  return deriveBvbV31Readiness(document);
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
    grade: number | null;
    provenance: GradeProvenance;
    documentGrade?: number | null;
    parsedDocument?: BvbImportDocument;
  },
): Promise<
  | { ok: true; importId: string; document: BvbImportDocument; profileReadiness: ProfileReadiness; documentGrade: number | null; profileGrade: number | null }
  | { ok: false; status: number; code: string; message: string }
> {
  // The route runs this work in a transaction. Serialize grade writes for this session.
  await sql("SELECT id FROM sessions WHERE id = $1 FOR UPDATE", [input.sessionId]);
  const storedGrade = await readProfileGrade(sql, input.sessionId);
  const documentGrade = input.documentGrade ?? null;
  const automatic = input.grade === null;
  if (automatic && documentGrade !== null && documentGrade < 6) {
    return { ok: false, status: 422, code: "grade_unsupported", message: "School grade is outside the import age range" };
  }
  if (!automatic && storedGrade !== null && storedGrade !== input.grade) {
    return { ok: false, status: 409, code: "grade_conflict", message: "Confirmed grade does not match the session profile" };
  }
  const grade = automatic && storedGrade !== null && documentGrade !== storedGrade
    ? null
    : input.grade ?? documentGrade;
  const provenance = grade === null ? "unknown" : automatic ? "school_system" : input.provenance;
  const parsed = input.parsedDocument ?? await parseBvbPdf({
    bytes: input.bytes,
    declaredType: input.declaredType,
    uploadId: randomUUID(),
    fileName: null,
    grade,
    gradeProvenance: provenance,
  });
  const document = withGrade(parsed, grade ?? documentGrade, provenance);
  if (grade !== null && !await setProfileGrade(sql, input.sessionId, grade)) {
    return { ok: false, status: 409, code: "grade_conflict", message: "Confirmed grade does not match the session profile" };
  }
  const inserted = await sql(
    `INSERT INTO bvb_imports (
       session_id, confirmed_grade, grade_provenance, source_system,
       extraction_status, assessment_type, profile
     )
     VALUES ($1, $2, $3, 'bilet_v_budushchee', $4, $5, $6::jsonb)
     RETURNING id`,
    [
      input.sessionId,
      grade,
      provenance,
      document.extraction_status,
      document.assessment_type,
      JSON.stringify(document),
    ],
  );
  const importId = String(inserted.rows[0]?.id ?? "");
  return {
    ok: true,
    importId,
    document,
    profileReadiness: profileReadiness(document),
    documentGrade,
    profileGrade: storedGrade ?? grade,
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
  const confirmedGrade = numberOrNull(row.confirmed_grade);
  const answers = await sql(
    `SELECT question_id, answer
     FROM bvb_import_clarification_answers
     WHERE import_id = $1
     ORDER BY question_id`,
    [importId],
  );
  const stored = row.profile as BvbImportDocument;
  const clarificationStatus = row.clarification_status === "completed" ? "completed" : "pending";
  const clarification_answers = answers.rows.map((item) => liveAnswerToV31(String(item.question_id ?? ""), item.answer));
  const document = attachV31Fields({
    ...stored,
    student_context: {
      ...stored.student_context,
      grade: confirmedGrade ?? stored.student_context.grade,
    },
    clarification_status: clarificationStatus,
    clarification_answers,
  });
  return {
    importId: String(row.id),
    document,
    clarificationStatus,
    extractionStatus: document.extraction_status,
    profileReadiness: profileReadiness(document),
    documentGrade: confirmedGrade === null ? stored.student_context.grade : null,
    profileGrade: confirmedGrade ?? await readProfileGrade(sql, sessionId),
  };
}

async function readProfileGrade(sql: Sql, sessionId: string): Promise<number | null> {
  const existing = await sql("SELECT school_grade FROM profiles WHERE session_id = $1", [sessionId]);
  return numberOrNull(existing.rows[0]?.school_grade);
}

async function setProfileGrade(sql: Sql, sessionId: string, grade: number): Promise<boolean> {
  const updated = await sql(
    `INSERT INTO profiles (session_id, school_grade)
     VALUES ($1, $2)
     ON CONFLICT (session_id) DO UPDATE SET school_grade = EXCLUDED.school_grade
     WHERE profiles.school_grade IS NULL OR profiles.school_grade = EXCLUDED.school_grade
     RETURNING school_grade`,
    [sessionId, grade],
  );
  return (updated.rowCount ?? 0) > 0;
}

function withGrade(document: BvbImportDocument, grade: number | null, gradeProvenance: GradeProvenance) {
  return attachV31Fields({
    ...document,
    student_context: { ...document.student_context, grade, grade_provenance: gradeProvenance },
  });
}

export async function confirmOwnedImportGrade(sql: Sql, sessionId: string, importId: string, grade: number) {
  await sql("SELECT id FROM sessions WHERE id = $1 FOR UPDATE", [sessionId]);
  const result = await sql(
    "SELECT confirmed_grade, profile FROM bvb_imports WHERE id = $1 AND session_id = $2 FOR UPDATE",
    [importId, sessionId],
  );
  const row = result.rows[0];
  if (!row) return "not_found";
  if (row.confirmed_grade != null) return row.confirmed_grade === grade ? "confirmed" : "conflict";
  const document = row.profile as BvbImportDocument;
  if (profileReadiness(document) === "insufficient_data") return "insufficient";
  if (!await setProfileGrade(sql, sessionId, grade)) return "conflict";
  await sql(
    `UPDATE bvb_imports SET confirmed_grade = $3, grade_provenance = 'confirmed_by_user',
       profile = $4::jsonb, updated_at = now() WHERE id = $1 AND session_id = $2`,
    [importId, sessionId, grade, JSON.stringify(withGrade(document, grade, "confirmed_by_user"))],
  );
  return "confirmed";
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
  const owned = await sql("SELECT id FROM bvb_imports WHERE id = $1 AND session_id = $2 AND confirmed_grade IS NOT NULL FOR UPDATE", [importId, sessionId]);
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
