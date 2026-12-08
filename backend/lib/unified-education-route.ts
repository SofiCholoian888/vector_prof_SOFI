import { mapEducationRoute, professionKeySchema } from "./education-route.ts";
import { loadRuntimeCatalog } from "./runtime-catalog.ts";
import { findSelfGuidedStep } from "./self-guided-steps.ts";
import { z } from "zod";

export type UnifiedRouteItem = {
  key: string;
  kind: "program" | "trial" | "step" | "unknown";
  id: string;
  sources: { professionKey: string; savedId: string; version: number }[];
};

export const READ_UNIFIED_ROUTE_SQL = `SELECT id, profession_key, completed, saved_ids, version, updated_at
FROM education_routes
WHERE session_id = $1
ORDER BY profession_key`;

function identity(savedId: string): Pick<UnifiedRouteItem, "key" | "kind" | "id"> {
  const raw = savedId.toLowerCase();
  if (raw.startsWith("program:") || /^prog_\d{3,4}$/.test(raw)) {
    const id = raw.replace(/^program:/, "");
    return {key: `program:${id}`, kind:"program", id};
  }
  if (/^trial_\d{3,4}$/.test(raw)) return {key:`trial:${raw}`,kind:"trial",id:raw};
  if (/^step_/.test(raw)) return {key:`step:${raw}`,kind:"step",id:raw};
  // Legacy bare UUIDs have no stored type. Do not invent a type or merge
  // them with typed IDs without a catalog identity check.
  return {key:`unknown:${raw}`,kind:"unknown",id:raw};
}

export function projectUnifiedRoute(rows: Record<string, unknown>[]): UnifiedRouteItem[] {
  const items = new Map<string, UnifiedRouteItem>();
  for (const row of rows) {
    const route = mapEducationRoute(row);
    if (!route) throw new Error("Invalid stored education route");
    for (const savedId of route.saved) {
      const item = identity(savedId);
      const current = items.get(item.key) ?? {...item,sources:[]};
      if (!current.sources.some(source => source.professionKey === route.professionKey && source.savedId === savedId)) {
        current.sources.push({professionKey:route.professionKey,savedId,version:route.version});
      }
      items.set(item.key,current);
    }
  }
  return [...items.values()];
}

export async function readUnifiedRoute(query: (sql:string,params:unknown[])=>Promise<{rows:Record<string,unknown>[]}>, sessionId: string) {
  const rows = await query(READ_UNIFIED_ROUTE_SQL,[sessionId]);
  return projectUnifiedRoute(rows.rows);
}

/** Titles come from the approved catalog, not the current recommendation snapshot.
 * Unknown, unpublished and age-restricted records remain removable without exposing content.
 */
export function decorateUnifiedRoute(items: UnifiedRouteItem[], grade: number | null, catalog = loadRuntimeCatalog().catalog) {
  return items.map(item => {
    let title: string | null = null;
    if (grade !== null && Number.isInteger(grade) && grade >= 6 && grade <= 11) {
      if (item.kind === "program") {
        const program = catalog.education_programs.find(p => p.program_id === item.id);
        if (program && (grade >= 9 || program.level === "дополнительное образование")) title = program.name;
      } else if (item.kind === "trial") {
        const trial = catalog.trials.find(t => t.trial_id === item.id);
        if (trial && trial.availability_status !== "прошло") title = trial.title;
      } else if (item.kind === "step") {
        title = findSelfGuidedStep(item.id)?.title ?? null;
      }
    }
    return {...item,title};
  });
}

const unifiedSourceSnapshotSchema = z.object({
  key: z.string().regex(/^(?:program|trial|step|unknown):[a-z0-9_-]{1,80}$/),
  sources: z.array(z.object({
    professionKey: professionKeySchema,
    savedId: z.string().min(1).max(100),
    version: z.number().int().positive(),
  }).strict()).min(1).max(320).refine(sources => new Set(sources.map(s => JSON.stringify([s.professionKey,s.savedId]))).size === sources.length),
}).strict();
export const removeUnifiedItemSchema = unifiedSourceSnapshotSchema;
export const progressSchema = z.object({status:z.enum(["planned","in_progress","done","skipped"]),reflection:z.enum(["useful","unsure","not_useful"]).nullable()}).strict();
export const updateUnifiedProgressSchema = unifiedSourceSnapshotSchema.extend({progress:progressSchema}).strict();
export type UnifiedProgress = z.infer<typeof progressSchema> & {completedAt:string|null;updatedAt:string|null};

/** Lock the existing session rows in deterministic order, compare EVERY source
 * and its version, then remove all matching aliases in one atomic statement.
 * A stale per-profession PUT will subsequently fail its existing version check.
 * A concurrent insert of a new source may be ordered after this removal.
 */
