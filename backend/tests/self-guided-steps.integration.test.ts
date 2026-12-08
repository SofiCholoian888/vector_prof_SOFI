import assert from "node:assert/strict";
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

test("education_routes.saved_ids stores a self-guided step without a new migration", { skip: listening ? false : "isolated PostgreSQL is not listening on 127.0.0.1:55432" }, async () => {
  if (!/^vector_prof_sync_be15_[0-9]+$/.test(dbName)) throw new Error("Refusing to create a database outside the temporary namespace.");
  const files = (await fs.readdir(migrationDir)).filter((file) => file.endsWith(".sql")).sort();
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
    pool = new pg.Pool({ ...connection, database: dbName, max: 1 });
    const client = await (pool as unknown as { connect: () => Promise<{ query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null }>; release: () => void }> }).connect();
    try {
      await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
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
    const dbQuery=pool.query.bind(pool);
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
  } finally {
    if (pool) await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
  }
});
