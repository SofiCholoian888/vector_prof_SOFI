// Read-only catalog reconciliation against the explicitly configured database.
import pg from "pg";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { loadRuntimeCatalog } from "../lib/runtime-catalog.ts";
import { planProfessionSync, summarizePlan } from "../lib/freeze-profession-sync.ts";

if (process.argv.length !== 2 || !process.env.DATABASE_URL) {
  throw new Error("Set DATABASE_URL for a read-only catalog dry-run. This command takes no arguments.");
}
const raw = JSON.parse(await fs.readFile(new URL("../data/export/navigator.json", import.meta.url), "utf8"));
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

    // Exact catalog identity and junction comparisons; no user records or IDs in output.
    const specs = [
      ["industries", "industries", "industry_id", null],
      ["professions", "professions", "profession_id", "graph_profession_id"],
      ["skills", "skills", "skill_id", null],
      ["organizations", "organizations", "organization_id", "graph_organization_id"],
      ["education_programs", "education_programs", "program_id", "graph_program_id"],
      ["trials", "professional_trials", "trial_id", "graph_trial_id"],
    ];
    const identity = {};
    let mismatch = false;
    for (const [group, table, key, graphKey] of specs) {
      const expectedIds = new Set(raw[group].map(row => row[key]));
      const actual = (await client.query(
        `SELECT id::text, external_id${graphKey ? ", " + graphKey + " AS graph_id" : ""} FROM ${table}`
      )).rows;
      const canonical = actual.filter(row => expectedIds.has(row.external_id));
      const distinct = new Set(canonical.map(row => row.external_id));
      const missing = expectedIds.size - distinct.size;
      const duplicates = canonical.length - distinct.size;
      const wrongGraph = graphKey ? canonical.filter(row => row.graph_id !== row.external_id).length : 0;
      const uuidDigest = createHash("sha256").update(canonical.map(row => row.external_id + ":" + row.id).sort().join("\n")).digest("hex");
      identity[group] = { expected: expectedIds.size, matched: distinct.size, missing, duplicates, wrongGraph, legacyRows: actual.length - canonical.length, uuidDigest };
      mismatch ||= missing > 0 || duplicates > 0 || wrongGraph > 0;
    }
    const linkSpecs = [
      ["skills", "skill_id", "profession_skills", "skills", "skill_id"],
      ["programs", "program_id", "program_professions", "education_programs", "program_id"],
      ["trials", "trial_id", "trial_professions", "professional_trials", "trial_id"],
    ];
    const links = {};
    for (const [field, key, junction, table, fk] of linkSpecs) {
      const expectedPairs = new Set(raw.professions.flatMap(p => (p[field] ?? []).map(l => p.profession_id + ":" + l[key])));
      const actual = (await client.query(
        `SELECT p.external_id AS p, t.external_id AS t FROM ${junction} j
          LEFT JOIN professions p ON p.id=j.profession_id LEFT JOIN ${table} t ON t.id=j.${fk}`
      )).rows;
      const canonicalProfessions = new Set(raw.professions.map(p=>p.profession_id));
      const related = actual.filter(row => canonicalProfessions.has(row.p));
      const pairs = new Set(related.map(row=>row.p+":"+row.t));
      const missing = [...expectedPairs].filter(pair=>!pairs.has(pair)).length;
      const unexpected = [...pairs].filter(pair=>!expectedPairs.has(pair)).length;
      const orphan = actual.filter(row=>row.p==null || row.t==null).length;
      const duplicates = related.length-pairs.size;
      links[junction] = { expected:expectedPairs.size, matched:expectedPairs.size-missing, missing, unexpected, orphan, duplicates };
      mismatch ||= missing>0 || unexpected>0 || orphan>0 || duplicates>0;
    }
    const industryRows = (await client.query("SELECT p.external_id, i.external_id AS industry_id FROM professions p LEFT JOIN industries i ON i.id=p.industry_id")).rows;
    const industriesByProfession = new Map(industryRows.map(row=>[row.external_id,row.industry_id]));
    const wrongIndustry = raw.professions.filter(p=>industriesByProfession.get(p.profession_id)!==p.industry_id).length;
    mismatch ||= wrongIndustry>0;
    console.log(JSON.stringify({
      mode: "read-only", targetCount: expected.length, exactIdentityMatches, summary,
      professionForeignKeys: constraints, identity, links, wrongIndustry,
    }, null, 2));
    if (mismatch || exactIdentityMatches !== expected.length || Object.entries(summary).some(([key, value]) =>
      ["insert", "update", "attach", "conflict"].includes(key) && typeof value === "number" && value > 0
    ) || constraints.some(({ convalidated }) => !convalidated)) process.exitCode = 2;
  } finally {
    try { await client.query("ROLLBACK"); } finally { client.release(); }
  }
} finally {
  await pool.end();
}
