import { getPool } from "../lib/db.ts";

const pool = getPool();
try {
  await pool.query("SELECT 1 FROM generation_jobs LIMIT 1");
} catch {
  console.error("Worker cannot access the PostgreSQL queue.");
  process.exitCode = 1;
} finally {
  await pool.end();
}
