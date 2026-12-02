import { z } from "zod";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import { deliverReportEmail, DeliveryError, type EmailMessage } from "./auth/email-delivery.ts";
import { requireAccount } from "./auth/require-account.ts";
import { handleError, jsonError } from "./http.ts";
import { isMissingSchemaError, query as dbQuery } from "./db.ts";
import { loadRuntimeCatalog } from "./runtime-catalog.ts";
import { buildPersonalReportLines, loadPersonalReportModel } from "./personal-report.ts";
import { renderRoutePdf } from "./route-pdf.ts";
import { consumeLimit } from "./request-limits.ts";
import { readJsonBody } from "./read-json-body.ts";
import type { DbQuery } from "./recommendation-view.ts";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const REPORT_LIMIT = 3;
const REPORT_WINDOW_SECONDS = 3600;

export const REPORT_DELIVERY_SELECT_SQL = `SELECT id::text, route_id::text, route_version, status, updated_at
FROM report_email_deliveries
WHERE account_id = $1 AND request_id = $2`;

export const REPORT_DELIVERY_INSERT_SQL = `INSERT INTO report_email_deliveries
  (account_id, route_id, request_id, route_version, status)
VALUES ($1, $2, $3, $4, 'sending')
ON CONFLICT (account_id, request_id) DO NOTHING
RETURNING id::text`;

export const REPORT_DELIVERY_RETRY_SQL = `UPDATE report_email_deliveries
SET status = 'sending', sent_at = NULL, updated_at = now()
WHERE account_id = $1 AND request_id = $2 AND route_id = $3 AND route_version = $4 AND status = 'failed'
RETURNING id::text`;

export const REPORT_DELIVERY_RECLAIM_SQL = `UPDATE report_email_deliveries
SET updated_at = now()
WHERE account_id = $1 AND request_id = $2 AND route_id = $3 AND route_version = $4
  AND status = 'sending' AND updated_at < now() - interval '2 minutes'
RETURNING id::text`;

export const REPORT_DELIVERY_SENT_SQL = `UPDATE report_email_deliveries
SET status = 'sent', sent_at = now(), updated_at = now()
WHERE id = $1 AND status = 'sending'`;

export const REPORT_DELIVERY_FAILED_SQL = `UPDATE report_email_deliveries
SET status = 'failed', updated_at = now()
WHERE id = $1 AND status = 'sending'`;

const OWNED_ROUTE_SQL = `SELECT r.*, p.school_grade, p.municipality,
  pr.title AS profession_title
FROM education_routes r
JOIN sessions s ON s.id = r.session_id
LEFT JOIN profiles p ON p.session_id = s.id
LEFT JOIN professions pr ON pr.id::text = r.profession_key
WHERE r.id = $1 AND s.account_id = $2`;

const sendBody = z.object({
  route_id: z.string().uuid(),
  version: z.number().int().positive().optional(),
  request_id: z.string().uuid(),
}).strict();

export type ReportDeps = {
  query: DbQuery;
  deliver: (env: NodeJS.ProcessEnv, message: EmailMessage) => Promise<void>;
  env: NodeJS.ProcessEnv;
};

function defaultDeps(): ReportDeps {
  return { query: dbQuery, deliver: deliverReportEmail, env: process.env };
}

type DeliveryRow = {
  id?: string;
  route_id?: string;
  route_version?: number | string;
  status?: string;
  updated_at?: unknown;
};

function sameSnapshot(row: DeliveryRow, routeId: string, version: number) {
  return row.route_id === routeId && Number(row.route_version) === version;
}