const LOCK_UNIFIED_SOURCES_SQL = `WITH locked AS MATERIALIZED (
  SELECT id, profession_key, saved_ids, version FROM education_routes
  WHERE session_id = $1 ORDER BY profession_key FOR UPDATE
), actual AS (
  SELECT l.profession_key, s.saved_id, l.version
  FROM locked l CROSS JOIN LATERAL unnest(l.saved_ids) AS s(saved_id)
  WHERE CASE
    WHEN lower(s.saved_id) ~ '^prog_[0-9]{3,4}$' THEN 'program:' || lower(s.saved_id)
    WHEN lower(s.saved_id) LIKE 'program:%' THEN lower(s.saved_id)
    WHEN lower(s.saved_id) ~ '^trial_[0-9]{3,4}$' THEN 'trial:' || lower(s.saved_id)
    WHEN left(lower(s.saved_id),5) = 'step_' THEN 'step:' || lower(s.saved_id)
    ELSE 'unknown:' || lower(s.saved_id)
  END = $2
), expected AS (
  SELECT "professionKey" AS profession_key, "savedId" AS saved_id, version
  FROM jsonb_to_recordset($3::jsonb) AS e("professionKey" text,"savedId" text,version int)
), difference AS (
  (SELECT * FROM actual EXCEPT SELECT * FROM expected)
  UNION ALL
  (SELECT * FROM expected EXCEPT SELECT * FROM actual)
 )`;

export const REMOVE_UNIFIED_ITEM_SQL = `${LOCK_UNIFIED_SOURCES_SQL}, updated AS (
  UPDATE education_routes r SET
    saved_ids = ARRAY(SELECT s.saved_id FROM unnest(l.saved_ids) WITH ORDINALITY AS s(saved_id,ord)
      WHERE NOT EXISTS (SELECT 1 FROM actual a WHERE a.profession_key=l.profession_key AND a.saved_id=s.saved_id)
      ORDER BY s.ord),
    version = r.version + 1, updated_at = now()
  FROM locked l
  WHERE r.id=l.id AND EXISTS (SELECT 1 FROM actual a WHERE a.profession_key=l.profession_key)
    AND NOT EXISTS (SELECT 1 FROM difference)
  RETURNING r.id
)
 , cleared AS (
  UPDATE sessions s SET education_route_progress = s.education_route_progress - $2::text
  WHERE s.id=$1 AND EXISTS (SELECT 1 FROM updated)
  RETURNING s.id
)
SELECT COUNT(*)::int AS changed FROM updated`;

export async function removeUnifiedItem(query: (sql:string,params:unknown[])=>Promise<{rows:Record<string,unknown>[]}>, sessionId: string, input: z.infer<typeof removeUnifiedItemSchema>): Promise<boolean> {
  const result = await query(REMOVE_UNIFIED_ITEM_SQL,[sessionId,input.key,JSON.stringify(input.sources)]);
  return Number(result.rows[0]?.changed ?? 0) > 0;
}

export const UPDATE_UNIFIED_PROGRESS_SQL = `${LOCK_UNIFIED_SOURCES_SQL}, updated AS (
  UPDATE education_routes r SET version=r.version+1, updated_at=now()
  FROM locked l WHERE r.id=l.id AND EXISTS (SELECT 1 FROM actual a WHERE a.profession_key=l.profession_key)
    AND NOT EXISTS (SELECT 1 FROM difference)
  RETURNING r.id
), progress AS (
  UPDATE sessions s SET education_route_progress = jsonb_set(s.education_route_progress, ARRAY[$2::text], jsonb_build_object(
    'status',$4::text,'reflection',$5::text,
    'completedAt', CASE WHEN $4::text='done' THEN
      COALESCE(s.education_route_progress -> $2::text ->> 'completedAt', to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ELSE NULL END,
    'updatedAt',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  ), true)
  WHERE s.id=$1 AND EXISTS (SELECT 1 FROM updated)
  RETURNING s.id
)
SELECT COUNT(*)::int AS changed FROM progress`;

export async function updateUnifiedProgress(query: (sql:string,params:unknown[])=>Promise<{rows:Record<string,unknown>[]}>, sessionId: string, input: z.infer<typeof updateUnifiedProgressSchema>): Promise<boolean> {
  const result = await query(UPDATE_UNIFIED_PROGRESS_SQL,[sessionId,input.key,JSON.stringify(input.sources),input.progress.status,input.progress.reflection]);
  return Number(result.rows[0]?.changed ?? 0)>0;
}

export function progressFor(key:string, value:unknown):UnifiedProgress {
  const map=value && typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};
  const row=map[key] && typeof map[key]==="object"?map[key] as Record<string,unknown>:{};
  const parsed=progressSchema.safeParse({status:row.status,reflection:row.reflection});
  if(!parsed.success)return {status:"planned",reflection:null,completedAt:null,updatedAt:null};
  return {...parsed.data,completedAt:parsed.data.status==="done"&&typeof row.completedAt==="string"?row.completedAt:null,updatedAt:typeof row.updatedAt==="string"?row.updatedAt:null};
}

export const READ_UNIFIED_WITH_PROGRESS_SQL = `SELECT r.id,r.profession_key,r.completed,r.saved_ids,r.version,r.updated_at,p.school_grade,s.education_route_progress
FROM education_routes r JOIN sessions s ON s.id=r.session_id LEFT JOIN profiles p ON p.session_id=s.id
WHERE r.session_id=$1 ORDER BY r.profession_key`;

export async function readUnifiedWithProgress(query:(sql:string,params:unknown[])=>Promise<{rows:Record<string,unknown>[]}>,sessionId:string) {
  const {rows}=await query(READ_UNIFIED_WITH_PROGRESS_SQL,[sessionId]);
  const grade=rows[0]?.school_grade;
  return decorateUnifiedRoute(projectUnifiedRoute(rows),grade==null?null:Number(grade)).map(item=>({...item,progress:progressFor(item.key,rows[0]?.education_route_progress)}));
}
