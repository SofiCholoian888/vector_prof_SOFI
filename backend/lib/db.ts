import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

const globalForPg = globalThis as unknown as { pgPool?: Pool };

function createPool() {
  if (!process.env.DATABASE_URL) {
    throw new Error(
      "DATABASE_URL is not set. Copy .env.example to .env.local and configure it."
    );
  }

  const requestedMax = Number(process.env.DATABASE_POOL_MAX ?? 30);
  const max = Number.isInteger(requestedMax) && requestedMax >= 1 && requestedMax <= 80 ? requestedMax : 30;
  const requestedTimeout = Number(process.env.DATABASE_CONNECT_TIMEOUT_MS ?? 5_000);
  const connectionTimeoutMillis = Number.isInteger(requestedTimeout) && requestedTimeout >= 1_000 && requestedTimeout <= 30_000 ? requestedTimeout : 5_000;
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis,
    ssl:
      process.env.PGSSL === "true"
        ? {
            rejectUnauthorized: process.env.PGSSL_REJECT_UNAUTHORIZED !== "false",
          }
        : undefined,
  });
  // Idle clients may be disconnected by PostgreSQL or the network. pg removes
  // the failed client; an unhandled EventEmitter error would crash the process.
  pool.on("error", (error: Error & { code?: string }) => {
    const code = typeof error.code === "string" && /^[A-Z0-9_]{1,32}$/.test(error.code) ? error.code : "unknown";
    console.warn("[PostgreSQL] Idle connection lost", { code });
  });
  return pool;
}

export function getPool(): Pool {
  if (!globalForPg.pgPool) {
    globalForPg.pgPool = createPool();
  }
  return globalForPg.pgPool;
}

/** Lazy pool so `next build` can import route modules without DATABASE_URL. */
export const pool = {
  connect: (): Promise<PoolClient> => getPool().connect(),
  query: <T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[]
  ): Promise<QueryResult<T>> => getPool().query<T>(text, values),
};

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  values: unknown[] = []
) {
  return pool.query<T>(text, values);
}

export function isMissingSchemaError(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error)) {
    return false;
  }
  const code = String((error as { code: unknown }).code);
  return code === "42P01" || code === "42703";
}
