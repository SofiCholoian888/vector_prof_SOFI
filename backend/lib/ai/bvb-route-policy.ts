import { normalizeMunicipality } from "./municipality";

export function fitsBvbRoute(
  opportunity: Record<string, unknown>,
  constraints: Record<string, string | boolean>,
  municipality: string
): boolean {
  const format = String(opportunity.format ?? "").toLocaleLowerCase("ru");
  const online = /онлайн|online|дистанц|смешан/.test(format);
  const offline = /очно|офлайн|offline|смешан/.test(format);
  if (constraints.format === "online" && !online) return false;
  if (constraints.format === "offline" && !offline) return false;
  if (constraints.free_only === true && !/^(?:бесплат\p{L}*|free|0(?:[,.]0+)?)$/iu.test(String(opportunity.cost ?? "").trim())) return false;
  if (constraints.time_limit === true &&
      (typeof opportunity.duration_minutes !== "number" || opportunity.duration_minutes > 180)) return false;
  const city = normalizeMunicipality(municipality);
  const venue = normalizeMunicipality(String(opportunity.municipality ?? ""));
  return constraints.place !== "near_home" || online || Boolean(city && venue === city);
}
