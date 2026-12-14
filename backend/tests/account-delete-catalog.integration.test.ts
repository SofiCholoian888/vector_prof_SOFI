import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { NextRequest } from "next/server";

import { applyStandMigrations, CLEAN_DATABASE, STAND_DATABASE, STAND_HOST, STAND_PASSWORD, STAND_PORT, STAND_USER } from "../scripts/generation-stand-lib.mjs";
import { loadRuntimeCatalog, resetRuntimeCatalogCache } from "../lib/runtime-catalog.ts";

const require = createRequire(new URL("../package.json", import.meta.url));
const pg = require("pg");
const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const password = "correct-horse-battery";
const ownerEmail = "owner-delete@example.test";
const otherEmail = "other-keep@example.test";
const ownerMarker = "ownersecretmarker";
const otherMarker = "otherkeepmarker";
const anonymousMarker = "anonkeepmarker";
const knownId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const attachId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
const outsideId = "cccccccc-cccc-4ccc-8ccc-ccccccccccc3";
const outsideTitle = "Профессия вне freeze BE-05";
const outsideExternal = "legacy_outside_freeze";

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

function request(url: string, init: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) {
  return new NextRequest(url, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: {
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...(init.cookie ? { cookie: init.cookie } : {}),
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function cookieHeader(response: Response) {
  return response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");
}

function csrfToken(response: Response) {
  const cookie = response.headers.getSetCookie().find((item) => item.startsWith("vector_csrf="));
  assert.ok(cookie);
  return cookie.split(";")[0].split("=")[1];
}

const listening = await probe();

test("account deletion and freeze sync keep the catalog and remove only personal rows", { skip: listening ? false : "isolated PostgreSQL is not listening on 127.0.0.1:55432" }, async () => {
  const stamp = Date.now();
  const dbName = `vector_prof_sync_be0405_${stamp}`;
  assert.match(dbName, /^vector_prof_sync_be0405_[0-9]+$/);
  assert.equal(STAND_HOST, "127.0.0.1");
  assert.equal(STAND_PORT, "55432");
  for (const reserved of [STAND_DATABASE, CLEAN_DATABASE, "postgres", "navigator"]) {
    assert.notEqual(dbName, reserved);
  }

  resetRuntimeCatalogCache();
  const runtime = loadRuntimeCatalog(backendRoot);
  assert.equal(runtime.origin, "data_freeze_1");
  const catalog = runtime.catalog;
  assert.equal(catalog.professions.length, 152);
  assert.equal(catalog.trials.length, 184);
  assert.equal(catalog.education_programs.length, 337);
  const known = catalog.professions.find((item) => item.profession_id === "prof_004");
  const attach = catalog.professions.find((item) => item.profession_id === "prof_005");
  assert.ok(known && attach);
  assert.equal(catalog.professions.some((item) => item.name === outsideTitle), false);

  const admin = new pg.Client({
    host: STAND_HOST,
    port: Number(STAND_PORT),
    user: STAND_USER,
    password: STAND_PASSWORD,
    database: "postgres",
  });
  await admin.connect();
  const beforeDatabases = new Set((await admin.query("SELECT datname FROM pg_database")).rows.map((row: { datname: string }) => row.datname));
  let tempPool: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }>; connect: () => Promise<{ query: (sql: string, params?: unknown[]) => Promise<unknown>; release: () => void }>; end: () => Promise<void> } | null = null;
  let endAppPool: (() => Promise<void>) | null = null;
  try {
    const identity = await admin.query("SELECT current_database() AS db, current_user AS usr, inet_server_port() AS port");
    assert.equal(identity.rows[0].db, "postgres");
    assert.equal(identity.rows[0].usr, STAND_USER);
    assert.notEqual(Number(identity.rows[0].port), 5433);
    await admin.query(`CREATE DATABASE ${dbName} OWNER ${STAND_USER}`);
    tempPool = new pg.Pool({
      host: STAND_HOST,
      port: Number(STAND_PORT),
      user: STAND_USER,
      password: STAND_PASSWORD,
      database: dbName,
      max: 4,
    });
    const created = await tempPool.query("SELECT current_database() AS db, current_user AS usr, inet_server_port() AS port");
    assert.equal(created.rows[0].db, dbName);
    assert.equal(created.rows[0].usr, STAND_USER);
    assert.notEqual(Number(created.rows[0].port), 5433);
    const applied = await applyStandMigrations(tempPool);
    assert.ok(applied.includes("015_assistant_ownership_usage.sql"));
    assert.ok(applied.includes("016_account_deletion.sql"));
    const cascade = await tempPool.query(
      "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'sessions_account_id_fkey'"
    );
    assert.match(String(cascade.rows[0].def), /ON DELETE CASCADE/);

    await tempPool.query(
      `INSERT INTO professions (id, title, description, external_id, graph_profession_id)
       VALUES ($1, $2, $3, 'prof_004', 'prof_004'),
              ($4, $5, NULL, NULL, NULL),
              ($6, $7, 'строка вне freeze', $8, NULL)`,
      [knownId, known.name, known.what_kid_does || null, attachId, attach.name, outsideId, outsideTitle, outsideExternal]
    );
    const program = await tempPool.query(
      `INSERT INTO education_programs (title, institution, profession_id)
       VALUES ('Программа связи', 'Колледж', $1)
       RETURNING id::text AS id`,
      [knownId]
    );
    const outsideProgram = await tempPool.query(
      `INSERT INTO education_programs (title, institution, profession_id)
       VALUES ('Программа вне freeze', 'Колледж', $1)
       RETURNING id::text AS id`,
      [outsideId]
    );
    const trial = await tempPool.query(
      `INSERT INTO professional_trials (title, profession_id, age_min, age_max)
       VALUES ('Проба связи', $1, 12, 17)
       RETURNING id::text AS id`,
      [knownId]
    );
    await tempPool.query(
      "INSERT INTO program_professions (program_id, profession_id) VALUES ($1, $2), ($3, $4)",
      [program.rows[0].id, knownId, outsideProgram.rows[0].id, outsideId]
    );
    await tempPool.query(
      "INSERT INTO trial_professions (trial_id, profession_id) VALUES ($1, $2)",
      [trial.rows[0].id, knownId]
    );

    const databaseUrl = `postgresql://${STAND_USER}:${STAND_PASSWORD}@${STAND_HOST}:${STAND_PORT}/${dbName}`;
    process.env.DATABASE_URL = databaseUrl;
    process.env.NODE_ENV = "test";
    process.env.AUTH_REGISTRATION_ENABLED = "true";
    process.env.AUTH_ACCOUNT_DELETION_ENABLED = "true";
    process.env.AUTH_CHALLENGE_SECRET = "isolated-account-delete";
    process.env.PGSSL = "false";
    process.env.DATABASE_POOL_MAX = "4";
    process.env.DATABASE_CONNECT_TIMEOUT_MS = "20000";
    const { createAccountApi } = await import("../lib/auth/account-api.ts");
    const { pgAccountStore } = await import("../lib/auth/account-store-pg.ts");
    const { getPool } = await import("../lib/db.ts");
    endAppPool = () => getPool().end();
    const api = createAccountApi({
      store: pgAccountStore,
      env: process.env,
      deliver: async () => undefined,
    });

    async function activate(email: string) {
      const sent: Array<{ email: string; purpose: string; code: string }> = [];
      const local = createAccountApi({
        store: pgAccountStore,
        env: process.env,
        deliver: async (to, purpose, code) => {
          sent.push({ email: to, purpose, code });
        },
      });
      assert.equal((await local.register(request("http://127.0.0.1/api/auth/register", {
        body: { email, password },
      }))).status, 202);
      assert.equal((await local.verify(request("http://127.0.0.1/api/auth/verify", {
        body: { email, code: sent.at(-1)?.code },
      }))).status, 200);
      return local;
    }

    const ownerApi = await activate(ownerEmail);
    const otherApi = await activate(otherEmail);
    const ownerLogin = await ownerApi.login(request("http://127.0.0.1/api/auth/login", {
      body: { email: ownerEmail, password },
    }));
    const otherLogin = await otherApi.login(request("http://127.0.0.1/api/auth/login", {
      body: { email: otherEmail, password },
    }));
    assert.equal(ownerLogin.status, 200);
    assert.equal(otherLogin.status, 200);
    const ownerCookie = cookieHeader(ownerLogin);
    const ownerCsrf = csrfToken(ownerLogin);
    const otherCookie = cookieHeader(otherLogin);
    const accounts = await tempPool.query(
      "SELECT id::text AS id, email FROM accounts WHERE email = ANY($1::text[])",
      [[ownerEmail, otherEmail]]
    );
    const ownerAccount = String(accounts.rows.find((row) => row.email === ownerEmail)?.id);
    const otherAccount = String(accounts.rows.find((row) => row.email === otherEmail)?.id);
    assert.match(ownerAccount, /^[0-9a-f-]{36}$/);
    assert.match(otherAccount, /^[0-9a-f-]{36}$/);

    const ownerSession = randomUUID();
    const otherSession = randomUUID();
    const anonymousSession = randomUUID();
    await seedPerson(tempPool, {
      sessionId: ownerSession,
      accountId: ownerAccount,
      marker: ownerMarker,
      email: ownerEmail,
      professionId: knownId,
    });
    await seedPerson(tempPool, {
      sessionId: otherSession,
      accountId: otherAccount,
      marker: otherMarker,
      email: otherEmail,
      professionId: knownId,
    });
    await seedPerson(tempPool, {
      sessionId: anonymousSession,
      accountId: null,
      marker: anonymousMarker,
      email: null,
      professionId: knownId,
    });
    assert.equal((await ownerApi.requestLoginCode(request("http://127.0.0.1/api/auth/login/code", {
      body: { email: ownerEmail },
    }))).status, 202);
    assert.equal((await ownerApi.forgot(request("http://127.0.0.1/api/auth/password/forgot", {
      body: { email: ownerEmail },
    }))).status, 202);
    assert.equal((await otherApi.forgot(request("http://127.0.0.1/api/auth/password/forgot", {
      body: { email: otherEmail },
    }))).status, 202);
    await tempPool.query(
      `INSERT INTO auth_challenges (email, purpose, code_hash, expires_at)
       VALUES ($1, 'verify', 'orphan-code-hash', now() + interval '10 minutes')`,
      [ownerEmail]
    );

    const beforeSync = await snapshot(tempPool);
    assert.equal(beforeSync.professions, 3);
    assert.ok(beforeSync.ownerMarker >= 8);
    assert.ok(beforeSync.otherMarker >= 8);
    assert.ok(beforeSync.anonymousMarker >= 7);
    const uuidsBefore = await professionUuids(tempPool);

    const dryRun = runSync(databaseUrl, false);
    assert.equal(dryRun.dryRun, true);
    assert.equal(dryRun.applied, undefined);
    assert.deepEqual(await snapshot(tempPool), beforeSync);
    assert.deepEqual(await professionUuids(tempPool), uuidsBefore);
    const incomplete = runReadOnlyAudit(databaseUrl, 2);
    assert.equal(incomplete.targetCount, 152);
    assert.equal(incomplete.exactIdentityMatches, 1);
    assert.deepEqual(await snapshot(tempPool), beforeSync);

    const first = runSync(databaseUrl, true);
    assert.equal(first.applied, true);
    assert.equal(first.summary.conflict, 0);
    assert.equal(first.summary.insert + first.summary.update + first.summary.attach + first.summary.unchanged, 152);
    assert.equal(first.summary.preserved, 1);
    const afterFirst = await snapshot(tempPool);
    assert.equal(afterFirst.professions, 153);
    assert.equal(afterFirst.ownerMarker, beforeSync.ownerMarker);
    assert.equal(afterFirst.otherMarker, beforeSync.otherMarker);
    assert.equal(afterFirst.anonymousMarker, beforeSync.anonymousMarker);
    assert.equal(afterFirst.ownerSessions, 1);
    const uuidsAfter = await professionUuids(tempPool);
    assert.equal(uuidsAfter.prof_004, knownId);
    assert.equal(uuidsAfter.prof_005, attachId);
    assert.equal(uuidsAfter[outsideExternal], outsideId);
    assert.equal(await duplicateCount(tempPool, "external_id"), 0);
    assert.equal(await duplicateCount(tempPool, "graph_profession_id"), 0);
    const links = await tempPool.query(
      `SELECT profession_id::text AS id FROM program_professions
       UNION ALL
       SELECT profession_id::text FROM trial_professions
       UNION ALL
       SELECT profession_id::text FROM education_programs WHERE profession_id IS NOT NULL
       UNION ALL
       SELECT profession_id::text FROM professional_trials WHERE profession_id IS NOT NULL`
    );
    const linkIds = links.rows.map((row) => String(row.id));
    assert.ok(linkIds.includes(knownId));
    assert.ok(linkIds.includes(outsideId));

    const second = runSync(databaseUrl, true);
    assert.equal(second.summary.insert, 0);
    assert.equal(second.summary.update, 0);
    assert.equal(second.summary.attach, 0);
    assert.equal(second.summary.conflict, 0);
    assert.equal(second.summary.unchanged, 152);
    assert.equal(second.summary.preserved, 1);
    assert.deepEqual(await professionUuids(tempPool), uuidsAfter);
    assert.equal((await snapshot(tempPool)).professions, 153);
    // This fixture deliberately keeps legacy links and only synchronizes professions.
    // The full catalog audit must still reject the incomplete catalog.
    const reconciled = runReadOnlyAudit(databaseUrl, 2);
    assert.equal(reconciled.exactIdentityMatches, 152);
    assert.ok(reconciled.links.program_professions.unexpected > 0);
    assert.ok(reconciled.links.trial_professions.unexpected > 0);
    assert.deepEqual(await professionUuids(tempPool), uuidsAfter);

    const missingCsrf = await api.remove(request("http://127.0.0.1/api/account", {
      method: "DELETE",
      cookie: ownerCookie,
      body: { password },
    }));
    assert.equal(missingCsrf.status, 403);
    assert.equal((await missingCsrf.json() as { error: string }).error, "csrf_token_invalid");
    const wrongPassword = await api.remove(request("http://127.0.0.1/api/account", {
      method: "DELETE",
      cookie: ownerCookie,
      headers: { "x-csrf-token": ownerCsrf },
      body: { password: "wrong-password-value" },
    }));
    const wrongBody = await wrongPassword.json() as { error: string };
    assert.equal(wrongPassword.status, 401);
    assert.equal(wrongBody.error, "invalid_credentials");
    assert.equal(JSON.stringify(wrongBody).includes(ownerEmail), false);
    assert.equal((await snapshot(tempPool)).ownerSessions, 1);

    const deleted = await api.remove(request("http://127.0.0.1/api/account", {
      method: "DELETE",
      cookie: ownerCookie,
      headers: { "x-csrf-token": ownerCsrf },
      body: { password, accountId: otherAccount },
    }));
    assert.equal(deleted.status, 200);
    assert.deepEqual(await deleted.json(), { status: "deleted" });
    const afterDelete = await snapshot(tempPool);
    assert.equal(afterDelete.ownerMarker, 0);
    assert.equal(afterDelete.ownerSessions, 0);
    assert.equal(afterDelete.ownerAccounts, 0);
    assert.equal(afterDelete.ownerChallenges, 0);
    assert.equal(afterDelete.ownerAuthSessions, 0);
    assert.equal(afterDelete.otherMarker, beforeSync.otherMarker);
    assert.equal(afterDelete.anonymousMarker, beforeSync.anonymousMarker);
    assert.equal(afterDelete.otherAccounts, 1);
    assert.equal(afterDelete.anonymousSessions, 1);
    assert.equal(afterDelete.professions, 153);
    const ownerSessionLeft = await tempPool.query("SELECT count(*)::int AS n FROM sessions WHERE id = $1", [ownerSession]);
    assert.equal(Number(ownerSessionLeft.rows[0].n), 0);
    const otherSessionLeft = await tempPool.query("SELECT account_id::text AS account_id FROM sessions WHERE id = $1", [otherSession]);
    assert.equal(String(otherSessionLeft.rows[0].account_id), otherAccount);
    const otherCodes = await tempPool.query("SELECT count(*)::int AS n FROM auth_challenges WHERE email = $1", [otherEmail]);
    assert.ok(Number(otherCodes.rows[0].n) >= 1);
    const ownerEmailLeft = await tempPool.query(
      "SELECT count(*)::int AS n FROM audit_events WHERE metadata::text LIKE $1",
      [`%${ownerEmail}%`]
    );
    assert.equal(Number(ownerEmailLeft.rows[0].n), 0);
    const anonymous = await tempPool.query(
      "SELECT account_id::text AS account_id FROM sessions WHERE id = $1",
      [anonymousSession]
    );
    assert.equal(anonymous.rows.length, 1);
    assert.equal(anonymous.rows[0].account_id, null);
    const otherOverview = await api.overview(request("http://127.0.0.1/api/account", { cookie: otherCookie }));
    assert.equal(otherOverview.status, 200);
    const cabinet = await otherOverview.json() as { user: { email: string }; sessions: Array<{ sessionId: string }> };
    assert.equal(cabinet.user.email, otherEmail);
    assert.deepEqual(cabinet.sessions.map((session) => session.sessionId), [otherSession]);
    assert.deepEqual(await professionUuids(tempPool), uuidsAfter);
    assert.equal(await duplicateCount(tempPool, "external_id"), 0);
    assert.equal(await duplicateCount(tempPool, "graph_profession_id"), 0);

    const again = await api.remove(request("http://127.0.0.1/api/account", {
      method: "DELETE",
      cookie: ownerCookie,
      headers: { "x-csrf-token": ownerCsrf },
      body: { password },
    }));
    const againBody = await again.json() as { error: string };
    assert.equal(again.status, 401);
    assert.equal(againBody.error, "not_authenticated");
    assert.equal(JSON.stringify(againBody).includes(ownerEmail), false);
    const relogin = await api.login(request("http://127.0.0.1/api/auth/login", {
      body: { email: ownerEmail, password },
    }));
    assert.equal(relogin.status, 401);
    assert.equal(JSON.stringify(await relogin.json()).includes(ownerEmail), false);

    const third = runSync(databaseUrl, true);
    assert.equal(third.summary.insert, 0);
    assert.equal(third.summary.update, 0);
    assert.equal(third.summary.attach, 0);
    assert.equal(third.summary.conflict, 0);
    assert.equal((await snapshot(tempPool)).ownerAccounts, 0);
    assert.equal((await snapshot(tempPool)).professions, 153);
    assert.deepEqual(await professionUuids(tempPool), uuidsAfter);
    console.log(JSON.stringify({
      database: dbName,
      dryRun: dryRun.summary,
      first: first.summary,
      second: second.summary,
      third: third.summary,
    }));
    const idle = await tempPool.query(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'"
    );
    assert.equal(Number(idle.rows[0].n), 0);
  } finally {
    if (endAppPool) await endAppPool();
    if (tempPool) await tempPool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    const afterDatabases = new Set((await admin.query("SELECT datname FROM pg_database")).rows.map((row: { datname: string }) => row.datname));
    assert.deepEqual([...afterDatabases].sort(), [...beforeDatabases].sort());
    await admin.end();
  }
});

function runReadOnlyAudit(databaseUrl: string, expectedStatus: number) {
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "scripts/audit-freeze-railway.mjs"], {
    cwd: backendRoot,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    encoding: "utf8",
  });
  assert.equal(result.status, expectedStatus, `${result.stderr}\n${result.stdout}`);
  return JSON.parse(result.stdout) as { targetCount: number; exactIdentityMatches: number; links: Record<string, { unexpected: number }> };
}

