import assert from "node:assert/strict";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { STAND_HOST, STAND_PASSWORD, STAND_PORT, STAND_USER } from "../scripts/generation-stand-lib.mjs";
import { checkBvbClarifications } from "../lib/bvb/clarifications.ts";
import { deleteOwnedImport, readOwnedImport, saveOwnedClarifications, type Sql } from "../lib/bvb/store.ts";
import { randomUUID } from "node:crypto";
import { cleanupBvbSources, extractionState, queueExtractionRetry, runQueuedExtraction, stageBvbUpload } from "../lib/bvb/recovery.ts";
import { reserveBvbAnalysis } from "../lib/bvb/analysis-recovery.ts";
import { completeGolden } from "./fixtures/bvb/profiles.ts";

const require = createRequire(new URL("../package.json", import.meta.url));
const pg = require("pg");
const stamp = Date.now();
const dbName = `vector_prof_bvb_${stamp}`;
const migrationDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../migrations");

function probe() {
  return new Promise<boolean>((resolve) => {
    if (STAND_HOST !== "127.0.0.1" || STAND_PORT !== "55432") {
      resolve(false);
      return;
    }
    const socket = net.connect({ host: STAND_HOST, port: Number(STAND_PORT) });
    const finish = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(1000, () => finish(false));
    socket.on("connect", () => finish(true));
    socket.on("error", () => finish(false));
  });
}

const listening = await probe();
const owner = "11111111-1111-4111-8111-111111111111";
const stranger = "22222222-2222-4222-8222-222222222222";

