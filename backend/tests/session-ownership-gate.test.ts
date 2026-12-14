import assert from "node:assert/strict";
import test from "node:test";
import { register } from "node:module";
import type { NextRequest } from "next/server";

register(new URL("./security-hooks.mjs", import.meta.url), import.meta.url);
const { authorizeSessionOwnership, authorizeStoredSession } = await import("../lib/session.ts");
import { issueSessionProof, sessionProofCookieName } from "../lib/session-proof.ts";

const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const SECRET = "test-only-secret-at-least-thirty-two-bytes-long";

function requestWithProof(proof: string | null): NextRequest {
  return {
    cookies: { get: (name: string) => name === sessionProofCookieName(ID) && proof ? { value: proof } : undefined },
  } as unknown as NextRequest;
}

test("missing SESSION_PROOF_SECRET is 503 even when SESSION_SECRET is set", async () => {
  const oldFlag = process.env.SESSION_PROOF_ENFORCED;
  const oldSecret = process.env.SESSION_PROOF_SECRET;
  const oldLegacy = process.env.SESSION_SECRET;
  try {
    process.env.SESSION_PROOF_ENFORCED = "true";
    delete process.env.SESSION_PROOF_SECRET;
    process.env.SESSION_SECRET = "x".repeat(48);
    const denied = authorizeSessionOwnership(requestWithProof(null), ID);
    assert.equal(denied?.status, 503);
    assert.equal((await denied?.json() as { error: string }).error, "Session ownership is not configured");
  } finally {
    if (oldFlag === undefined) delete process.env.SESSION_PROOF_ENFORCED;
    else process.env.SESSION_PROOF_ENFORCED = oldFlag;
    if (oldSecret === undefined) delete process.env.SESSION_PROOF_SECRET;
    else process.env.SESSION_PROOF_SECRET = oldSecret;
    if (oldLegacy === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = oldLegacy;
  }
});

test("protected mode rejects a known UUID without its ownership cookie", () => {
  const oldFlag = process.env.SESSION_PROOF_ENFORCED;
  const oldSecret = process.env.SESSION_PROOF_SECRET;
  try {
    process.env.SESSION_PROOF_ENFORCED = "true";
    process.env.SESSION_PROOF_SECRET = SECRET;
    const request = requestWithProof(null);
    assert.equal(authorizeSessionOwnership(request, ID)?.status, 403);
    const wrong = requestWithProof(issueSessionProof(OTHER));
    assert.equal(authorizeSessionOwnership(wrong, ID)?.status, 403);
    const own = requestWithProof(issueSessionProof(ID));
    assert.equal(authorizeSessionOwnership(own, ID), null);
  } finally {
    if (oldFlag === undefined) delete process.env.SESSION_PROOF_ENFORCED;
    else process.env.SESSION_PROOF_ENFORCED = oldFlag;
    if (oldSecret === undefined) delete process.env.SESSION_PROOF_SECRET;
    else process.env.SESSION_PROOF_SECRET = oldSecret;
  }
});


test("account-owned sessions require the active owner's login and reject the old anonymous cookie", async () => {
  const ownerId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const token = "A".repeat(43);
  const csrf = "C".repeat(43);
  const db = async (_sql: string, params: unknown[]) => ({ rowCount: params[1] === ownerId ? 1 : 0, rows: [{ id: ownerId, csrf_token: csrf }] });
  const req = (auth: string | null, method = "GET", headers: Record<string,string> = {}) => ({
    method, headers: new Headers(headers), cookies: { get(name: string) {
      if (name === "vector_auth_session" && auth) return { value: auth };
      if (name === "vector_csrf") return { value: csrf };
      if (name === sessionProofCookieName(ID)) return { value: "old-anonymous-proof" };
      return undefined;
    } }
  }) as unknown as NextRequest;
  assert.equal((await authorizeStoredSession(req(null), ID, ownerId, db))?.status, 403);
  assert.equal((await authorizeStoredSession(req(token), ID, OTHER, db))?.status, 403);
  assert.equal(await authorizeStoredSession(req(token), ID, ownerId, db), null);
  assert.equal((await authorizeStoredSession(req(token, "POST", {"sec-fetch-site":"cross-site"}), ID, ownerId, db))?.status, 403);
  assert.equal((await authorizeStoredSession(req(token, "POST"), ID, ownerId, db))?.status, 403);
  assert.equal(await authorizeStoredSession(req(token, "POST", {"x-csrf-token":csrf}), ID, ownerId, db), null);
  assert.equal(await authorizeStoredSession(req(token, "POST", {"sec-fetch-site":"same-origin"}), ID, ownerId, db), null);
});
