import { NextRequest, NextResponse } from "next/server";

import { abuseGuard } from "@/lib/abuse-guard";
import { isMissingSchemaError, query } from "@/lib/db";
import {
  educationRouteSchema,
  professionKeySchema,
  readEducationRoute,
  saveEducationRoute,
  savedOpportunityKey,
  unknownGraphOpportunityIds,
} from "@/lib/education-route";
import { handleError, jsonError, rateLimited } from "@/lib/http";
import { resolveSavedRouteItems } from "@/lib/personal-report";
import { loadRuntimeCatalog } from "@/lib/runtime-catalog";
import { prepareSavedStepsForRoute } from "@/lib/self-guided-steps";
import { requireExistingSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function outdatedSchema(error: unknown): boolean {
  if (isMissingSchemaError(error)) return true;
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  const code = String((error as { code: unknown }).code);
  return code === "42P01" || code === "42703";
}

function professionKeyFrom(request: NextRequest): string | null {
  const withUrl = request as NextRequest & { nextUrl?: { searchParams: URLSearchParams }; url?: string };
  if (withUrl.nextUrl) return withUrl.nextUrl.searchParams.get("professionKey");
  if (withUrl.url) return new URL(withUrl.url).searchParams.get("professionKey");
  return null;
}

async function publicRoute(route: {
  route_id?: string;
  professionKey: string;
  completed: number[];
  saved: string[];
  version: number;
  updatedAt: string;
}) {
  const items = route.professionKey === "none" && route.saved.length
    ? await resolveSavedRouteItems(query, route.saved, loadRuntimeCatalog().catalog)
    : undefined;
  return {
    ...(route.route_id ? {route_id:route.route_id} : {}),
    professionKey: route.professionKey,
    completed: route.completed,
    saved: route.saved,
    version: route.version,
    updatedAt: route.updatedAt,
    ...(items && { items }),
  };
}

export async function GET(request: NextRequest) {
  try {
    const session = await requireExistingSession(request);
    if ("error" in session) return session.error;
    const limited = await abuseGuard.guardRead(session.sessionId);
    if (!limited.ok) return rateLimited(limited.retryAfterMs);
    const parsed = professionKeySchema.safeParse(professionKeyFrom(request) ?? "");
    if (!parsed.success) return handleError(parsed.error);
    const route = await readEducationRoute(query, session.sessionId, parsed.data);
    if (!route) return jsonError("Education route not found", 404);
    return NextResponse.json(await publicRoute(route));
  } catch (error) {
    if (outdatedSchema(error)) return jsonError("Database schema is outdated. Run npm run db:migrate", 503);
    return handleError(error);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const session = await requireExistingSession(request);
    if ("error" in session) return session.error;
    const limited = await abuseGuard.guardWrite(session.sessionId);
    if (!limited.ok) return rateLimited(limited.retryAfterMs);
    let body: unknown;
    try {
      body = await request.json();
    } catch (error) {
      if (error instanceof SyntaxError) return jsonError("Request body must be valid JSON");
      throw error;
    }
    const parsed = educationRouteSchema.safeParse(body);
    if (!parsed.success) return handleError(parsed.error);
    const prepared = await prepareSavedStepsForRoute(query, parsed.data.professionKey, parsed.data.saved);
    if (!prepared.ok) return jsonError(prepared.error, 422);
    // Do not admit new unknown graph IDs. Keep existing historical selections intact
    // until their owner explicitly removes them; the versioned write below still
    // detects a concurrent change.
    const unknown = unknownGraphOpportunityIds(prepared.saved);
    if (unknown.length) {
      const current = parsed.data.version == null ? null : await readEducationRoute(query, session.sessionId, parsed.data.professionKey);
      const previouslySaved = new Set((current?.saved ?? []).map(savedOpportunityKey));
      if (unknown.some(id => !previouslySaved.has(savedOpportunityKey(id)))) {
        return jsonError("unknown_opportunity", 422);
      }
    }
    const saved = await saveEducationRoute(query, session.sessionId, { ...parsed.data, saved: prepared.saved });
    if (saved.status === 404 || !saved.route) return jsonError("Education route not found", 404);
    if (saved.status === 409) {
      return jsonError("Education route version conflict", 409, { route: await publicRoute(saved.route) });
    }
    return NextResponse.json(await publicRoute(saved.route), { status: saved.status });
  } catch (error) {
    if (outdatedSchema(error)) return jsonError("Database schema is outdated. Run npm run db:migrate", 503);
    return handleError(error);
  }
}