export async function claimReportSend(
  query: DbQuery,
  input: { accountId: string; routeId: string; requestId: string; version: number },
): Promise<{ kind: "send"; id: string } | { kind: "replay" } | { kind: "busy" } | { kind: "conflict" }> {
  const inserted = await query(REPORT_DELIVERY_INSERT_SQL, [input.accountId, input.routeId, input.requestId, input.version]);
  const insertedId = inserted.rows[0]?.id;
  if (insertedId) return { kind: "send", id: String(insertedId) };

  const current = await query(REPORT_DELIVERY_SELECT_SQL, [input.accountId, input.requestId]);
  const row = current.rows[0] as DeliveryRow | undefined;
  if (!row) return { kind: "conflict" };
  if (!sameSnapshot(row, input.routeId, input.version)) return { kind: "conflict" };
  if (row.status === "sent") return { kind: "replay" };
  if (row.status === "failed") {
    const retried = await query(REPORT_DELIVERY_RETRY_SQL, [input.accountId, input.requestId, input.routeId, input.version]);
    const retriedId = retried.rows[0]?.id;
    if (retriedId) return { kind: "send", id: String(retriedId) };
  }
  if (row.status === "sending") {
    const reclaimed = await query(REPORT_DELIVERY_RECLAIM_SQL, [input.accountId, input.requestId, input.routeId, input.version]);
    const reclaimedId = reclaimed.rows[0]?.id;
    if (reclaimedId) return { kind: "send", id: String(reclaimedId) };
    return { kind: "busy" };
  }
  const again = await query(REPORT_DELIVERY_SELECT_SQL, [input.accountId, input.requestId]);
  const next = again.rows[0] as DeliveryRow | undefined;
  if (!next) return { kind: "conflict" };
  if (!sameSnapshot(next, input.routeId, input.version)) return { kind: "conflict" };
  if (next.status === "sent") return { kind: "replay" };
  return { kind: "busy" };
}

export function reportDeliveryStatus(error: DeliveryError): { status: number; error: string; retryAfter?: number } {
  switch (error.category) {
    case "unconfigured":
      return { status: 503, error: "email_not_configured" };
    case "recipient":
      return { status: 502, error: "email_recipient_rejected" };
    case "limit":
      return { status: 429, error: "email_rate_limited", retryAfter: 60 };
    case "auth":
    case "tls":
      return { status: 503, error: "email_delivery_unavailable" };
    default:
      return { status: 503, error: "email_delivery_failed" };
  }
}

async function ownedRoute(query: DbQuery, routeId: string, accountId: string) {
  const result = await query(OWNED_ROUTE_SQL, [routeId, accountId]);
  return result.rows[0] ?? null;
}

function versionConflict(requested: number | undefined, actual: number) {
  return requested !== undefined && requested !== actual;
}

async function pdfForRoute(query: DbQuery, route: Record<string, unknown>) {
  const catalog = loadRuntimeCatalog().catalog;
  const model = await loadPersonalReportModel(query, route, catalog);
  const bytes = await renderRoutePdf(buildPersonalReportLines(model));
  return Buffer.from(bytes);
}

