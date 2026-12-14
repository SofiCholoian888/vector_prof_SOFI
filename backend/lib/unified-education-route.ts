import { mapEducationRoute, professionKeySchema } from "./education-route.ts";
import { loadRuntimeCatalog } from "./runtime-catalog.ts";
import { findSelfGuidedStep } from "./self-guided-steps.ts";
import { z } from "zod";

export type UnifiedRouteItem = {
  key: string;
  kind: "program" | "trial" | "step" | "unknown";
  id: string;
  sources: { routeId?: string; professionKey: string; savedId: string; version: number }[];
};

type RouteQuery = (sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

export const READ_UNIFIED_WITH_PROGRESS_SQL = `SELECT
  route.id, route.profession_key, route.completed, route.version, route.updated_at,
  array_agg(selection.saved_id ORDER BY selection.position) AS saved_ids,
  profile.school_grade, plan.progress AS education_route_progress
FROM sessions viewer
JOIN personal_routes membership ON membership.session_id = viewer.id
JOIN personal_route_plans plan ON plan.id = membership.plan_id
  AND plan.account_id IS NOT DISTINCT FROM viewer.account_id
JOIN personal_routes member ON member.plan_id = plan.id
JOIN personal_route_selections selection ON selection.session_id = member.session_id
JOIN education_routes route ON route.id = selection.source_route_id
LEFT JOIN profiles profile ON profile.session_id = viewer.id
WHERE viewer.id = $1 AND viewer.account_id IS NOT DISTINCT FROM $2::uuid
GROUP BY route.id, profile.school_grade, plan.progress
ORDER BY route.profession_key, route.id`;

export function unifiedItemIdentity(savedId: string): Pick<UnifiedRouteItem, "key" | "kind" | "id"> {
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
      const item = unifiedItemIdentity(savedId);
      const current: UnifiedRouteItem = items.get(item.key) ?? { ...item, sources: [] };
      if (!current.sources.some(source => source.routeId === route.route_id && source.professionKey === route.professionKey && source.savedId === savedId)) {
        current.sources.push({
          ...(route.route_id ? { routeId: route.route_id } : {}),
          professionKey: route.professionKey,
          savedId,
          version: route.version,
        });
      }
      items.set(item.key,current);
    }
  }
  return [...items.values()];
}

export async function readUnifiedRoute(query: RouteQuery, sessionId: string, accountId: string | null = null) {
  const rows = await query(READ_UNIFIED_WITH_PROGRESS_SQL, [sessionId, accountId]);
  return projectUnifiedRoute(rows.rows);
}

/** Titles come from the approved catalog, not the current recommendation snapshot.
 * Unknown, unpublished and age-restricted records remain removable without exposing content.
 */
export function decorateUnifiedRoute(items: UnifiedRouteItem[], grade: number | null, catalog = loadRuntimeCatalog().catalog) {
  return items.map(item => {
    let title: string | null = null;
    if (grade !== null && Number.isInteger(grade) && grade >= 1 && grade <= 5 && item.kind === "trial" &&
        item.sources.some(source => source.professionKey === "none")) {
      const trial = catalog.trials.find(record => record.trial_id === item.id);
      const age = grade + 6;
      if (trial && trial.availability_status !== "прошло" &&
          (trial.age_min == null || age >= trial.age_min) && (trial.age_max == null || age <= trial.age_max)) {
        return {...item, title: trial.title, sourceUrl: trial.source_url};
      }
    }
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
    routeId: z.string().uuid().optional(),
    professionKey: professionKeySchema,
    savedId: z.string().min(1).max(100),
    version: z.number().int().positive(),
  }).strict()).min(1).max(2000).refine(sources => new Set(sources.map(s => JSON.stringify([s.routeId ?? s.professionKey, s.savedId]))).size === sources.length),
}).strict();
export const removeUnifiedItemSchema = unifiedSourceSnapshotSchema;
export const progressSchema = z.object({status:z.enum(["planned","in_progress","done","skipped"]),reflection:z.enum(["useful","unsure","not_useful"]).nullable()}).strict();
export const updateUnifiedProgressSchema = unifiedSourceSnapshotSchema.extend({progress:progressSchema}).strict();
export type UnifiedProgress = z.infer<typeof progressSchema> & {completedAt:string|null;updatedAt:string|null};

// Recheck ownership under lock so an anonymous request admitted just before
// a session is claimed cannot operate on its new account's plan.
const LOCK_UNIFIED_SOURCES_SQL = `WITH viewer AS MATERIALIZED (
  SELECT id, account_id FROM sessions
  WHERE id = $1 AND account_id IS NOT DISTINCT FROM $4::uuid
  FOR UPDATE
), scope AS MATERIALIZED (
  SELECT plan.id FROM viewer
  JOIN personal_routes membership ON membership.session_id = viewer.id
  JOIN personal_route_plans plan ON plan.id = membership.plan_id
    AND plan.account_id IS NOT DISTINCT FROM viewer.account_id
  FOR UPDATE OF plan
), locked AS MATERIALIZED (
  SELECT route.id, route.session_id, route.profession_key, route.saved_ids, route.version
  FROM scope
  JOIN personal_routes member ON member.plan_id = scope.id
  JOIN education_routes route ON route.session_id = member.session_id
  WHERE EXISTS (SELECT 1 FROM unnest(route.saved_ids) AS item(saved_id)
    WHERE personal_route_item_key(item.saved_id) = $2)
  ORDER BY route.id FOR UPDATE OF route
), actual AS (
  SELECT l.id AS route_id, l.profession_key, item.saved_id, l.version
  FROM locked l CROSS JOIN LATERAL unnest(l.saved_ids) AS item(saved_id)
  WHERE personal_route_item_key(item.saved_id) = $2
), expected AS (
  SELECT COALESCE(e."routeId", legacy.id), e."professionKey", e."savedId", e.version
  FROM jsonb_to_recordset($3::jsonb) AS e("routeId" uuid, "professionKey" text, "savedId" text, version int)
  LEFT JOIN locked legacy ON e."routeId" IS NULL AND legacy.session_id = $1 AND legacy.profession_key = e."professionKey"
), difference AS (
  (SELECT * FROM actual EXCEPT SELECT * FROM expected)
  UNION ALL
  (SELECT * FROM expected EXCEPT SELECT * FROM actual)
)`;

