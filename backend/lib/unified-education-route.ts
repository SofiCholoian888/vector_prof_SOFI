import { mapEducationRoute } from "./education-route.ts";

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
