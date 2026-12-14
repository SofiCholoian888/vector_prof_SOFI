import assert from "node:assert/strict";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { STAND_HOST, STAND_PASSWORD, STAND_PORT, STAND_USER } from "../scripts/generation-stand-lib.mjs";
import { checkBvbClarifications } from "../lib/bvb/clarifications.ts";
import { confirmOwnedImportGrade, deleteOwnedImport, parseAndStoreImport, readOwnedImport, saveOwnedClarifications, type Sql } from "../lib/bvb/store.ts";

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
  assert.equal(files.includes("017_bvb_imports.sql"), true);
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
    const stored = await parseAndStoreImport(sql, {
      sessionId: owner,
      bytes: await doc.save(),
      declaredType: "application/pdf",
      grade: 8,
      provenance: "confirmed_by_user",
    });
    assert.equal(stored.ok, true);
    if (!stored.ok) return;
    assert.equal(stored.document.extraction_status, "failed");
    // v3.1: missing score blocks cannot become ready through clarification alone.
    assert.equal(stored.profileReadiness, "insufficient_data");
    const own = await readOwnedImport(sql, owner, stored.importId);
    const foreign = await readOwnedImport(sql, stranger, stored.importId);
    assert.ok(own);
    assert.equal(foreign, null);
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
    assert.equal(await saveOwnedClarifications(sql, stranger, stored.importId, six.answers), false);
    assert.equal(await saveOwnedClarifications(sql, owner, stored.importId, six.answers), true);
    const again = await readOwnedImport(sql, owner, stored.importId);
    assert.equal(again?.clarificationStatus, "completed");
    assert.equal(again?.profileReadiness, "insufficient_data");
    const repeated = await parseAndStoreImport(sql, {
      sessionId: owner,
      bytes: await doc.save(),
      declaredType: "application/pdf",
      grade: 8,
      provenance: "confirmed_by_user",
    });
    assert.equal(repeated.ok, true);
    if (repeated.ok) assert.notEqual(repeated.importId, stored.importId);
    const after = await sql("SELECT count(*)::int AS total FROM diagnostics WHERE session_id = $1", [owner]);
    assert.equal(after.rows[0]?.total, before.rows[0]?.total);
    assert.equal(await deleteOwnedImport(sql, stranger, stored.importId), false);
    assert.equal(await deleteOwnedImport(sql, owner, stored.importId), true);
    const gradeConflict = await parseAndStoreImport(sql, {
      sessionId: owner,
      bytes: await doc.save(),
      declaredType: "application/pdf",
      grade: 9,
      provenance: "confirmed_by_user",
    });
    assert.equal(gradeConflict.ok, false);
    if (!gradeConflict.ok) assert.equal(gradeConflict.code, "grade_conflict");

    const fixture = await fs.readFile(path.join(migrationDir, "../../public/assets/pdf_bvb/BVB_grade_8_sample_redacted.pdf"));
    const automatic = await parseAndStoreImport(sql, {
      sessionId: stranger, bytes: fixture, declaredType: "application/pdf", grade: null, provenance: "unknown", documentGrade: 9,
    });
    assert.ok(automatic.ok);
    assert.equal(automatic.document.student_context.grade, 9);
    assert.equal(automatic.document.student_context.grade_provenance, "school_system");
    assert.equal(automatic.profileReadiness, "needs_clarification");
    const provisional = await parseAndStoreImport(sql, {
      sessionId: owner, bytes: fixture, declaredType: "application/pdf", grade: null, provenance: "unknown", documentGrade: 9,
    });
    assert.ok(provisional.ok);
    assert.equal(provisional.profileReadiness, "needs_grade");
    assert.equal(provisional.profileGrade, 8);
    assert.equal(provisional.documentGrade, 9);
    assert.equal(await saveOwnedClarifications(sql, owner, provisional.importId, six.answers), false);
    assert.equal(await confirmOwnedImportGrade(sql, stranger, provisional.importId, 8), "not_found");
    assert.equal(await confirmOwnedImportGrade(sql, owner, provisional.importId, 9), "conflict");
    assert.equal(await confirmOwnedImportGrade(sql, owner, provisional.importId, 8), "confirmed");
    assert.equal(await confirmOwnedImportGrade(sql, owner, provisional.importId, 8), "confirmed");
    assert.equal((await readOwnedImport(sql, owner, provisional.importId))?.profileReadiness, "needs_clarification");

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
       RETURNING id`,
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
    const importsLeft = await sql("SELECT count(*)::int AS total FROM bvb_imports WHERE session_id = $1", [owner]);
    const answersLeft = await sql("SELECT count(*)::int AS total FROM bvb_import_clarification_answers");
    const sessionsLeft = await sql("SELECT count(*)::int AS total FROM sessions WHERE id = $1", [owner]);
    assert.equal(importsLeft.rows[0]?.total, 0);
    assert.ok(await readOwnedImport(sql, stranger, automatic.importId));
    assert.equal(answersLeft.rows[0]?.total, 0);
    assert.equal(sessionsLeft.rows[0]?.total, 0);
  } finally {
    if (pool) await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
  }
});