function runSync(databaseUrl: string, apply: boolean) {
  const args = ["--experimental-strip-types", "scripts/sync-freeze-professions.mjs"];
  if (apply) args.push("--apply");
  const result = spawnSync(process.execPath, args, {
    cwd: backendRoot,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      CONFIRM_FREEZE_SYNC: apply ? "data_freeze_1" : "",
      PGSSL: "false",
    },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
  const payload = result.stdout.slice(result.stdout.indexOf("{"));
  return JSON.parse(payload) as {
    dryRun?: boolean;
    applied?: boolean;
    summary: {
      insert: number;
      update: number;
      attach: number;
      unchanged: number;
      conflict: number;
      preserved: number;
    };
  };
}

async function professionUuids(pool: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> }) {
  const result = await pool.query(
    "SELECT external_id, id::text AS id FROM professions WHERE external_id IS NOT NULL ORDER BY external_id"
  );
  return Object.fromEntries(result.rows.map((row) => [String(row.external_id), String(row.id)]));
}

async function duplicateCount(pool: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> }, column: "external_id" | "graph_profession_id") {
  const result = await pool.query(
    `SELECT count(*)::int AS n FROM (
       SELECT ${column} FROM professions
        WHERE ${column} IS NOT NULL
        GROUP BY ${column}
       HAVING count(*) > 1
     ) duplicates`
  );
  return Number(result.rows[0].n);
}

