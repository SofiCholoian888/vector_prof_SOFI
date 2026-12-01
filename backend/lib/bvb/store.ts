import { randomUUID } from "node:crypto";

import { bvbScaleLabels } from "../ai/bvb-import.ts";
import { ENVIRONMENT_KEYS, INTEREST_KEYS, LEARNING_PROFILE_KEYS, type BvbImportDocument, type ClarificationStatus, type GradeProvenance } from "./contract.ts";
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
  document: BvbImportDocument,
  grade: number | null,
  clarificationStatus: "pending" | "completed",
): ProfileReadiness {
  if (document.extraction_status !== "parsed" && !isolatedUnreadProfile(document)) return "insufficient_data";
  if (grade == null) return "needs_grade";
  if (clarificationStatus !== "completed") return "needs_clarification";
  if (document.extraction_status === "parsed") return "ready";
  return "ready_limited";
}

export function isolatedUnreadProfile(document: BvbImportDocument) {
  if (document.extraction_status !== "partial" || document.assessment_type === "unknown"
    || !ENVIRONMENT_KEYS.every((key) => Number.isFinite(document.environments[key]))
    || !INTEREST_KEYS.every((key) => Number.isFinite(document.interests[key]))
    || document.ugsn_recommendations.length < 7) return null;
  const missing = LEARNING_PROFILE_KEYS.filter((key) => !Number.isFinite(document.learning_profiles[key]));
  const key = missing[0];
  if (!key || missing.length !== 1 || document.learning_profiles[key] !== null) return null;
  const radarFields = document.missing_fields.filter((field) => /^learning_profiles(?:\.|$)/.test(field));
  return radarFields.length === 1 && radarFields[0] === `learning_profiles.${key}`
    ? bvbScaleLabels.learning_profiles[key] : null;
}

export function bvbImportDetails(document: BvbImportDocument) {
  const unreadLearningProfile = isolatedUnreadProfile(document);
  return unreadLearningProfile ? { details: { unreadLearningProfile } } : {};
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
    profileReadiness: profileReadiness(document, input.grade, "pending"),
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
  const clarificationStatus: ClarificationStatus = row.clarification_status === "completed" ? "completed" : "pending";
  const readiness = profileReadiness(document, numberOrNull(row.confirmed_grade), clarificationStatus);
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
): Promise<"saved" | "not_found" | "not_ready"> {
  const owned = await sql(
    "SELECT profile, confirmed_grade FROM bvb_imports WHERE id = $1 AND session_id = $2 FOR UPDATE",
    [importId, sessionId],
  );
  const row = owned.rows[0];
  if (!row) return "not_found";
  if (profileReadiness(row.profile as BvbImportDocument, numberOrNull(row.confirmed_grade), "pending") !== "needs_clarification") {
    return "not_ready";
  }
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
  return "saved";
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}
