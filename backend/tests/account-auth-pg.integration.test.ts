import assert from "node:assert/strict";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { NextRequest } from "next/server";

import { applyStandMigrations, CLEAN_DATABASE, STAND_DATABASE, STAND_HOST, STAND_PASSWORD, STAND_PORT, STAND_USER } from "../scripts/generation-stand-lib.mjs";

const require = createRequire(new URL("../package.json", import.meta.url));
const pg = require("pg");

const protectedNames = new Set([STAND_DATABASE, CLEAN_DATABASE, "postgres", "navigator", "template0", "template1"]);
const stamp = Date.now();
const dbName = `vector_prof_migration_claim_${stamp}`;
const priorName = `vector_prof_migration_prior_${stamp}`;
const cloneName = `vector_prof_migration_clone_${stamp}`;
const migrationDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../migrations");
const password = "correct-horse-battery";
const replacement = "replacement-horse-battery";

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

function post(path: string, body: unknown) {
  return new NextRequest(`http://127.0.0.1/api/auth/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function sessionCookies(response: Response) {
  return response.headers.getSetCookie().filter((cookie) => cookie.startsWith("vector_auth_session="));
}

async function applyNamed(pool: { connect: () => Promise<{ query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null }>; release: () => void }> }, names: string[]) {
  const client = await pool.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    const applied: string[] = [];
    for (const filename of names) {
      const existing = await client.query("SELECT 1 FROM schema_migrations WHERE filename = $1", [filename]);
      if (existing.rowCount) continue;
      const sql = await fs.readFile(path.join(migrationDir, filename), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations(filename) VALUES ($1)", [filename]);
        await client.query("COMMIT");
        applied.push(filename);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
    return applied;
  } finally {
    client.release();
  }
}

const listening = await probe();

test("one auth code is claimed once on isolated PostgreSQL", { skip: listening ? false : "isolated PostgreSQL is not listening on 127.0.0.1:55432" }, async () => {
  for (const name of [dbName, priorName, cloneName]) {
    if (!/^vector_prof_migration_(claim|prior|clone)_[0-9]+$/.test(name) || protectedNames.has(name)) {
      throw new Error("Refusing to create a database outside the temporary migration namespace.");
    }
  }
  const connection = { host: STAND_HOST, port: Number(STAND_PORT), user: STAND_USER, password: STAND_PASSWORD };
  const admin = new pg.Client({ ...connection, database: "postgres" });
  await admin.connect();
  let tempPool: InstanceType<typeof pg.Pool> | null = null;
  let endAppPool: (() => Promise<void>) | null = null;
  try {
    const identity = await admin.query("SELECT current_database() AS db, current_user AS usr, inet_server_port() AS port");
    assert.equal(identity.rows[0].db, "postgres");
    assert.equal(identity.rows[0].usr, STAND_USER);
    assert.notEqual(Number(identity.rows[0].port), 5433);
    const allFiles = (await fs.readdir(migrationDir)).filter((file) => file.endsWith(".sql")).sort();
    const priorFiles = allFiles.filter((file) => file !== "014_login_codes.sql");
    await admin.query(`CREATE DATABASE ${priorName} OWNER ${STAND_USER}`);
    const priorPool = new pg.Pool({ ...connection, database: priorName, max: 1 });
    priorPool.on("error", () => {});
    try {
      const priorApplied = await applyNamed(priorPool, priorFiles);
      assert.deepEqual(priorApplied, priorFiles);
      assert.ok(priorApplied.includes("013_pm_features.sql"));
      assert.ok(priorApplied.includes("015_assistant_ownership_usage.sql"));
      assert.equal(priorApplied.includes("014_login_codes.sql"), false);
      const before = await priorPool.query(
        `SELECT pg_get_constraintdef(oid) AS def,
                to_regclass('public.feedback') AS feedback,
                to_regclass('public.assistant_conversations') AS workshop
           FROM pg_constraint
          WHERE conname = 'auth_challenges_purpose_check'`
      );
      assert.match(before.rows[0].def, /verify/);
      assert.match(before.rows[0].def, /reset/);
      assert.doesNotMatch(before.rows[0].def, /login/);
      assert.equal(before.rows[0].feedback, "feedback");
      assert.equal(before.rows[0].workshop, "assistant_conversations");
      await priorPool.query(
        "INSERT INTO accounts (email, password_hash, status) VALUES ('kept@example.test', 'scrypt$kept', 'active')"
      );
    } finally {
      await priorPool.end();
    }
    await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [priorName]);
    await admin.query(`CREATE DATABASE ${cloneName} WITH TEMPLATE ${priorName} OWNER ${STAND_USER}`);
    const clonePool = new pg.Pool({ ...connection, database: cloneName, max: 1 });
    clonePool.on("error", () => {});
    try {
      const upgraded = await applyNamed(clonePool, ["014_login_codes.sql"]);
      assert.deepEqual(upgraded, ["014_login_codes.sql"]);
      const after = await clonePool.query(
        `SELECT pg_get_constraintdef(oid) AS def,
                to_regclass('public.feedback') AS feedback,
                (SELECT status FROM accounts WHERE email = 'kept@example.test') AS kept
           FROM pg_constraint
          WHERE conname = 'auth_challenges_purpose_check'`
      );
      assert.match(after.rows[0].def, /login/);
      assert.equal(after.rows[0].feedback, "feedback");
      assert.equal(after.rows[0].kept, "active");
    } finally {
      await clonePool.end();
    }

    await admin.query(`CREATE DATABASE ${dbName} OWNER ${STAND_USER}`);
    tempPool = new pg.Pool({ ...connection, database: dbName, max: 4 });
    tempPool.on("error", () => {});
    const created = await tempPool.query("SELECT current_database() AS db, current_user AS usr, inet_server_port() AS port");
    assert.equal(created.rows[0].db, dbName);
    assert.equal(created.rows[0].usr, STAND_USER);
    assert.notEqual(Number(created.rows[0].port), 5433);
    const applied = await applyStandMigrations(tempPool);
    assert.deepEqual(applied, allFiles);
    assert.ok(applied.includes("013_pm_features.sql"));
    assert.ok(applied.includes("014_login_codes.sql"));
    assert.ok(applied.includes("015_assistant_ownership_usage.sql"));

    // Real PostgreSQL cleanup proof, only in the temporary migration database.
    const { purgeExpiredAssistantMessages, purgeExpiredAssistantMetrics, startAssistantRetentionCleanup } = await import("../lib/assistant-retention.ts");
    const conversation = (await tempPool.query("INSERT INTO assistant_conversations(profession_id) VALUES('prof_001') RETURNING id")).rows[0].id;
    await tempPool.query(`INSERT INTO assistant_messages(conversation_id,request_id,question,answer,status,created_at)
      VALUES($1,gen_random_uuid(),'expired test','synthetic','success',now()-interval '31 days'),
            ($1,gen_random_uuid(),'retained test','synthetic','success',now()-interval '29 days'),
            ($1,gen_random_uuid(),'boundary test','synthetic','success',now()-interval '30 days')`,[conversation]);
    const qRetention=(sql:string,args:unknown[])=>tempPool!.query(sql,args);
    const parallel=await Promise.all([purgeExpiredAssistantMessages(qRetention,30),purgeExpiredAssistantMessages(qRetention,30)]);
    assert.equal(parallel.reduce((a,b)=>a+b,0),2);
    assert.deepEqual((await tempPool.query("SELECT question FROM assistant_messages WHERE conversation_id=$1",[conversation])).rows.map((r:{question:string})=>r.question),["retained test"]);
    assert.equal(await purgeExpiredAssistantMessages(qRetention,30),0);
    await tempPool.query("INSERT INTO assistant_metric_buckets(bucket,metric,value) VALUES(now()-interval '31 days','assistant.test.expired',1),(now()-interval '29 days','assistant.test.retained',1)");
    const stopRetention=startAssistantRetentionCleanup(qRetention,"30",()=>()=>{});
    await stopRetention();
    assert.deepEqual((await tempPool.query("SELECT metric FROM assistant_metric_buckets")).rows.map((r:{metric:string})=>r.metric),["assistant.test.retained"]);
    assert.equal(await purgeExpiredAssistantMetrics(qRetention),0);

    process.env.DATABASE_URL = `postgresql://${STAND_USER}:${STAND_PASSWORD}@${STAND_HOST}:${STAND_PORT}/${dbName}`;
    process.env.NODE_ENV = "test";
    process.env.AUTH_REGISTRATION_ENABLED = "true";
    process.env.AUTH_CHALLENGE_SECRET = "isolated-auth-claim";
    process.env.PGSSL = "false";
    process.env.DATABASE_POOL_MAX = "24";
    process.env.DATABASE_CONNECT_TIMEOUT_MS = "20000";
    const { createAccountApi } = await import("../lib/auth/account-api.ts");
    const { pgAccountStore } = await import("../lib/auth/account-store-pg.ts");
    const { getPool } = await import("../lib/db.ts");
    getPool().on("error", () => {});
    endAppPool = () => getPool().end();
    const warmed = [];
    for (let index = 0; index < 20; index += 1) warmed.push(await getPool().connect());
    for (const client of warmed) client.release();

    let clock = Date.parse("2026-11-26T15:00:00.000Z");
    const sent: Array<{ email: string; purpose: string; code: string }> = [];
    const api = createAccountApi({
      store: pgAccountStore,
      env: process.env,
      now: () => new Date(clock),
      deliver: async (email, purpose, code) => {
        sent.push({ email, purpose, code });
      },
    });

    async function sessionsFor(email: string) {
      const result = await tempPool!.query(
        `SELECT count(*)::int AS n
           FROM auth_sessions s
           JOIN accounts a ON a.id = s.account_id
          WHERE a.email = $1`,
        [email]
      );
      return Number(result.rows[0].n);
    }

    async function activate(email: string) {
      assert.equal((await api.register(post("register", { email, password }))).status, 202);
      assert.equal((await api.verify(post("verify", { email, code: sent.at(-1)?.code }))).status, 200);
    }

    let loginSuccesses = 0;
    let loginSessions = 0;
    for (let round = 0; round < 5; round += 1) {
      const email = `login-${round}@example.test`;
      await activate(email);
      clock += 61_000;
      assert.equal((await api.requestLoginCode(post("login/code", { email }))).status, 202);
      const code = sent.at(-1)?.code ?? "";
      const before = await sessionsFor(email);
      const responses = await Promise.all(Array.from({ length: 20 }, () => api.confirmLoginCode(post("login/code/verify", { email, code }))));
      const wins = responses.filter((response) => response.status === 200);
      assert.equal(wins.length, 1);
      assert.equal(sessionCookies(wins[0]).some((cookie) => cookie.includes("HttpOnly")), true);
      assert.equal(JSON.stringify(await wins[0].clone().json()).includes(code), false);
      for (const response of responses) {
        if (response.status === 200) continue;
        assert.equal(response.status, 400);
        assert.equal((await response.json() as { error: string }).error, "invalid_code");
        assert.equal(sessionCookies(response).length, 0);
      }
      const createdSessions = await sessionsFor(email) - before;
      assert.equal(createdSessions, 1);
      loginSuccesses += wins.length;
      loginSessions += createdSessions;
    }

    let verifySuccesses = 0;
    for (let round = 0; round < 3; round += 1) {
      const email = `verify-${round}@example.test`;
      assert.equal((await api.register(post("register", { email, password }))).status, 202);
      const code = sent.at(-1)?.code ?? "";
      const responses = await Promise.all(Array.from({ length: 12 }, () => api.verify(post("verify", { email, code }))));
      const wins = responses.filter((response) => response.status === 200).length;
      assert.equal(wins, 1);
      for (const response of responses.filter((item) => item.status !== 200)) {
        assert.equal(response.status, 400);
        assert.equal((await response.json() as { error: string }).error, "invalid_code");
      }
      assert.equal(await sessionsFor(email), 0);
      const status = await tempPool.query("SELECT status FROM accounts WHERE email = $1", [email]);
      assert.equal(status.rows[0].status, "active");
      verifySuccesses += wins;
    }

    let resetSuccesses = 0;
    for (let round = 0; round < 3; round += 1) {
      const email = `reset-${round}@example.test`;
      await activate(email);
      assert.equal((await api.forgot(post("password/forgot", { email }))).status, 202);
      const code = sent.at(-1)?.code ?? "";
      const responses = await Promise.all(Array.from({ length: 12 }, () => api.reset(post("password/reset", { email, code, password: replacement }))));
      const wins = responses.filter((response) => response.status === 200).length;
      assert.equal(wins, 1);
      for (const response of responses.filter((item) => item.status !== 200)) assert.equal(response.status, 400);
      assert.equal((await api.login(post("login", { email, password }))).status, 401);
      assert.equal((await api.login(post("login", { email, password: replacement }))).status, 200);
      assert.equal((await api.reset(post("password/reset", { email, code, password: replacement }))).status, 400);
      resetSuccesses += wins;
    }

    const first = "pair-a@example.test";
    const second = "pair-b@example.test";
    await activate(first);
    await activate(second);
    clock += 61_000;
    assert.equal((await api.requestLoginCode(post("login/code", { email: first }))).status, 202);
    const firstCode = sent.at(-1)?.code ?? "";
    clock += 61_000;
    assert.equal((await api.requestLoginCode(post("login/code", { email: second }))).status, 202);
    const secondCode = sent.at(-1)?.code ?? "";
    const paired = await Promise.all([
      ...Array.from({ length: 10 }, () => api.confirmLoginCode(post("login/code/verify", { email: first, code: firstCode }))),
      ...Array.from({ length: 10 }, () => api.confirmLoginCode(post("login/code/verify", { email: second, code: secondCode }))),
    ]);
    assert.equal(paired.filter((response) => response.status === 200).length, 2);
    assert.equal(await sessionsFor(first), 1);
    assert.equal(await sessionsFor(second), 1);

    let racedWins = 0;
    let racedSessions = 0;
    for (let round = 0; round < 8; round += 1) {
      const email = `race-${round}@example.test`;
      await activate(email);
      clock += 61_000;
      assert.equal((await api.requestLoginCode(post("login/code", { email }))).status, 202);
      const oldCode = sent.at(-1)?.code ?? "";
      const mark = sent.length;
      clock += 61_000;
      const raced = await Promise.all([
        api.requestLoginCode(post("login/code", { email })),
        ...Array.from({ length: 12 }, () => api.confirmLoginCode(post("login/code/verify", { email, code: oldCode }))),
      ]);
      const wins = raced.slice(1).filter((response) => response.status === 200).length;
      assert.ok(wins <= 1);
      assert.equal(await sessionsFor(email), wins);
      assert.equal((await api.confirmLoginCode(post("login/code/verify", { email, code: oldCode }))).status, 400);
      const newest = sent.slice(mark).filter((item) => item.email === email && item.purpose === "login").at(-1)?.code ?? "";
      assert.equal((await api.confirmLoginCode(post("login/code/verify", { email, code: newest }))).status, 200);
      assert.equal(await sessionsFor(email), wins + 1);
      racedWins += wins;
      racedSessions += wins + 1;
    }

    const idle = await tempPool.query(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'"
    );
    assert.equal(Number(idle.rows[0].n), 0);
    console.log(JSON.stringify({
      database: dbName,
      loginParallel: 20,
      loginRounds: 5,
      loginSuccesses,
      loginNewSessions: loginSessions,
      verifyParallel: 12,
      verifySuccesses,
      resetParallel: 12,
      resetSuccesses,
      independentUsers: 2,
      issueVersusConfirmRounds: 8,
      oldCodeSuccesses: racedWins,
      sessionsAfterFreshCode: racedSessions,
    }));
  } finally {
    for (const name of [dbName, cloneName, priorName]) {
      await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [name]);
    }
    if (endAppPool) await endAppPool();
    if (tempPool) await tempPool.end();
    for (const name of [dbName, cloneName, priorName]) {
      await admin.query(`DROP DATABASE IF EXISTS ${name}`);
    }
    await admin.end();
  }
});
