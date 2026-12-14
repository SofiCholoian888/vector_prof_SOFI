import { z } from "zod";
import { loadRuntimeCatalog } from "./runtime-catalog.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAVED_ID = /^(?:profession:prof_\d{3,4}|program:prog_\d{3,4}|program:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|prog_\d{3,4}|trial_\d{3,4}|step_(?:\d{3}|demo_prof_\d{3,4})|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;

export const professionKeySchema = z.union([z.literal("none"), z.string().regex(UUID), z.string().regex(/^prof_\d{3,4}$/)]);

/** Legacy graph program IDs and their typed aliases identify the same record. */
export function savedOpportunityKey(id: string): string {
  const key = id.toLowerCase();
  return /^prog_\d{3,4}$/.test(key) ? `program:${key}` : key;
}

export const educationRouteSchema = z.object({
  professionKey: professionKeySchema,
  completed: z.array(z.number().int().min(0).max(4)).max(5),
  saved: z.array(z.string().regex(SAVED_ID)).max(10_000),
  version: z.number().int().min(1).max(1_000_000).nullable(),
}).strict().superRefine((route, ctx) => {
  if (route.professionKey !== "none" && route.saved.length > 40) {
    ctx.addIssue({ code: "custom", path: ["saved"], message: "Too many saved items" });
  }
  if (new Set(route.completed).size !== route.completed.length) {
    ctx.addIssue({ code: "custom", path: ["completed"], message: "Duplicate route stage" });
  }
  if (new Set(route.saved.map(savedOpportunityKey)).size !== route.saved.length) {
    ctx.addIssue({ code: "custom", path: ["saved"], message: "Duplicate saved id" });
  }
});

export type EducationRouteInput = z.infer<typeof educationRouteSchema>;

export const READ_EDUCATION_ROUTE_SQL = `SELECT id, profession_key, completed, saved_ids, version, updated_at
FROM education_routes
WHERE session_id = $1 AND profession_key = $2`;

export const UPSERT_EDUCATION_ROUTE_SQL = `WITH locked AS (
  SELECT id, version
  FROM education_routes
  WHERE session_id = $1 AND profession_key = $2
  FOR UPDATE
),
updated AS (
  UPDATE education_routes AS route
  SET completed = $3::smallint[],
      saved_ids = $4::text[],
      version = route.version + 1,
      updated_at = now()
  FROM locked
  WHERE route.id = locked.id
    AND locked.version = $5::int
  RETURNING route.id, route.profession_key, route.completed, route.saved_ids, route.version, route.updated_at
),
inserted AS (
  INSERT INTO education_routes (session_id, profession_key, completed, saved_ids)
  SELECT $1, $2, $3::smallint[], $4::text[]
  WHERE NOT EXISTS (SELECT 1 FROM locked)
    AND $5::int IS NULL
  ON CONFLICT (session_id, profession_key) DO NOTHING
  RETURNING id, profession_key, completed, saved_ids, version, updated_at
)
SELECT * FROM updated
UNION ALL
SELECT * FROM inserted`;

type DbQuery = (
  sql: string,
  params?: unknown[]
) => Promise<{ rowCount: number | null; rows: Array<Record<string, unknown>> }>;

export type StoredEducationRoute = {
  route_id?: string;
  professionKey: string;
  completed: number[];
  saved: string[];
  version: number;
  updatedAt: string;
};

function numberList(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => Number(item)).filter((item) => Number.isInteger(item));
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item));
}

export function mapEducationRoute(row: Record<string, unknown>): StoredEducationRoute | null {
  const professionKey = typeof row.profession_key === "string" ? row.profession_key : "";
  const version = Number(row.version);
  const updatedAt = row.updated_at instanceof Date
    ? row.updated_at.toISOString()
    : typeof row.updated_at === "string"
      ? row.updated_at
      : "";
  if ((!UUID.test(professionKey) && !/^prof_\d{3,4}$/.test(professionKey) && professionKey !== "none") || !Number.isInteger(version) || version < 1 || !updatedAt) {
    return null;
  }
  return {
    ...(typeof row.id === "string" ? {route_id:row.id} : {}),
    professionKey,
    completed: numberList(row.completed),
    saved: stringList(row.saved_ids),
    version,
    updatedAt,
  };
}

export async function readEducationRoute(
  query: DbQuery,
  sessionId: string,
  professionKey: string
): Promise<StoredEducationRoute | null> {
  const found = await query(READ_EDUCATION_ROUTE_SQL, [sessionId, professionKey]);
  return found.rows[0] ? mapEducationRoute(found.rows[0]) : null;
}

export async function saveEducationRoute(
  query: DbQuery,
  sessionId: string,
  input: EducationRouteInput
): Promise<{ status: 200 | 201 | 404 | 409; route: StoredEducationRoute | null }> {
  const saved = await query(UPSERT_EDUCATION_ROUTE_SQL, [
    sessionId,
    input.professionKey,
    input.completed,
    input.saved,
    input.version,
  ]);
  const written = saved.rows[0] ? mapEducationRoute(saved.rows[0]) : null;
  if (written) return { status: input.version == null ? 201 : 200, route: written };
  const current = await readEducationRoute(query, sessionId, input.professionKey);
  return { status: current ? 409 : 404, route: current };
}

/** Check graph IDs against the same runtime catalog used for recommendations.
 * Existing unavailable records may be retained or removed, never silently dropped.
 * UUID-based opportunities, age and profession relationships require separate validation.
 */
export function unknownGraphOpportunityIds(saved: string[], catalog = loadRuntimeCatalog().catalog): string[] {
  const programs = new Set(catalog.education_programs.map(item => item.program_id));
  const trials = new Set(catalog.trials.map(item => item.trial_id));
  return saved.filter(id => {
    const key = savedOpportunityKey(id);
    if (/^program:prog_\d{3,4}$/.test(key)) return !programs.has(key.slice(8));
    if (/^trial_\d{3,4}$/.test(key)) return !trials.has(key);
    return false;
  });
}