async function snapshot(pool: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> }) {
  const result = await pool.query(
    `SELECT
       (SELECT count(*) FROM professions)::int AS professions,
       (SELECT count(*) FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE a.email = $1)::int AS owner_sessions,
       (SELECT count(*) FROM accounts WHERE email = $1)::int AS owner_accounts,
       (SELECT count(*) FROM auth_challenges WHERE email = $1)::int AS owner_challenges,
       (SELECT count(*) FROM auth_sessions s JOIN accounts a ON a.id = s.account_id WHERE a.email = $1)::int AS owner_auth_sessions,
       (SELECT count(*) FROM accounts WHERE email = $2)::int AS other_accounts,
       (SELECT count(*) FROM sessions WHERE account_id IS NULL)::int AS anonymous_sessions,
       (
         (SELECT count(*) FROM profiles WHERE preferences::text LIKE $3) +
         (SELECT count(*) FROM diagnostic_answers WHERE answer::text LIKE $3) +
         (SELECT count(*) FROM recommendations WHERE summary LIKE $3 OR hypotheses::text LIKE $3) +
         (SELECT count(*) FROM reflections WHERE comment LIKE $3) +
         (SELECT count(*) FROM feedback WHERE comment LIKE $3) +
         (SELECT count(*) FROM generation_jobs WHERE input_snapshot::text LIKE $3) +
         (SELECT count(*) FROM clarification_answers WHERE answer::text LIKE $3) +
         (SELECT count(*) FROM audit_events WHERE metadata::text LIKE $3) +
         (SELECT count(*) FROM assistant_messages WHERE question LIKE $3 OR answer LIKE $3)
       )::int AS owner_marker,
       (
         (SELECT count(*) FROM profiles WHERE preferences::text LIKE $4) +
         (SELECT count(*) FROM diagnostic_answers WHERE answer::text LIKE $4) +
         (SELECT count(*) FROM recommendations WHERE summary LIKE $4 OR hypotheses::text LIKE $4) +
         (SELECT count(*) FROM reflections WHERE comment LIKE $4) +
         (SELECT count(*) FROM feedback WHERE comment LIKE $4) +
         (SELECT count(*) FROM generation_jobs WHERE input_snapshot::text LIKE $4) +
         (SELECT count(*) FROM clarification_answers WHERE answer::text LIKE $4) +
         (SELECT count(*) FROM audit_events WHERE metadata::text LIKE $4) +
         (SELECT count(*) FROM assistant_messages WHERE question LIKE $4 OR answer LIKE $4)
       )::int AS other_marker,
       (
         (SELECT count(*) FROM profiles WHERE preferences::text LIKE $5) +
         (SELECT count(*) FROM diagnostic_answers WHERE answer::text LIKE $5) +
         (SELECT count(*) FROM recommendations WHERE summary LIKE $5 OR hypotheses::text LIKE $5) +
         (SELECT count(*) FROM reflections WHERE comment LIKE $5) +
         (SELECT count(*) FROM feedback WHERE comment LIKE $5) +
         (SELECT count(*) FROM generation_jobs WHERE input_snapshot::text LIKE $5) +
         (SELECT count(*) FROM clarification_answers WHERE answer::text LIKE $5) +
         (SELECT count(*) FROM audit_events WHERE metadata::text LIKE $5)
       )::int AS anonymous_marker`,
    [ownerEmail, otherEmail, `%${ownerMarker}%`, `%${otherMarker}%`, `%${anonymousMarker}%`]
  );
  const row = result.rows[0];
  return {
    professions: Number(row.professions),
    ownerSessions: Number(row.owner_sessions),
    ownerAccounts: Number(row.owner_accounts),
    ownerChallenges: Number(row.owner_challenges),
    ownerAuthSessions: Number(row.owner_auth_sessions),
    otherAccounts: Number(row.other_accounts),
    anonymousSessions: Number(row.anonymous_sessions),
    ownerMarker: Number(row.owner_marker),
    otherMarker: Number(row.other_marker),
    anonymousMarker: Number(row.anonymous_marker),
  };
}