export async function exportRoutePdf(request: NextRequest, deps: ReportDeps = defaultDeps()) {
  try {
    const auth = await requireAccount(request);
    if ("error" in auth) return auth.error;
    const id = z.string().uuid().safeParse(request.nextUrl.searchParams.get("route_id"));
    if (!id.success) return jsonError("invalid_route_id", 400);
    const requestedVersion = request.nextUrl.searchParams.get("version");
    if (requestedVersion !== null && !/^[1-9]\d*$/.test(requestedVersion)) return jsonError("invalid_route_version", 400);
    await consumeLimit(deps.query, `pdf:${auth.accountId}`, 60, 5);
    const route = await ownedRoute(deps.query, id.data, auth.accountId);
    if (!route) return jsonError("route_not_found", 404);
    if (requestedVersion !== null && Number(requestedVersion) !== Number(route.version)) return jsonError("route_version_conflict", 409);
    const bytes = await pdfForRoute(deps.query, route);
    return new NextResponse(bytes, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": "attachment; filename=\"vector-route.pdf\"",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    return handleError(error);
  }
}

export async function sendRoutePdf(request: NextRequest, deps: ReportDeps = defaultDeps()) {
  let claimedId: string | null = null;
  try {
    const auth = await requireAccount(request, true);
    if ("error" in auth) return auth.error;
    const body = sendBody.parse(await readJsonBody(request));
    const existingResult = await deps.query(REPORT_DELIVERY_SELECT_SQL, [auth.accountId, body.request_id]);
    const existing = existingResult.rows[0] as DeliveryRow | undefined;
    if (existing && existing.route_id !== body.route_id) return jsonError("request_id_conflict", 409);
    if (existing && body.version !== undefined && Number(existing.route_version) !== body.version) return jsonError("request_id_conflict", 409);
    if (existing?.status === "sent") return NextResponse.json({ status: "sent", replayed: true });
    if (existing?.status === "sending") {
      const updated = new Date(String(existing.updated_at ?? "")).getTime();
      if (Number.isFinite(updated) && Date.now() - updated < 120_000) return jsonError("delivery_in_progress", 409);
    }

    const route = await ownedRoute(deps.query, body.route_id, auth.accountId);
    if (!route) return jsonError("route_not_found", 404);
    const version = Number(route.version);
    if (versionConflict(body.version, version)) return jsonError("route_version_conflict", 409);
    if (existing && Number(existing.route_version) !== version) return jsonError("request_id_conflict", 409);
    await consumeLimit(deps.query, `pdf-email:${auth.accountId}`, REPORT_WINDOW_SECONDS, REPORT_LIMIT);

    const claim = await claimReportSend(deps.query, {
      accountId: auth.accountId,
      routeId: body.route_id,
      requestId: body.request_id,
      version,
    });
    if (claim.kind === "replay") return NextResponse.json({ status: "sent", replayed: true });
    if (claim.kind === "busy") return jsonError("delivery_in_progress", 409);
    if (claim.kind === "conflict") return jsonError("request_id_conflict", 409);
    claimedId = claim.id;

    const account = await deps.query(
      "SELECT email, status, verified_at FROM accounts WHERE id = $1",
      [auth.accountId],
    );
    const email = typeof account.rows[0]?.email === "string" ? account.rows[0].email : "";
    const verified = account.rows[0]?.status === "active" && account.rows[0]?.verified_at != null && EMAIL.test(email);
    if (!verified) {
      await deps.query(REPORT_DELIVERY_FAILED_SQL, [claimedId]);
      return jsonError("email_not_confirmed", 403);
    }

    const bytes = await pdfForRoute(deps.query, route);
    if (Buffer.from(bytes).includes(email)) {
      await deps.query(REPORT_DELIVERY_FAILED_SQL, [claimedId]);
      return jsonError("email_delivery_failed", 503);
    }
    await deps.deliver(deps.env, {
      to: email,
      purpose: "report",
      code: "",
      subject: "Вектор — индивидуальный маршрут",
      text: "Во вложении персональный PDF-маршрут Вектора. Письмо отправлено на подтверждённую почту владельца аккаунта. Если ты не запрашивал отчёт, вложение можно не открывать.",
      attachment: { filename: "vector-route.pdf", contentType: "application/pdf", bytes },
    });
    await deps.query(REPORT_DELIVERY_SENT_SQL, [claimedId]);
    return NextResponse.json({ status: "sent", replayed: false });
  } catch (error) {
    if (claimedId) await deps.query(REPORT_DELIVERY_FAILED_SQL, [claimedId]).catch(() => undefined);
    if (isMissingSchemaError(error)) return jsonError("Database schema is outdated. Run npm run db:migrate", 503);
    if (error instanceof DeliveryError) {
      const mapped = reportDeliveryStatus(error);
      return NextResponse.json(
        { error: mapped.error },
        { status: mapped.status, headers: mapped.retryAfter ? { "Retry-After": String(mapped.retryAfter) } : undefined },
      );
    }
    return handleError(error);
  }
}