const MIRROR_VIEWER_PROGRESS_SQL = `mirror AS (
  UPDATE sessions viewer SET education_route_progress = progress.items
  FROM progress WHERE viewer.id = $1
  RETURNING viewer.id
)`;

export const REMOVE_UNIFIED_ITEM_SQL = `${LOCK_UNIFIED_SOURCES_SQL}, updated AS (
  UPDATE education_routes r SET
    saved_ids = ARRAY(SELECT s.saved_id FROM unnest(l.saved_ids) WITH ORDINALITY AS s(saved_id,ord)
      WHERE NOT EXISTS (SELECT 1 FROM actual a WHERE a.route_id=l.id AND a.saved_id=s.saved_id)
      ORDER BY s.ord),
    version = r.version + 1, updated_at = now()
  FROM locked l
  WHERE r.id=l.id AND EXISTS (SELECT 1 FROM actual a WHERE a.route_id=l.id)
    AND NOT EXISTS (SELECT 1 FROM difference)
  RETURNING r.id
), progress AS (
  UPDATE personal_route_plans plan SET progress = plan.progress - $2::text
  FROM scope WHERE plan.id = scope.id AND EXISTS (SELECT 1 FROM updated)
  RETURNING plan.progress AS items
), ${MIRROR_VIEWER_PROGRESS_SQL}
SELECT COUNT(*)::int AS changed FROM mirror`;

export async function removeUnifiedItem(query: RouteQuery, sessionId: string, input: z.infer<typeof removeUnifiedItemSchema>, accountId: string | null = null): Promise<boolean> {
  const result = await query(REMOVE_UNIFIED_ITEM_SQL, [sessionId, input.key, JSON.stringify(input.sources), accountId]);
  return Number(result.rows[0]?.changed ?? 0) > 0;
}

export const UPDATE_UNIFIED_PROGRESS_SQL = `${LOCK_UNIFIED_SOURCES_SQL}, updated AS (
  UPDATE education_routes r SET version=r.version+1, updated_at=now()
  FROM locked l WHERE r.id=l.id AND EXISTS (SELECT 1 FROM actual a WHERE a.route_id=l.id)
    AND NOT EXISTS (SELECT 1 FROM difference)
  RETURNING r.id
), progress AS (
  UPDATE personal_route_plans plan SET progress = jsonb_set(plan.progress, ARRAY[$2::text], jsonb_build_object(
    'status',$5::text,'reflection',$6::text,
    'completedAt', CASE WHEN $5::text='done' THEN
      COALESCE(plan.progress -> $2::text ->> 'completedAt', to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ELSE NULL END,
    'updatedAt',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  ), true)
  FROM scope WHERE plan.id = scope.id AND EXISTS (SELECT 1 FROM updated)
  RETURNING plan.progress AS items
), ${MIRROR_VIEWER_PROGRESS_SQL}
SELECT COUNT(*)::int AS changed FROM mirror`;

export async function updateUnifiedProgress(query: RouteQuery, sessionId: string, input: z.infer<typeof updateUnifiedProgressSchema>, accountId: string | null = null): Promise<boolean> {
  const result = await query(UPDATE_UNIFIED_PROGRESS_SQL, [sessionId, input.key, JSON.stringify(input.sources), accountId, input.progress.status, input.progress.reflection]);
  return Number(result.rows[0]?.changed ?? 0)>0;
}

export function progressFor(key:string, value:unknown):UnifiedProgress {
  const map=value && typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};
  const row=map[key] && typeof map[key]==="object"?map[key] as Record<string,unknown>:{};
  const parsed=progressSchema.safeParse({status:row.status,reflection:row.reflection});
  if(!parsed.success)return {status:"planned",reflection:null,completedAt:null,updatedAt:null};
  return {...parsed.data,completedAt:parsed.data.status==="done"&&typeof row.completedAt==="string"?row.completedAt:null,updatedAt:typeof row.updatedAt==="string"?row.updatedAt:null};
}

export async function readUnifiedWithProgress(query: RouteQuery, sessionId: string, accountId: string | null = null) {
  const {rows}=await query(READ_UNIFIED_WITH_PROGRESS_SQL, [sessionId, accountId]);
  const grade=rows[0]?.school_grade;
  return decorateUnifiedRoute(projectUnifiedRoute(rows),grade==null?null:Number(grade)).map(item=>({...item,progress:progressFor(item.key,rows[0]?.education_route_progress)}));
}
