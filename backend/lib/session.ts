import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";

import { isMissingSchemaError, query } from "./db";
import { jsonError } from "./http";
import { interpretSessionRow, SESSION_EXPIRY_SQL, SESSION_ID_SQL } from "./session-lifetime.ts";
import { ownsAnonymousSession, sessionProofConfigured, sessionProofCookieName, sessionProofEnforced } from "./session-proof.ts";

export { sessionProofConfigured, sessionProofEnforced };

export const sessionIdSchema = z.string().uuid();

export function readSessionId(request: NextRequest): { error: ReturnType<typeof jsonError> } | { sessionId: string } {
  const sessionId = request.headers.get("X-Session-ID");

  if (!sessionId) {
    return { error: jsonError("X-Session-ID header is required", 401) };
  }

  const parsed = sessionIdSchema.safeParse(sessionId);
  if (!parsed.success) {
    return { error: jsonError("X-Session-ID must be a valid UUID", 400) };
  }

  return { sessionId: parsed.data };
}

export function authorizeSessionOwnership(request: NextRequest, sessionId: string) {
  if (!sessionProofEnforced()) return null;
  if (!sessionProofConfigured()) {
    return jsonError("Session ownership is not configured", 503);
  }
  const proof = request.cookies.get(sessionProofCookieName(sessionId))?.value;
  if (!ownsAnonymousSession(sessionId, proof)) {
    return jsonError("Session ownership verification required", 403);
  }
  return null;
}

type OwnershipQuery = (sql: string, params: unknown[]) => Promise<{ rowCount: number | null; rows: Record<string, unknown>[] }>;

/** An account-linked session must never be unlocked by its old anonymous proof. */
export async function authorizeStoredSession(
  request: NextRequest,
  sessionId: string,
  accountId: unknown,
  dbQuery: OwnershipQuery = query
) {
  if (accountId == null) return authorizeSessionOwnership(request, sessionId);
  const token = request.cookies.get("vector_auth_session")?.value;
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return jsonError("Session ownership verification required", 403);
  }
  const tokenHash = createHash("sha256").update(token).digest("base64url");
  const auth = await dbQuery(
    `SELECT a.id, s.csrf_token FROM auth_sessions s JOIN accounts a ON a.id = s.account_id
      WHERE s.token_hash = $1 AND s.account_id = $2 AND s.expires_at > now() AND a.status = 'active'`,
    [tokenHash, accountId]
  );
  if (!auth.rowCount) return jsonError("Session ownership verification required", 403);
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
    // Every navigator request has a non-simple X-Session-ID header. Browser
    // writes must be same-origin (no cross-origin CORS is enabled); clients
    // without Fetch Metadata must provide the account's double-submit token.
    const site = request.headers.get("sec-fetch-site");
    if (site !== null && site !== "same-origin") return jsonError("csrf_token_invalid", 403);
    if (site === null) {
      const header = request.headers.get("x-csrf-token") ?? "";
      const cookie = request.cookies.get("vector_csrf")?.value ?? "";
      const stored = String(auth.rows[0]?.csrf_token ?? "");
      const a = Buffer.from(header), b = Buffer.from(cookie), d = Buffer.from(stored);
      if (!a.length || a.length !== b.length || b.length !== d.length ||
          !timingSafeEqual(a, b) || !timingSafeEqual(b, d)) return jsonError("csrf_token_invalid", 403);
    }
  }
  return null;
}

export async function loadLiveSession(sessionId: string, request?: NextRequest) {
  let session;
  try {
    session = await query(SESSION_EXPIRY_SQL, [sessionId]);
  } catch (error) {
    if (!isMissingSchemaError(error) || sessionProofEnforced()) throw error;
    session = await query(SESSION_ID_SQL, [sessionId]);
  }
  const row = session.rows[0];
  if (request) {
    const denied = await authorizeStoredSession(request, sessionId, row?.account_id);
    if (denied) return { error: denied };
  }
  const state = interpretSessionRow(session.rowCount ?? 0, row?.account_id != null ? { ...row, expired: false } : row);
  if (state === "missing") return { error: jsonError("Session not found", 404) };
  if (state === "expired") return { error: jsonError("Session expired. Start a new session.", 410) };
  return { sessionId, accountId: typeof row?.account_id === "string" ? row.account_id : null };
}

export async function requireExistingSession(request: NextRequest) {
  const header = readSessionId(request);
  if ("error" in header) {
    return header;
  }

  return loadLiveSession(header.sessionId, request);
}
