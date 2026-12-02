// Read-only catalog reconciliation against the explicitly configured database.
import pg from "pg";
import { loadRuntimeCatalog } from "../lib/runtime-catalog.ts";
import { planProfessionSync, summarizePlan } from "../lib/freeze-profession-sync.ts";

if (process.argv.length !== 2 || !process.env.DATABASE_URL) {
  throw new Error("Set DATABASE_URL for a read-only catalog dry-run. This command takes no arguments.");
}
const runtime = loadRuntimeCatalog();
if (runtime.origin !== "data_freeze_1") {
  throw new Error("Canonical Freeze catalog required.");
}
const expected = runtime.catalog.professions.map(({ profession_id, name, what_kid_does }) => ({
  professionId: profession_id, name, description: what_kid_does || null,
}));
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
try {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL statement_timeout = '10s'");
    const { rows } = await client.query(
      'SELECT id, external_id AS "externalId", title, description, graph_profession_id AS "graphProfessionId" FROM professions',
    );
    const { rows: constraints } = await client.query(
      "SELECT conname, convalidated FROM pg_constraint WHERE contype = 'f' AND confrelid = 'professions'::regclass ORDER BY conname",
    );
    const plan = planProfessionSync(rows, expected);
    const summary = summarizePlan(plan);
    const ids = new Set(expected.map(p => p.professionId));
    const uids = new Map();
    for (const row of rows) {
      if (!ids.has(row.externalId)) continue;
      const matches = uids.get(row.externalId) ?? [];
      matches.push(row);
      uids.set(row.externalId, matches);
    }
    const exactIdentityMatches = [...uids].filter(([id, matches]) =>
      matches.length === 1 && matches[0].graphProfessionId === id).length;
    console.log(JSON.stringify({
      mode: "read-only", targetCount: expected.length, exactIdentityMatches, summary,
      professionForeignKeys: constraints,
    }, null, 2));
    if (exactIdentityMatches !== expected.length || Object.entries(summary).some(([key, value]) =>
      ["insert", "update", "attach", "conflict"].includes(key) && typeof value === "number" && value > 0
    ) || constraints.some(({ convalidated }) => !convalidated)) process.exitCode = 2;
  } finally {
    try { await client.query("ROLLBACK"); } finally { client.release(); }
  }
} finally {
  await pool.end();
}
