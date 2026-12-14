import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { readUnifiedRoute, removeUnifiedItem, readUnifiedWithProgress, updateUnifiedProgress } from "../lib/unified-education-route.ts";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { STAND_HOST, STAND_PASSWORD, STAND_PORT, STAND_USER } from "../scripts/generation-stand-lib.mjs";

const require = createRequire(new URL("../package.json", import.meta.url));
const pg = require("pg");
const stamp = Date.now();
const dbName = `vector_prof_sync_be15_${stamp}`;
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

test("the canonical plan migrates existing routes and preserves IDs, ownership and contextual writes", { skip: listening ? false : "isolated PostgreSQL is not listening on 127.0.0.1:55432" }, async t => {
  if (!/^vector_prof_sync_be15_[0-9]+$/.test(dbName)) throw new Error("Refusing to create a database outside the temporary namespace.");
  const files = (await fs.readdir(migrationDir)).filter((file) => file.endsWith(".sql")).sort();
  const personalRouteMigration = "024_personal_routes.sql";
  assert.ok(files.includes(personalRouteMigration));
  assert.equal(files.includes("015_account_deletion.sql"), false);
  assert.equal(files.includes("008_education_routes.sql"), true);
  const connection = { host: STAND_HOST, port: Number(STAND_PORT), user: STAND_USER, password: STAND_PASSWORD };
  const admin = new pg.Client({ ...connection, database: "postgres" });
  await admin.connect();
  let pool: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }>; end: () => Promise<void> } | null = null;
  try {
    const identity = await admin.query("SELECT current_database() AS db, inet_server_port() AS port");
    assert.equal(identity.rows[0].db, "postgres");
    assert.notEqual(Number(identity.rows[0].port), 5433);
    await admin.query(`CREATE DATABASE ${dbName} OWNER ${STAND_USER}`);
    pool = new pg.Pool({ ...connection, database: dbName, max: 4 });
    const client = await (pool as unknown as { connect: () => Promise<{ query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null }>; release: () => void }> }).connect();
    try {
      await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
      for (const filename of files.filter(file => file < personalRouteMigration)) {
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
    const sessionId = "11111111-1111-4111-8111-111111111111";
    await pool.query("INSERT INTO sessions (id, track_type) VALUES ($1, 'explore')", [sessionId]);
    await pool.query(
      "INSERT INTO education_routes (session_id, profession_key, completed, saved_ids) VALUES ($1, 'prof_005', ARRAY[0]::smallint[], ARRAY['trial_011', 'step_001']::text[])",
      [sessionId],
    );
    const stored = await pool.query("SELECT saved_ids, version FROM education_routes WHERE session_id = $1 AND profession_key = 'prof_005'", [sessionId]);
    assert.deepEqual(stored.rows[0].saved_ids, ["trial_011", "step_001"]);
    assert.equal(stored.rows[0].version, 1);
    // Same program aliases in two profession rows, plus unrelated progress.
    await pool.query("UPDATE education_routes SET saved_ids=ARRAY['trial_011','step_001','program:prog_024'] WHERE session_id=$1 AND profession_key='prof_005'",[sessionId]);
    await pool.query("INSERT INTO education_routes(session_id,profession_key,completed,saved_ids) VALUES ($1,'prof_006',ARRAY[1]::smallint[],ARRAY['prog_024','trial_002'])",[sessionId]);
    const otherId="22222222-2222-4222-8222-222222222222";
    await pool.query("INSERT INTO sessions(id,track_type) VALUES($1,'explore')",[otherId]);
    await pool.query("INSERT INTO education_routes(session_id,profession_key,saved_ids) VALUES($1,'prof_006',ARRAY['prog_024'])",[otherId]);
    const before = await pool.query("SELECT id, session_id, profession_key, saved_ids, completed, version FROM education_routes ORDER BY id");
    const migration = await fs.readFile(path.join(migrationDir, personalRouteMigration), "utf8");
    await pool.query(`BEGIN; ${migration} COMMIT;`);
    const afterMigration = await pool.query("SELECT id, session_id, profession_key, saved_ids, completed, version FROM education_routes ORDER BY id");
    assert.deepEqual(afterMigration.rows, before.rows);
    const plans = await pool.query("SELECT session_id FROM personal_routes ORDER BY session_id");
    assert.deepEqual(plans.rows.map(plan => plan.session_id), [sessionId, otherId]);
    const otherRoute = before.rows.find(route => route.session_id === otherId)!;
    await assert.rejects(pool.query(
      "INSERT INTO personal_route_selections (session_id,source_route_id,saved_id,position) VALUES ($1,$2,'trial_001',1)",
      [sessionId, otherRoute.id],
    ), (error: { code?: string }) => error.code === "23503");

    const accountId = randomUUID();
    const accountSession = randomUUID();
    const siblingSession = randomUUID();
    const sharedTrial = "trial:trial_011";
    await pool.query("INSERT INTO accounts (id,email,password_hash,status) VALUES ($1,'route-owner@example.test','test-hash','active')", [accountId]);
    await pool.query(
      "INSERT INTO sessions (id,track_type,account_id,education_route_progress) VALUES ($1,'explore',$2,$3),($4,'explore',$2,$5)",
      [
        accountSession, accountId,
        JSON.stringify({ [sharedTrial]: { status: "skipped", reflection: null, updatedAt: "2026-12-01T10:00:00Z" } }),
        siblingSession,
        JSON.stringify({ [sharedTrial]: { status: "in_progress", reflection: null, updatedAt: "2026-12-02T10:00:00Z" } }),
      ],
    );
    await pool.query(
      "INSERT INTO education_routes(session_id,profession_key,saved_ids) VALUES ($1,'prof_005',ARRAY['trial_011']),($2,'prof_005',ARRAY['trial_011','prog_024'])",
      [accountSession, siblingSession],
    );
    const allContexts = "SELECT id, session_id, profession_key, saved_ids, completed, version FROM education_routes ORDER BY id";
    const beforeOwnerMigration = await pool.query(allContexts);
    const ownerMigration = await fs.readFile(path.join(migrationDir, "025_personal_route_owners.sql"), "utf8");
    await pool.query(`BEGIN; ${ownerMigration} COMMIT;`);
    assert.deepEqual((await pool.query(allContexts)).rows, beforeOwnerMigration.rows);

    await pool.query("UPDATE education_routes SET saved_ids=ARRAY['step_001','prog_024'] WHERE id=$1", [otherRoute.id]);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM personal_routes")).rows[0].count, 4);
    const dbQuery=pool.query.bind(pool);
    assert.ok((await readUnifiedRoute(dbQuery, otherId)).some(value => value.key === "step:step_001"));
    const item=(await readUnifiedRoute(dbQuery,sessionId)).find(value=>value.key==="program:prog_024")!;
    assert.equal(item.sources.length,2);
    // Stale source version must not delete even the still-matching source.
    await pool.query("UPDATE education_routes SET version=version+1 WHERE session_id=$1 AND profession_key='prof_006'",[sessionId]);
    assert.equal(await removeUnifiedItem(dbQuery,sessionId,{key:item.key,sources:item.sources}),false);
    const fresh=(await readUnifiedRoute(dbQuery,sessionId)).find(value=>value.key===item.key)!;
    assert.equal(fresh.sources.length,2);
    assert.equal(await updateUnifiedProgress(dbQuery,sessionId,{key:fresh.key,sources:fresh.sources,progress:{status:"done",reflection:"useful"}}),true);
    const done=(await readUnifiedWithProgress(dbQuery,sessionId)).find(value=>value.key===item.key)!;
    assert.equal(done.progress.status,"done");
    assert.equal(done.progress.reflection,"useful");
    assert.ok(done.progress.completedAt);
    assert.equal(await updateUnifiedProgress(dbQuery,sessionId,{key:fresh.key,sources:fresh.sources,progress:{status:"skipped",reflection:null}}),false);
    assert.equal(await removeUnifiedItem(dbQuery,sessionId,{key:fresh.key,sources:fresh.sources}),false);

    assert.equal(await updateUnifiedProgress(dbQuery,sessionId,{key:done.key,sources:done.sources,progress:{status:"done",reflection:"unsure"}}),true);
    const after=(await readUnifiedWithProgress(dbQuery,sessionId)).find(value=>value.key===item.key)!;
    assert.equal(after.progress.completedAt,done.progress.completedAt);
    assert.equal(after.progress.reflection,"unsure");
    const againMigration=await fs.readFile(path.join(migrationDir,"023_education_route_progress.sql"),"utf8");
    await pool.query(againMigration);
    assert.equal((await readUnifiedWithProgress(dbQuery,sessionId)).find(value=>value.key===item.key)?.progress.status,"done");
    assert.equal((await readUnifiedWithProgress(dbQuery,otherId)).find(value=>value.key===item.key)?.progress.status,"planned");
    assert.equal(await removeUnifiedItem(dbQuery,sessionId,{key:after.key,sources:after.sources}),true);
    const metadata=await pool.query("SELECT education_route_progress FROM sessions WHERE id=$1",[sessionId]);
    assert.deepEqual(metadata.rows[0].education_route_progress,{});
    assert.equal((await readUnifiedRoute(dbQuery,sessionId)).some(value=>value.key===item.key),false);
    assert.equal((await readUnifiedRoute(dbQuery,otherId)).some(value=>value.key===item.key),true);
    const kept=await pool.query("SELECT profession_key,completed,saved_ids,version FROM education_routes WHERE session_id=$1 ORDER BY profession_key",[sessionId]);
    assert.deepEqual(kept.rows.map(row=>({profession:row.profession_key,completed:row.completed,saved:row.saved_ids,version:row.version})),[
      {profession:"prof_005",completed:[0],saved:["trial_011","step_001"],version:4},
      {profession:"prof_006",completed:[1],saved:["trial_002"],version:5},
    ]);
    assert.equal(await removeUnifiedItem(dbQuery,sessionId,{key:fresh.key,sources:fresh.sources}),false);

    await assert.rejects(
      pool.query(
        "INSERT INTO education_routes (session_id, profession_key, completed, saved_ids) VALUES ($1, 'prof_005', '{}', ARRAY['step_001']::text[])",
        [sessionId],
      ),
      (error: { code?: string }) => error.code === "23505",
    );
    await pool.query("DELETE FROM sessions WHERE id=$1", [otherId]);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM personal_routes")).rows[0].count, 3);
    assert.deepEqual(await readUnifiedRoute(dbQuery, otherId), []);

    await t.test("preexisting account sessions share progress and a newly attached session keeps its routes", async () => {
      const membership = await dbQuery("SELECT plan_id FROM personal_routes WHERE session_id IN ($1,$2)", [accountSession, siblingSession]);
      assert.equal(new Set(membership.rows.map(row => row.plan_id)).size, 1);
      const accountPlanId = membership.rows[0].plan_id;
      const original = await readUnifiedWithProgress(dbQuery, accountSession, accountId);
      assert.deepEqual(original, await readUnifiedWithProgress(dbQuery, siblingSession, accountId));
      const shared = original.find(value => value.key === sharedTrial)!;
      assert.equal(shared.progress.status, "in_progress");
      assert.equal(new Set(shared.sources.map(source => source.routeId)).size, 2);
      assert.deepEqual(await readUnifiedRoute(dbQuery, accountSession), []);
      assert.deepEqual(await readUnifiedRoute(dbQuery, accountSession, randomUUID()), []);
      assert.equal(await removeUnifiedItem(dbQuery, accountSession, shared, randomUUID()), false);

      const anonymous = (await readUnifiedRoute(dbQuery, sessionId)).find(value => value.key === sharedTrial)!;
      assert.equal(await updateUnifiedProgress(dbQuery, sessionId, {...anonymous, progress:{status:"done",reflection:"useful"}}), true);
      const completed = (await readUnifiedWithProgress(dbQuery, sessionId)).find(value => value.key === sharedTrial)!;
      await dbQuery("UPDATE sessions SET account_id=$2 WHERE id=$1", [sessionId, accountId]);
      assert.equal((await dbQuery("SELECT plan_id FROM personal_routes WHERE session_id=$1", [sessionId])).rows[0].plan_id, accountPlanId);
      assert.equal((await dbQuery("SELECT id FROM education_routes WHERE id=$1", [anonymous.sources[0].routeId])).rowCount, 1);
      assert.deepEqual(await readUnifiedRoute(dbQuery, sessionId), []);
      assert.equal(await removeUnifiedItem(dbQuery, sessionId, completed), false);
      const joined = (await readUnifiedWithProgress(dbQuery, accountSession, accountId)).find(value => value.key === sharedTrial)!;
      assert.equal(joined.sources.length, 3);
      assert.deepEqual(joined.progress, completed.progress);

      const attempts = await Promise.all([
        updateUnifiedProgress(dbQuery, accountSession, {...joined, progress:{status:"done",reflection:"unsure"}}, accountId),
        updateUnifiedProgress(dbQuery, siblingSession, {...joined, progress:{status:"in_progress",reflection:null}}, accountId),
      ]);
      assert.equal(attempts.filter(Boolean).length, 1);
      const fresh = (await readUnifiedWithProgress(dbQuery, siblingSession, accountId)).find(value => value.key === sharedTrial)!;
      assert.equal(await removeUnifiedItem(dbQuery, siblingSession, fresh, accountId), true);
      for (const id of [accountSession, siblingSession, sessionId]) {
        assert.ok(!(await readUnifiedRoute(dbQuery, id, accountId)).some(value => value.key === sharedTrial));
      }
    });
  } finally {
    if (pool) await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
  }
});