async function seedPerson(pool: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> }, input: {
  sessionId: string;
  accountId: string | null;
  marker: string;
  email: string | null;
  professionId: string;
}) {
  await pool.query(
    "INSERT INTO sessions (id, track_type, session_mode, account_id) VALUES ($1, 'explore', 'own', $2)",
    [input.sessionId, input.accountId]
  );
  await pool.query(
    "INSERT INTO profiles (session_id, school_grade, municipality, preferences) VALUES ($1, 9, 'Екатеринбург', $2::jsonb)",
    [input.sessionId, JSON.stringify({ marker: input.marker })]
  );
  const diagnostic = await pool.query(
    "INSERT INTO diagnostics (session_id) VALUES ($1) RETURNING id::text AS id",
    [input.sessionId]
  );
  await pool.query(
    "INSERT INTO diagnostic_answers (diagnostic_id, question_id, answer) VALUES ($1, 'q1', $2::jsonb)",
    [diagnostic.rows[0].id, JSON.stringify({ text: input.marker })]
  );
  const recommendation = await pool.query(
    "INSERT INTO recommendations (session_id, summary, hypotheses) VALUES ($1, $2, $3::jsonb) RETURNING id::text AS id",
    [input.sessionId, input.marker, JSON.stringify([{ professionId: input.professionId, note: input.marker }])]
  );
  const job = await pool.query(
    `INSERT INTO generation_jobs (session_id, client_request_id, input_hash, input_snapshot, status, recommendation_id)
     VALUES ($1, $2, 'synthetic', $3::jsonb, 'completed', $4)
     RETURNING id::text AS id`,
    [input.sessionId, randomUUID(), JSON.stringify({ note: input.marker }), recommendation.rows[0].id]
  );
  await pool.query(
    "UPDATE recommendations SET generation_job_id = $2 WHERE id = $1",
    [recommendation.rows[0].id, job.rows[0].id]
  );
  await pool.query(
    "INSERT INTO reflections (session_id, recommendation_id, rating, comment, journey_step) VALUES ($1, $2, 'useful', $3, 4)",
    [input.sessionId, recommendation.rows[0].id, input.marker]
  );
  const route = await pool.query(
    "INSERT INTO education_routes (session_id, profession_key) VALUES ($1, $2) RETURNING id::text AS id",
    [input.sessionId, input.professionId]
  );
  const clarification = await pool.query(
    "INSERT INTO clarifications (session_id, diagnostic_id) VALUES ($1, $2) RETURNING id::text AS id",
    [input.sessionId, diagnostic.rows[0].id]
  );
  await pool.query(
    "INSERT INTO clarification_answers (clarification_id, question_id, answer) VALUES ($1, 'q1', $2::jsonb)",
    [clarification.rows[0].id, JSON.stringify({ text: input.marker })]
  );
  await pool.query(
    `INSERT INTO feedback (session_id, request_id, route_id, clarity, recommendations, navigation, usefulness, comment)
     VALUES ($1, $2, $3, 5, 4, 3, 2, $4)`,
    [input.sessionId, randomUUID(), route.rows[0].id, input.marker]
  );
  await pool.query(
    "INSERT INTO audit_events (session_id, event_type, metadata) VALUES ($1, 'note', $2::jsonb)",
    [input.sessionId, JSON.stringify({ email: input.email, marker: input.marker })]
  );
  if (!input.accountId) return;
  const conversation = await pool.query(
    "INSERT INTO assistant_conversations (account_id, profession_id) VALUES ($1, 'prof_004') RETURNING id::text AS id",
    [input.accountId]
  );
  await pool.query(
    `INSERT INTO assistant_messages (conversation_id, request_id, question, answer, status)
     VALUES ($1, $2, $3, 'ok', 'success')`,
    [conversation.rows[0].id, randomUUID(), input.marker]
  );
  await pool.query(
    "INSERT INTO assistant_leases (account_id, request_id, expires_at) VALUES ($1, $2, now() + interval '1 minute')",
    [input.accountId, randomUUID()]
  );
}