test("bvb import is private to the session and does not replace a diagnostic", { skip: listening ? false : "isolated PostgreSQL is not listening on 127.0.0.1:55432" }, async () => {
  if (!/^vector_prof_bvb_[0-9]+$/.test(dbName)) throw new Error("Refusing to create a database outside the temporary namespace.");
  const files = (await fs.readdir(migrationDir)).filter((file) => file.endsWith(".sql")).sort();
  assert.ok(files.includes("017_bvb_imports.sql"));
  assert.ok(files.indexOf("018_report_email.sql") > files.indexOf("017_bvb_imports.sql"));
  assert.equal(files.includes("015_account_deletion.sql"), false);
  assert.ok(files.includes("016_account_deletion.sql"));
  assert.ok(files.includes("018_report_email.sql"));
  assert.ok(files.indexOf("016_account_deletion.sql") < files.indexOf("017_bvb_imports.sql"));
  assert.ok(files.indexOf("017_bvb_imports.sql") < files.indexOf("018_report_email.sql"));
  const connection = { host: STAND_HOST, port: Number(STAND_PORT), user: STAND_USER, password: STAND_PASSWORD };
  const admin = new pg.Client({ ...connection, database: "postgres" });
  await admin.connect();
  let pool: { query: Sql; end: () => Promise<void> } | null = null;
  try {
    const identity = await admin.query("SELECT inet_server_port() AS port, current_database() AS db");
    assert.equal(identity.rows[0].db, "postgres");
    assert.notEqual(Number(identity.rows[0].port), 5433);
    await admin.query(`CREATE DATABASE ${dbName} OWNER ${STAND_USER}`);
    pool = new pg.Pool({ ...connection, database: dbName, max: 1 });
    const client = await (pool as unknown as { connect: () => Promise<{ query: Sql; release: () => void }> }).connect();
    try {
      await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
      for (const filename of files) {
        const sql = await fs.readFile(path.join(migrationDir, filename), "utf8");
        await client.query("BEGIN");
        try {
          await client.query(sql);
          await client.query("INSERT INTO schema_migrations(filename) VALUES ($1)", [filename]);
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        }
      }
    } finally {
      client.release();
    }
    const sql: Sql = (text, params) => pool!.query(text, params);
    await sql("INSERT INTO sessions (id, track_type) VALUES ($1, 'explore'), ($2, 'explore')", [owner, stranger]);
    await sql("INSERT INTO diagnostics (session_id) VALUES ($1)", [owner]);
    const before = await sql("SELECT count(*)::int AS total FROM diagnostics WHERE session_id = $1", [owner]);
    const { PDFDocument } = await import("pdf-lib");
    const fontkit = (await import("@pdf-lib/fontkit")).default;
    const fontBytes = await fs.readFile(path.join(migrationDir, "../data/fonts/DejaVuSans.ttf"));
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const font = await doc.embedFont(fontBytes);
    const page = doc.addPage();
    page.drawText("Мои интересы", { font, x: 48, y: 760, size: 14 });
    page.drawText("Среды", { font, x: 48, y: 720, size: 14 });
    page.drawText("Твои интересы", { font, x: 48, y: 680, size: 14 });
    page.drawText("Короткий файл без баллов, только для проверки хранения.", { font, x: 48, y: 640, size: 12 });
    const bytes = await doc.save();
    const upload = { sessionId: owner, bytes, declaredType: "application/pdf", grade: 8, provenance: "confirmed_by_user" as const };
    const staged = await stageBvbUpload(sql, upload);
    assert.ok(staged);
    const stored = { importId: staged };
    await runQueuedExtraction(sql, staged, async () => { throw new Error("Synthetic extraction crash"); });
    const interrupted = await extractionState(sql, owner, staged);
    assert.equal(interrupted.extraction_error, "extraction_failed");
    assert.equal(interrupted.has_artifact, false);
    const extractionKey = randomUUID();
    assert.equal(await queueExtractionRetry(sql, stranger, staged), "import_not_found");
    assert.equal(await queueExtractionRetry(sql, owner, staged, undefined, extractionKey), "queued");
    assert.equal(await queueExtractionRetry(sql, owner, staged, undefined, extractionKey), "completed");
    await Promise.all([runQueuedExtraction(sql, staged), runQueuedExtraction(sql, staged)]);
    const own = await readOwnedImport(sql, owner, staged);
    const foreign = await readOwnedImport(sql, stranger, staged);
    assert.equal(own?.extractionStatus, "failed");
    assert.equal(own?.profileReadiness, "insufficient_data");
    assert.equal(foreign, null);
    assert.equal((await extractionState(sql, owner, staged)).retries, 1);
    assert.equal(await queueExtractionRetry(sql, owner, staged, undefined, randomUUID()), "queued");
    await runQueuedExtraction(sql, staged);
    assert.equal(await queueExtractionRetry(sql, owner, staged, undefined, randomUUID()), "retry_limit_exceeded");
    const five = checkBvbClarifications([
      { questionId: "agent_q1_likes", answer: { values: ["tech"] } },
      { questionId: "agent_q2_work_style", answer: "solo" },
      { questionId: "agent_q3_tasks", answer: "analytical" },
      { questionId: "agent_q4_experience", answer: { values: ["none"] } },
      { questionId: "agent_q5_format", answer: "any" },
    ]);
    assert.equal(five.ok, false);
    const six = checkBvbClarifications([
      { questionId: "agent_q1_likes", answer: { values: ["tech"] } },
      { questionId: "agent_q2_work_style", answer: "solo" },
      { questionId: "agent_q3_tasks", answer: "analytical" },
      { questionId: "agent_q4_experience", answer: { values: ["none"] } },
      { questionId: "agent_q5_format", answer: "any" },
      { questionId: "agent_q6_constraints", answer: { values: ["no_constraints"] } },
    ]);
    assert.equal(six.ok, true);
    if (!six.ok) return;
    assert.equal(await saveOwnedClarifications(sql, stranger, stored.importId, six.answers), "not_found");
    assert.equal(await saveOwnedClarifications(sql, owner, stored.importId, six.answers), "not_ready");
    const again = await readOwnedImport(sql, owner, stored.importId);
    assert.equal(again?.clarificationStatus, "pending");
    assert.equal(again?.profileReadiness, "insufficient_data");
    const repeated = await stageBvbUpload(sql, upload);
    assert.ok(repeated && repeated !== stored.importId);
    const artifact = completeGolden(8);
    await sql(`UPDATE bvb_imports SET profile = $2::jsonb, extraction_status = 'parsed' WHERE id = $1`, [repeated, JSON.stringify(artifact)]);
    assert.equal(await saveOwnedClarifications(sql, owner, repeated, six.answers), "saved");
    await sql(`UPDATE bvb_import_sources SET uploaded_at = clock_timestamp() - interval '61 minutes' WHERE import_id = $1`, [repeated]);
    await cleanupBvbSources(sql);
    assert.equal((await sql("SELECT id FROM bvb_imports WHERE id = $1", [repeated])).rowCount, 1);
    assert.equal((await sql("SELECT import_id FROM bvb_import_sources WHERE import_id = $1", [repeated])).rowCount, 1);
    await sql(`UPDATE bvb_import_sources SET uploaded_at = clock_timestamp() - interval '24 hours 1 minute' WHERE import_id = $1`, [repeated]);
    await cleanupBvbSources(sql);
    assert.equal((await sql("SELECT import_id FROM bvb_import_sources WHERE import_id = $1", [repeated])).rowCount, 0);
    assert.equal(await queueExtractionRetry(sql, owner, repeated), "source_file_expired");
    assert.equal((await reserveBvbAnalysis(sql, stranger, repeated, randomUUID(), true)).code, "import_not_found");
    const retryKey = randomUUID();
    const first = await reserveBvbAnalysis(sql, owner, repeated, retryKey, true);
    assert.ok(first.requestId);
    assert.equal((await reserveBvbAnalysis(sql, owner, repeated, retryKey, true)).requestId, first.requestId);
    await sql(`INSERT INTO generation_jobs (session_id, client_request_id, input_hash, status)
      VALUES ($1, $2, $3, 'failed')`, [owner, first.requestId, "retry-test-first"]);
    const second = await reserveBvbAnalysis(sql, owner, repeated, randomUUID(), true);
    assert.ok(second.requestId && second.requestId !== first.requestId);
    await sql(`INSERT INTO generation_jobs (session_id, client_request_id, input_hash, status)
      VALUES ($1, $2, $3, 'failed')`, [owner, second.requestId, "retry-test-second"]);
    assert.equal((await reserveBvbAnalysis(sql, owner, repeated, randomUUID(), true)).code, "retry_limit_exceeded");
    const after = await sql("SELECT count(*)::int AS total FROM diagnostics WHERE session_id = $1", [owner]);
    assert.equal(after.rows[0]?.total, before.rows[0]?.total);
    assert.equal(await deleteOwnedImport(sql, stranger, stored.importId), false);
    assert.equal(await deleteOwnedImport(sql, owner, stored.importId), true);
    assert.equal(await stageBvbUpload(sql, { ...upload, grade: 9 }), null);

    const account = "33333333-3333-4333-8333-333333333333";
    await sql(
      "INSERT INTO accounts (id, email, status) VALUES ($1, 'bvb-delete@example.test', 'active')",
      [account],
    );
    await sql("UPDATE sessions SET account_id = $2 WHERE id = $1", [owner, account]);
    const beforeDelete = await sql("SELECT count(*)::int AS total FROM bvb_imports WHERE session_id = $1", [owner]);
    assert.ok((beforeDelete.rows[0]?.total ?? 0) >= 1);
    const answersBefore = await sql(
      `INSERT INTO bvb_import_clarification_answers (import_id, question_id, answer)
       SELECT id, 'agent_q1_likes', '{"values":["tech"]}'::jsonb FROM bvb_imports WHERE session_id = $1
       ON CONFLICT (import_id, question_id) DO UPDATE SET answer = EXCLUDED.answer RETURNING id`,
      [owner],
    );
    assert.ok((answersBefore.rowCount ?? 0) >= 1);
    const sessionFk = await sql(
      "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'sessions_account_id_fkey'",
    );
    assert.match(String(sessionFk.rows[0]?.def), /ON DELETE CASCADE/);
    const importFk = await sql(
      `SELECT pg_get_constraintdef(oid) AS def
       FROM pg_constraint
       WHERE conrelid = 'bvb_imports'::regclass AND contype = 'f'`,
    );
    assert.match(importFk.rows.map((row) => String(row.def)).join("\n"), /REFERENCES sessions\(id\) ON DELETE CASCADE/);
    await sql("DELETE FROM accounts WHERE id = $1", [account]);
    const importsLeft = await sql("SELECT count(*)::int AS total FROM bvb_imports");
    const answersLeft = await sql("SELECT count(*)::int AS total FROM bvb_import_clarification_answers");
    const sessionsLeft = await sql("SELECT count(*)::int AS total FROM sessions WHERE id = $1", [owner]);
    assert.equal(importsLeft.rows[0]?.total, 0);
    assert.equal(answersLeft.rows[0]?.total, 0);
    assert.equal(sessionsLeft.rows[0]?.total, 0);
  } finally {
    if (pool) await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
  }
});
