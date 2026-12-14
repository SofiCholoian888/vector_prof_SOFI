import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { NextRequest } from "next/server";

import { CLEAN_DATABASE, STAND_DATABASE, STAND_HOST, STAND_PASSWORD, STAND_PORT, STAND_USER } from "../scripts/generation-stand-lib.mjs";
import { selfGuidedCatalog } from "../lib/self-guided-steps.ts";

const require = createRequire(new URL("../package.json", import.meta.url));
const pg = require("pg");
const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(backendRoot, "..");

async function applyMigrationsAfterBvb(pool: { connect: () => Promise<{ query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number }>; release: () => void }> }) {
  const client = await pool.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    const local = fs.readdirSync(path.join(backendRoot, "migrations")).filter((file) => file.endsWith(".sql")).sort();
    assert.equal(local.includes("017_report_email.sql"), false);
    assert.ok(local.includes("018_report_email.sql"));
    const bvbAlreadyPresent = local.includes("017_bvb_imports.sql");
    assert.equal(local.filter((file) => file.startsWith("017_")).length, bvbAlreadyPresent ? 1 : 0);
    const bvbSql = bvbAlreadyPresent
      ? ""
      : execFileSync("git", ["show", "origin/feature/be-07-08-bvb-import:backend/migrations/017_bvb_imports.sql"], {
          cwd: repoRoot,
          encoding: "utf8",
        });
    const plan: Array<{ filename: string; sql: string }> = [];
    for (const filename of local) {
      if (!bvbAlreadyPresent && filename === "018_report_email.sql") {
        plan.push({ filename: "017_bvb_imports.sql", sql: bvbSql });
      }
      plan.push({ filename, sql: fs.readFileSync(path.join(backendRoot, "migrations", filename), "utf8") });
    }
    const applied: string[] = [];
    for (const step of plan) {
      await client.query("BEGIN");
      try {
        await client.query(step.sql);
        await client.query("INSERT INTO schema_migrations(filename) VALUES ($1)", [step.filename]);
        await client.query("COMMIT");
        applied.push(step.filename);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
    const deletion = applied.indexOf("016_account_deletion.sql");
    const bvb = applied.indexOf("017_bvb_imports.sql");
    const reportEmail = applied.indexOf("018_report_email.sql");
    assert.ok(deletion >= 0);
    assert.equal(bvb, deletion + 1);
    assert.equal(reportEmail, bvb + 1);
    return applied;
  } finally {
    client.release();
  }
}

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

function request(url: string, body: unknown, cookie: string, csrf: string) {
  return new NextRequest(url, {
    method: "POST",
    headers: { cookie, "content-type": "application/json", "x-csrf-token": csrf },
    body: JSON.stringify(body),
  });
}

const listening = await probe();

test("report email uses a temporary database on the isolated stand", { skip: listening ? false : "isolated PostgreSQL is not listening on 127.0.0.1:55432" }, async () => {
  const stamp = Date.now();
  const dbName = `vector_prof_pdf_be1213_${stamp}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  assert.equal(STAND_HOST, "127.0.0.1");
  assert.equal(STAND_PORT, "55432");
  for (const reserved of [STAND_DATABASE, CLEAN_DATABASE, "postgres", "navigator"]) assert.notEqual(dbName, reserved);

  const admin = new pg.Client({
    host: STAND_HOST,
    port: Number(STAND_PORT),
    user: STAND_USER,
    password: STAND_PASSWORD,
    database: "postgres",
  });
  await admin.connect();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vector-report-pg-"));
  const ownerEmail = `owner-${stamp}@example.test`;
  const otherEmail = `other-${stamp}@example.test`;
  let appPool: { end: () => Promise<void> } | null = null;
  try {
    const identity = await admin.query("SELECT current_database() AS db, current_user AS usr, inet_server_port() AS port");
    assert.equal(identity.rows[0].db, "postgres");
    assert.equal(identity.rows[0].usr, STAND_USER);
    assert.notEqual(Number(identity.rows[0].port), 5433);
    // Каждый запуск владеет только своей временной БД. Не завершать чужие подключения.
    await admin.query(`CREATE DATABASE ${dbName} OWNER ${STAND_USER}`);
    const setup = new pg.Pool({
      host: STAND_HOST,
      port: Number(STAND_PORT),
      user: STAND_USER,
      password: STAND_PASSWORD,
      database: dbName,
      max: 4,
    });
    try {
      const applied = await applyMigrationsAfterBvb(setup);
      assert.ok(applied.includes("018_report_email.sql"));
      assert.equal(await setup.query("SELECT to_regclass('public.bvb_imports') AS name").then((result: { rows: Array<{ name: string }> }) => result.rows[0].name), "bvb_imports");
      assert.equal(await setup.query("SELECT to_regclass('public.report_email_deliveries') AS name").then((result: { rows: Array<{ name: string }> }) => result.rows[0].name), "report_email_deliveries");
      const owner = randomUUID();
      const other = randomUUID();
      const ownerSession = randomUUID();
      const ownerSibling = randomUUID();
      const otherSession = randomUUID();
      const token = `pdf-token-${stamp}`;
      const csrf = `pdf-csrf-${stamp}`;
      const otherToken = `pdf-other-${stamp}`;
      const step = selfGuidedCatalog().steps[0];
      assert.ok(step);
      await setup.query(
        "INSERT INTO accounts (id, email, password_hash, status, verified_at) VALUES ($1, $2, 'hash', 'active', now()), ($3, $4, 'hash', 'active', NULL)",
        [owner, ownerEmail, other, otherEmail],
      );
      await setup.query(
        "INSERT INTO auth_sessions (account_id, token_hash, csrf_token, expires_at) VALUES ($1, $2, $3, now() + interval '1 day'), ($4, $5, $6, now() + interval '1 day')",
        [owner, createHash("sha256").update(token).digest("base64url"), csrf, other, createHash("sha256").update(otherToken).digest("base64url"), "other-csrf"],
      );
      await setup.query(
        "INSERT INTO sessions (id, track_type, account_id) VALUES ($1, 'explore', $2), ($3, 'explore', $2), ($4, 'explore', $5)",
        [ownerSession, owner, ownerSibling, otherSession, other],
      );
      await setup.query("INSERT INTO profiles (session_id, school_grade, municipality) VALUES ($1, 10, 'Екатеринбург')", [ownerSession]);
      await setup.query(
        `INSERT INTO recommendations (session_id, summary, hypotheses, next_step, generation_mode, ai_payload)
         VALUES ($1, $2, $3::jsonb, 'Собери модель.', 'retrieval_only', $4::jsonb)`,
        [
          ownerSession,
          "Тебе интересно собирать механизмы.",
          JSON.stringify([{
            title: "Инженер-механик",
            why: "Нравится разбирать устройства.",
            matchStrength: "moderate",
            fitScore: 87,
            salary_median_rub: 90000,
            skills: ["Чтение схем"],
            programs: [{ title: "Колледж машиностроения", website: "https://example.edu/college" }],
            trials: [{ title: "Проба у станка", source_url: "https://example.edu/trial" }],
          }]),
          JSON.stringify({
            interestTags: [{ tag: "техника", why: "нравится разбирать", score: 4.2 }],
            source_result_url: "https://bvb.example/secret",
          }),
        ],
      );
      const route = await setup.query(
        "INSERT INTO education_routes (session_id, profession_key, saved_ids) VALUES ($1, $2, $3) RETURNING id::text AS id",
        [ownerSession, step.profession_id, [step.step_id]],
      );
      const foreign = await setup.query(
        "INSERT INTO education_routes (session_id, profession_key, saved_ids) VALUES ($1, $2, ARRAY['prog_019']) RETURNING id::text AS id",
        [otherSession, step.profession_id],
      );
      const routeId = String(route.rows[0].id);
      await setup.query("INSERT INTO education_routes(session_id,profession_key,saved_ids) VALUES($1,'prof_998',ARRAY['program:prog_024','trial_011'])",[ownerSession]);
      await setup.query("INSERT INTO diagnostics(session_id,submitted_at) VALUES($1,now()+interval '1 second')",[ownerSession]);
      await setup.query("INSERT INTO education_routes(session_id,profession_key,saved_ids,created_at) VALUES($1,'prof_999',ARRAY['trial_9999'],now()+interval '2 seconds')",[ownerSession]);
      await setup.query("INSERT INTO education_routes(session_id,profession_key,saved_ids) VALUES($1,'prof_998',ARRAY['prog_023'])",[ownerSibling]);
      const foreignId = String(foreign.rows[0].id);
      await setup.query(
        `INSERT INTO bvb_imports (session_id, confirmed_grade, grade_provenance, extraction_status, profile)
         VALUES ($1, 10, 'confirmed_by_user', 'parsed', $2::jsonb)`,
        [ownerSession, JSON.stringify({ note: "bvb-only-marker-zz", source_result_url: "https://bvb.example/stored-import" })],
      );

      process.env.DATABASE_URL = `postgresql://${STAND_USER}:${STAND_PASSWORD}@${STAND_HOST}:${STAND_PORT}/${dbName}`;
      process.env.PGSSL = "false";
      process.env.NODE_ENV = "test";
      process.env.DATABASE_POOL_MAX = "4";
      delete (globalThis as { pgPool?: unknown }).pgPool;
      const { query, getPool } = await import("../lib/db.ts");
      const { claimReportSend, exportRoutePdf, sendRoutePdf, OWNED_ROUTE_SQL } = await import("../lib/report-delivery.ts");
      const { deliverReportEmail } = await import("../lib/auth/email-delivery.ts");
      appPool = getPool();
      // Disconnect only the exact idle backend owned by this isolated test.
      const recoveryPool = getPool();
      const initialPid = Number((await recoveryPool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      assert.ok(Number.isInteger(initialPid));
      const disconnected = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Idle client disconnect not observed')), 5000);
        recoveryPool.once('error', () => { clearTimeout(timer); resolve(); });
      });
      assert.equal((await setup.query('SELECT pg_terminate_backend($1) AS terminated', [initialPid])).rows[0].terminated, true);
      await disconnected;
      const recoveredPid = Number((await recoveryPool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      assert.notEqual(recoveredPid, initialPid);
      console.info('PG_IDLE_CONNECTION_RECOVERED');
      const fileEnv = {
        ...process.env,
        AUTH_EMAIL_TRANSPORT: "file",
        AUTH_EMAIL_FILE_DIR: directory,
      };
      const cookie = `vector_auth_session=${token}; vector_csrf=${csrf}`;
      const post = (body: unknown, env = fileEnv, header = csrf, authCookie = cookie) => sendRoutePdf(
        request("http://127.0.0.1/api/route/export/pdf", body, authCookie, header),
        { query, deliver: deliverReportEmail, env },
      );

      const denied = await post({ route_id: routeId, request_id: randomUUID() }, fileEnv, "wrong");
      assert.equal(denied.status, 403);
      const redirected = await post({ route_id: routeId, request_id: randomUUID(), email: otherEmail });
      assert.equal(redirected.status, 422);
      assert.equal((await post({ route_id: foreignId, request_id: randomUUID() })).status, 404);
      const otherCookie = `vector_auth_session=${otherToken}; vector_csrf=other-csrf`;
      const unverified = await post({ route_id: foreignId, request_id: randomUUID() }, fileEnv, "other-csrf", otherCookie);
      assert.equal(unverified.status, 401);
      assert.equal(JSON.stringify(await unverified.json()).includes(otherEmail), false);

      const snapshot=(await query(OWNED_ROUTE_SQL,[routeId,owner])).rows[0];
      assert.deepEqual(new Set(snapshot.unified_saved_ids as string[]),new Set([step.step_id,"program:prog_024","trial_011","trial_9999","prog_023"]));
      assert.equal(Number(snapshot.snapshot_version),4);
      assert.equal((await query(OWNED_ROUTE_SQL,[routeId,other])).rowCount,0);
      const metadata=await exportRoutePdf(new NextRequest(`http://127.0.0.1/api/route/export/pdf?route_id=${routeId}&metadata=1`,{headers:{cookie}}),{query,deliver:async()=>undefined,env:fileEnv});
      assert.equal(metadata.status,200);
      assert.equal((await metadata.json()).unifiedVersion,4);
      const downloaded = await exportRoutePdf(new NextRequest(`http://127.0.0.1/api/route/export/pdf?route_id=${routeId}`, {
        headers: { cookie },
      }), { query, deliver: async () => undefined, env: fileEnv });
      assert.equal(downloaded.status, 200);
      const pdf = Buffer.from(await downloaded.arrayBuffer());
      assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
      assert.equal(pdf.includes(ownerEmail), false);
      assert.equal(pdf.includes(Buffer.from("https://bvb.example/secret")), false);
      assert.equal(pdf.includes(Buffer.from("bvb-only-marker-zz")), false);
      assert.equal(pdf.includes(Buffer.from("https://bvb.example/stored-import")), false);

      const requestId = randomUUID();
      const stale=await post({route_id:routeId,version:1,unified_version:3,request_id:randomUUID()});
      assert.equal(stale.status,409);
      const sent = await post({ route_id: routeId, version: 1, unified_version:4, request_id: requestId });
      assert.equal(sent.status, 200);
      assert.deepEqual(await sent.json(), { status: "sent", replayed: false });
      assert.equal(fs.readdirSync(directory).length, 1);
      const replay = await post({ route_id: routeId, request_id: requestId });
      assert.deepEqual(await replay.json(), { status: "sent", replayed: true });
      assert.equal(fs.readdirSync(directory).length, 1);

      const smtpEnv = {
        ...fileEnv,
        AUTH_EMAIL_TRANSPORT: "smtp",
        SMTP_HOST: "127.0.0.1",
        SMTP_PORT: "1",
        SMTP_FROM: "vector@example.test",
      };
      const smtpFailed = await post({ route_id: routeId, request_id: randomUUID() }, smtpEnv);
      assert.equal(smtpFailed.status, 503);
      assert.equal((await smtpFailed.json() as { error: string }).error, "email_delivery_failed");
      assert.equal(fs.readdirSync(directory).length, 1);

      const concurrentId = randomUUID();
      const [firstClaim, secondClaim] = await Promise.all([
        claimReportSend(query, { accountId: owner, routeId, requestId: concurrentId, version: 1 }),
        claimReportSend(query, { accountId: owner, routeId, requestId: concurrentId, version: 1 }),
      ]);
      assert.equal([firstClaim.kind, secondClaim.kind].filter((kind) => kind === "send").length, 1);
      await setup.query(
        "UPDATE report_email_deliveries SET status = 'sending', updated_at = now() - interval '5 minutes' WHERE request_id = $1",
        [concurrentId],
      );
      const reclaimed = await claimReportSend(query, { accountId: owner, routeId, requestId: concurrentId, version: 1 });
      assert.equal(reclaimed.kind, "send");

      const third = await post({ route_id: routeId, request_id: randomUUID() });
      assert.equal(third.status, 200);
      const limited = await post({ route_id: routeId, request_id: randomUUID() });
      assert.equal(limited.status, 429);

      await setup.query("DELETE FROM accounts WHERE id = $1", [owner]);
      assert.equal(Number((await setup.query("SELECT count(*) AS count FROM report_email_deliveries WHERE account_id = $1", [owner])).rows[0].count), 0);
      assert.equal(Number((await setup.query("SELECT count(*) AS count FROM bvb_imports WHERE session_id = $1", [ownerSession])).rows[0].count), 0);
      assert.equal(Number((await setup.query("SELECT count(*) AS count FROM education_routes WHERE session_id = $1", [ownerSession])).rows[0].count), 0);
      assert.equal(Number((await setup.query("SELECT count(*) AS count FROM education_routes WHERE id = $1", [foreignId])).rows[0].count), 1);
      const afterDelete = await post({ route_id: routeId, request_id: randomUUID() });
      assert.equal(afterDelete.status, 401);
      assert.equal(JSON.stringify(await afterDelete.json()).includes(ownerEmail), false);
    } finally {
      await setup.end();
    }
  } finally {
    try {
      if (appPool) await appPool.end();
      delete (globalThis as { pgPool?: unknown }).pgPool;
      // Без принудительного завершения соединений: утечка должна провалить тест.
      await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    } finally {
      await admin.end();
    }
  }
});
