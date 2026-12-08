// Synthetic disaster-recovery drill only. Never accepts production credentials or a remote host.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, openSync, closeSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { assertStandInvocation, CLEAN_DATABASE, STAND_USER, STAND_PASSWORD } from "./generation-stand-lib.mjs";

const sourceUrl = new URL(assertStandInvocation(process.env));
assert.equal(sourceUrl.pathname, "/" + CLEAN_DATABASE);
assert.equal(process.env.DR_CONFIRM_SYNTHETIC, "true");
const container = process.env.DR_PG_CONTAINER ?? "";
assert.match(container, /^[a-f0-9]{64}$/);
const target = "vector_prof_dr_" + randomUUID().replaceAll("-", "");
const adminUrl = new URL(sourceUrl); adminUrl.pathname = "/postgres";
const targetUrl = new URL(sourceUrl); targetUrl.pathname = "/" + target;
const admin = new pg.Client({ connectionString: adminUrl.href });
const source = new pg.Client({ connectionString: sourceUrl.href });
const restored = new pg.Client({ connectionString: targetUrl.href });
const tmp = mkdtempSync(join(tmpdir(), "vector-dr-"));
const dump = join(tmp, "synthetic.dump");
let created = false;
function docker(args, options = {}) {
  const run = spawnSync("docker", args, { timeout: 90000, maxBuffer: 8 * 1024 * 1024, ...options });
  if (run.error || run.status !== 0) throw new Error("Local Docker PostgreSQL command failed: " + args[0] + " / " + (run.error?.message ?? run.status));
  return run.stdout;
}
function cli(args, options) {
  return docker(["exec", "-i", "-e", "PGPASSWORD=" + STAND_PASSWORD, container, ...args], options);
}
const hash = (value) => createHash("sha256").update(value).digest("hex");
async function snapshot(client) {
  const { rows } = await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename");
  const tables = {};
  for (const { tablename } of rows) {
    assert.match(tablename, /^[a-z0-9_]+$/);
    const values = (await client.query('SELECT to_jsonb(t)::text AS row FROM public."' + tablename + '" t ORDER BY 1')).rows;
    tables[tablename] = { count: values.length, sha256: hash(values.map(x => x.row).join("\n")) };
  }
  const constraints = (await client.query("SELECT conrelid::regclass::text AS relation, conname, contype, convalidated, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE connamespace='public'::regnamespace ORDER BY 1,2")).rows;
  assert.ok(constraints.length > 0);
  assert.ok(constraints.every(x => x.convalidated));
  return { tables, constraints };
}
try {
  const ports = docker(["port", container, "5432/tcp"], { encoding: "utf8" });
  assert.match(ports, /:55432\s*$/m);
  await admin.connect();
  await source.connect();
  const identity = (await source.query("SELECT current_database() AS db,current_user AS usr,system_identifier::text FROM pg_control_system()")).rows[0];
  assert.equal(identity.db, CLEAN_DATABASE); assert.equal(identity.usr, STAND_USER);
  const localIdentity = cli(["psql","-X","-A","-t","-U",STAND_USER,"-d",CLEAN_DATABASE,"-c","SELECT system_identifier::text FROM pg_control_system()"], { encoding: "utf8" }).trim();
  assert.equal(localIdentity, identity.system_identifier);
  // Only test-created synthetic data: two attempts for one account, route and completed AI job.
  const account = randomUUID(), session = randomUUID(), first = randomUUID(), second = randomUUID(), recommendation = randomUUID(), job = randomUUID();
  await source.query("BEGIN");
  await source.query("INSERT INTO accounts(id,email,status,verified_at) VALUES($1,$2,'active',now())",[account,"dr-"+account+"@example.test"]);
  await source.query("INSERT INTO sessions(id,track_type,account_id) VALUES($1,'explore',$2)",[session,account]);
  await source.query("INSERT INTO profiles(session_id,school_grade) VALUES($1,9)",[session]);
  await source.query("INSERT INTO diagnostics(id,session_id) VALUES($1,$3),($2,$3)",[first,second,session]);
  await source.query("INSERT INTO diagnostic_answers(diagnostic_id,question_id,answer) VALUES($1,'dr1','[\"tech\"]'::jsonb),($2,'dr2','[\"nature\"]'::jsonb)",[first,second]);
  await source.query("INSERT INTO recommendations(id,session_id,summary,hypotheses) VALUES($1,$2,'Synthetic recovery fixture','[]')",[recommendation,session]);
  await source.query("INSERT INTO generation_jobs(id,session_id,client_request_id,input_hash,status,recommendation_id) VALUES($1,$2,$3,'dr-fixture','completed',$4)",[job,session,randomUUID(),recommendation]);
  await source.query("UPDATE recommendations SET generation_job_id=$1 WHERE id=$2",[job,recommendation]);
  await source.query("INSERT INTO education_routes(session_id,profession_key,completed,saved_ids) VALUES($1,'prof_004',ARRAY[0,1]::smallint[],ARRAY['dr-step'])",[session]);
  await source.query("INSERT INTO bvb_imports(session_id,confirmed_grade,grade_provenance,extraction_status,profile) VALUES($1,9,'confirmed_by_user','failed','{}')",[session]);
  await source.query("COMMIT");
  const before = await snapshot(source);
  for(const name of ["accounts","sessions","diagnostics","diagnostic_answers","recommendations","generation_jobs","education_routes","bvb_imports","schema_migrations","professions"]) assert.ok(before.tables[name]?.count > 0, name);
  assert.equal(before.tables.diagnostics.count,2);
  assert.equal(before.tables.professions.count,152);
  const start = performance.now();
  const fd = openSync(dump, "wx", 0o600);
  try { cli(["pg_dump","-U",STAND_USER,"-d",CLEAN_DATABASE,"--format=custom","--no-owner","--no-acl"], {stdio:["ignore",fd,"pipe"]}); }
  finally { closeSync(fd); }
  const backupMs = Math.round(performance.now()-start);
  const dumpBytes = statSync(dump).size;
  assert.ok(dumpBytes>0);
  const dumpHash = hash(readFileSync(dump));
  await admin.query("CREATE DATABASE " + target + " OWNER " + STAND_USER);
  created = true;
  const restoreStart = performance.now();
  const input = openSync(dump, "r");
  try { cli(["pg_restore","-U",STAND_USER,"-d",target,"--no-owner","--no-acl","--exit-on-error","--single-transaction"],{stdio:[input,"pipe","pipe"]}); }
  finally {closeSync(input);}
  const restoreMs=Math.round(performance.now()-restoreStart);
  await restored.connect();
  const after = await snapshot(restored);
  assert.deepEqual(after,before);
  console.log(JSON.stringify({scope:"synthetic isolated database only",backupMs,restoreMs,dumpBytes,dumpHash,tableCounts:Object.fromEntries(Object.entries(after.tables).map(([k,v])=>[k,v.count])),validatedConstraints:after.constraints.length,identical:true,productionRpoRto:null}));
} finally {
  await restored.end().catch(()=>{});
  await source.end().catch(()=>{});
  if(created) await admin.query("DROP DATABASE " + target);
  await admin.end().catch(()=>{});
  rmSync(tmp,{recursive:true,force:true});
}
