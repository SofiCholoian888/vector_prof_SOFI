import { randomUUID } from "node:crypto";
import { parseBvbPdf, isPdfReadError } from "./parse.ts";
import { assertPdfUpload } from "./pdf-document.ts";
import type { GradeProvenance } from "./contract.ts";
import type { Sql } from "./store.ts";

export const MAX_IMPORT_RETRIES = 2;
const fileLifetime = "interval '60 minutes'";
const hardLifetime = "interval '24 hours'";
const claimLifetime = "interval '3 minutes'";

export async function inImportTransaction<T>(
  connect: () => Promise<{ query: Sql; release: () => void }>,
  work: (sql: Sql) => Promise<T>,
): Promise<T> {
  const client = await connect();
  try {
    await client.query("BEGIN");
    const result = await work((text, params) => client.query(text, params));
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function stageBvbUpload(sql: Sql, input: {
  sessionId: string; bytes: Uint8Array; declaredType: string | null;
  importId?: string; grade: number; provenance: Exclude<GradeProvenance, "unknown">;
}) {
  assertPdfUpload(input.bytes, input.declaredType);
  const profile = await sql(`INSERT INTO profiles (session_id, school_grade) VALUES ($1, $2)
    ON CONFLICT (session_id) DO UPDATE SET school_grade = COALESCE(profiles.school_grade, EXCLUDED.school_grade)
    RETURNING school_grade`, [input.sessionId, input.grade]);
  if (profile.rows[0]?.school_grade !== input.grade) return null;
  const id = input.importId ?? randomUUID();
  const inserted = await sql(`INSERT INTO bvb_imports (id, session_id, confirmed_grade, grade_provenance, extraction_status, profile)
    VALUES ($1, $2, $3, $4, 'failed', '{}') ON CONFLICT (id) DO NOTHING`, [id, input.sessionId, input.grade, input.provenance]);
  if (!inserted.rowCount) {
    const owned = await extractionState(sql, input.sessionId, id);
    return owned ? id : null;
  }
  await sql("INSERT INTO bvb_import_sources (import_id, pdf, queued) VALUES ($1, $2, true)", [id, Buffer.from(input.bytes)]);
  return id;
}

export async function cleanupBvbSources(sql: Sql) {
  return sql(`DELETE FROM bvb_import_sources WHERE uploaded_at <= clock_timestamp() - ${hardLifetime}
    OR (uploaded_at <= clock_timestamp() - ${fileLifetime} AND NOT queued
        AND (lease_until IS NULL OR lease_until <= clock_timestamp()))`);
}

export async function extractionState(sql: Sql, sessionId: string, importId: string) {
  const result = await sql(`SELECT i.extraction_status, i.extraction_error, i.confirmed_grade,
    i.profile <> '{}'::jsonb AS has_artifact,
    CASE WHEN s.uploaded_at > clock_timestamp() - ${hardLifetime} AND s.queued THEN 'queued'
         WHEN s.uploaded_at > clock_timestamp() - ${hardLifetime} AND s.lease_until > clock_timestamp() THEN 'processing'
         WHEN i.extraction_error IS NOT NULL OR i.profile = '{}'::jsonb THEN 'failed'
         ELSE 'completed' END AS status,
    CASE WHEN s.uploaded_at > clock_timestamp() - ${fileLifetime} THEN s.uploaded_at + ${fileLifetime} END AS source_expires_at,
    COALESCE(s.retries, 0) AS retries
    FROM bvb_imports i LEFT JOIN bvb_import_sources s ON s.import_id = i.id
    WHERE i.session_id = $1 AND i.id = $2`, [sessionId, importId]);
  return result.rows[0];
}

export async function queueExtractionRetry(sql: Sql, sessionId: string, importId: string, replacement?: Uint8Array, key?: string | null) {
  const owned = await sql("SELECT id FROM bvb_imports WHERE session_id = $1 AND id = $2 FOR UPDATE", [sessionId, importId]);
  if (!owned.rowCount) return "import_not_found";
  const state = await extractionState(sql, sessionId, importId);
  const previousKey = key ? await sql("SELECT retry_key FROM bvb_import_sources WHERE import_id = $1", [importId]) : null;
  if (previousKey?.rows[0]?.retry_key === key && key) return "completed";
  if (state.status === "queued" || state.status === "processing") return "queued";
  if (!replacement && !state.source_expires_at) return "source_file_expired";
  if (state.extraction_status === "parsed" || state.extraction_status === "partial") return "completed";
  if (replacement) {
    await sql(`INSERT INTO bvb_import_sources (import_id, pdf, queued, retry_key) VALUES ($1, $2, true, $3)
      ON CONFLICT (import_id) DO UPDATE SET pdf = EXCLUDED.pdf, uploaded_at = EXCLUDED.uploaded_at,
        retries = 0, queued = true, retry_key = EXCLUDED.retry_key, lease_token = NULL, lease_until = NULL`, [importId, Buffer.from(replacement), key ?? null]);
    return "queued";
  }
  if (Number(state.retries) >= MAX_IMPORT_RETRIES) return "retry_limit_exceeded";
  const queued = await sql(`UPDATE bvb_import_sources SET retries = retries + 1, queued = true, retry_key = $2,
    lease_token = NULL, lease_until = NULL WHERE import_id = $1 AND uploaded_at > clock_timestamp() - ${fileLifetime}`, [importId, key ?? null]);
  return queued.rowCount ? "queued" : "source_file_expired";
}

export async function runQueuedExtraction(sql: Sql, importId: string | null = null, parse = parseBvbPdf) {
  const token = randomUUID();
  const claimed = await sql(`WITH candidate AS (
    SELECT s.import_id FROM bvb_import_sources s
    WHERE s.queued AND s.uploaded_at > clock_timestamp() - ${hardLifetime}
      AND CASE WHEN $1::uuid IS NULL THEN s.uploaded_at <= clock_timestamp() - interval '3 seconds' ELSE s.import_id = $1 END
    ORDER BY s.uploaded_at LIMIT 1 FOR UPDATE SKIP LOCKED
  ) UPDATE bvb_import_sources s SET queued = false, lease_token = $2, lease_until = clock_timestamp() + ${claimLifetime}
    FROM candidate, bvb_imports i WHERE s.import_id = candidate.import_id AND i.id = s.import_id
    RETURNING s.import_id, s.pdf, i.confirmed_grade, i.grade_provenance`, [importId, token]);
  const job = claimed.rows[0];
  if (!job) return;
  const id = String(job.import_id);
  let document;
  let failure: unknown;
  try {
    document = await parse({
      bytes: job.pdf as Uint8Array, uploadId: id, grade: Number(job.confirmed_grade),
      gradeProvenance: job.grade_provenance as GradeProvenance,
    });
  } catch (error) {
    failure = error;
  }
  const code = isPdfReadError(failure) ? failure.code : failure ? "extraction_failed" : null;
  // The token fences a timed-out attempt. Keep the last successfully read artifact on an error.
  const saved = await sql(`WITH released AS (
    UPDATE bvb_import_sources SET lease_token = NULL, lease_until = NULL
    WHERE import_id = $1 AND lease_token = $2 AND lease_until > clock_timestamp()
      AND uploaded_at > clock_timestamp() - ${hardLifetime} RETURNING import_id
  ) UPDATE bvb_imports i SET profile = COALESCE($3::jsonb, i.profile),
    extraction_status = COALESCE($4, i.extraction_status), assessment_type = COALESCE($5, i.assessment_type),
    extraction_error = $6, updated_at = clock_timestamp()
    FROM released WHERE i.id = released.import_id RETURNING i.id`, [id, token,
    document ? JSON.stringify(document) : null, document?.extraction_status ?? null, document?.assessment_type ?? null, code]);
  if (saved.rowCount && isPdfReadError(failure)) {
    await sql("DELETE FROM bvb_import_sources WHERE import_id = $1 AND lease_token IS NULL AND NOT queued", [id]);
    return failure;
  }
}

export function startBvbRecoveryWorker(sql: Sql) {
  let running = false;
  let cleaning = false;
  async function cleanup() {
    if (cleaning) return;
    cleaning = true;
    try {
      await cleanupBvbSources(sql);
    } catch (error) {
      reportRecoveryError(error);
    } finally {
      cleaning = false;
    }
  }
  void cleanup();
  setInterval(() => void cleanup(), 60_000).unref();
  setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await runQueuedExtraction(sql);
    } catch (error) {
      reportRecoveryError(error);
    } finally {
      running = false;
    }
  }, 2000).unref();
}

function reportRecoveryError(error: unknown) {
  // A server can start before migrations have been applied.
  if ((error as { code?: string })?.code !== "42P01") console.error("BvB recovery cycle failed", error instanceof Error ? error.name : "unknown");
}
