import { consumeLimit, sessionClientBudget, SESSION_GLOBAL_LIMIT } from "@/lib/request-limits";
import { NextRequest, NextResponse } from "next/server";

import { pool, query } from "@/lib/db";
import { handleError, jsonError } from "@/lib/http";
import { readJsonBody } from "@/lib/read-json-body";
import { authorizeStoredSession, readSessionId, sessionProofEnforced } from "@/lib/session";
import { issueSessionProof, sessionProofCookieName, sessionProofCookieOptions } from "@/lib/session-proof";
import { executeTrackSelect } from "@/lib/track-select";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const header = readSessionId(request);
    if ("error" in header) return header.error;

    await consumeLimit(query, "sessions:global", 60, SESSION_GLOBAL_LIMIT);
    const clientBudget = sessionClientBudget(request.headers);
    await consumeLimit(query, clientBudget.key, 60, clientBudget.limit);
    const rawBody = await readJsonBody(request, 8_192);

    const demoStudentId =
      rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
        ? (rawBody as Record<string, unknown>).demoStudentId
        : undefined;
    if (
      demoStudentId !== undefined &&
      (typeof demoStudentId !== "number" || !Number.isInteger(demoStudentId) || demoStudentId < 1 || demoStudentId > 15)
    ) {
      return jsonError("Invalid demo student id", 422);
    }
    const mode = demoStudentId === undefined ? "own" : "demo";

    // Legacy mode remains unchanged until the protected rollout is explicitly enabled.
    if (!sessionProofEnforced()) {
      const outcome = await executeTrackSelect({ sessionId: header.sessionId, body: rawBody, query });
      if (!outcome.ok) return jsonError(outcome.error, outcome.status, outcome.details);
      return NextResponse.json(outcome.body, { status: 200 });
    }

    let proof: string;
    try {
      proof = issueSessionProof(header.sessionId);
    } catch {
      return jsonError("Session ownership is not configured", 503);
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // Serialize first-time claims of the same UUID across app instances.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [header.sessionId]);
      const existing = await client.query("SELECT id, account_id FROM sessions WHERE id = $1 FOR UPDATE", [header.sessionId]);
      if ((existing.rowCount ?? 0) > 0) {
        const denied = await authorizeStoredSession(request, header.sessionId, existing.rows[0]?.account_id, (sql, params) => client.query(sql, params));
        if (denied) {
          await client.query("ROLLBACK");
          return denied;
        }
      }
      const outcome = await executeTrackSelect({
        sessionId: header.sessionId,
        body: rawBody,
        query: (sql, params) => client.query(sql, params),
      });
      if (!outcome.ok) {
        await client.query("ROLLBACK");
        return jsonError(outcome.error, outcome.status, outcome.details);
      }
      await client.query("COMMIT");
      const response = NextResponse.json(outcome.body, { status: 200 });
      if ((existing.rowCount ?? 0) === 0) {
        response.cookies.set(
          sessionProofCookieName(header.sessionId),
          proof,
          sessionProofCookieOptions(process.env.NODE_ENV === "production", mode)
        );
      }
      return response;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    return handleError(error);
  }
}
