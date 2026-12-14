import { randomUUID } from "node:crypto";
import { readGenerationJob } from "../generation-jobs.ts";
import { MAX_IMPORT_RETRIES } from "./recovery.ts";
import { readOwnedImport, type Sql } from "./store.ts";

export async function reserveBvbAnalysis(sql: Sql, sessionId: string, importId: string, key: string, retry: boolean) {
  const locked = await sql(`SELECT analysis_request_id, analysis_retry_key, analysis_retries, profile <> '{}'::jsonb AS has_artifact
    FROM bvb_imports WHERE session_id = $1 AND id = $2 FOR UPDATE`, [sessionId, importId]);
  const row = locked.rows[0];
  if (!row) return { code: "import_not_found" as const };
  const current = typeof row.analysis_request_id === "string" ? row.analysis_request_id : null;
  const job = current ? await readGenerationJob(sql, sessionId, current) : null;
  if (job?.status === "completed" && job.recommendationId) return { requestId: job.clientRequestId, existing: true };
  const active = job && (job.status === "pending" || (job.status === "running" && new Date(String(job.lockedUntil)).getTime() > Date.now()));
  if (active) return { requestId: job.clientRequestId, existing: true };
  if (job && (row.analysis_retry_key === key || !retry)) return { requestId: job.clientRequestId, existing: true };
  const owned = row.has_artifact === true ? await readOwnedImport(sql, sessionId, importId) : null;
  if (!owned || !["ready", "ready_limited"].includes(owned.profileReadiness)) return { code: "insufficient_data" as const };
  if (!job && current && row.analysis_retry_key) return { requestId: current, existing: false };
  const count = Number(row.analysis_retries);
  const replay = retry && row.analysis_retry_key === key;
  if (retry && !replay && count >= MAX_IMPORT_RETRIES) return { code: "retry_limit_exceeded" as const };
  const requestId = job ? randomUUID() : current ?? key;
  await sql(`UPDATE bvb_imports SET analysis_request_id = $2, analysis_retry_key = $3,
    analysis_retries = $4 WHERE id = $1`, [importId, requestId, retry ? key : row.analysis_retry_key,
    count + (retry && !replay ? 1 : 0)]);
  return { requestId, existing: false };
}
