import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";

import { NextRequest } from "next/server";

import { DeliveryError } from "../lib/auth/email-delivery.ts";
import { exportRoutePdf, sendRoutePdf } from "../lib/report-delivery.ts";
import {
  REPORT_DELIVERY_FAILED_SQL,
  REPORT_DELIVERY_INSERT_SQL,
  REPORT_DELIVERY_RECLAIM_SQL,
  REPORT_DELIVERY_RETRY_SQL,
  REPORT_DELIVERY_SELECT_SQL,
  REPORT_DELIVERY_SENT_SQL,
} from "../lib/report-delivery.ts";

const owner = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const routeId = "33333333-3333-4333-8333-333333333333";
const foreignRoute = "44444444-4444-4444-8444-444444444444";
const token = "pdf-owner-token";
const csrf = "pdf-owner-csrf";
const ownerEmail = "owner@example.test";

type Delivery = {
  id: string;
  accountId: string;
  routeId: string;
  requestId: string;
  version: number;
  status: "sending" | "sent" | "failed";
  updatedAt: number;
};

function world() {
  const accounts = new Map([
    [owner, { email: ownerEmail, status: "active", verifiedAt: new Date().toISOString() }],
    [other, { email: "other@example.test", status: "active", verifiedAt: null as string | null }],
  ]);
  const sessions = [{
    tokenHash: createHash("sha256").update(token).digest("base64url"),
    accountId: owner,
    csrf,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  }];
  const routes = new Map([
    [routeId, { accountId: owner, version: 2 }],
    [foreignRoute, { accountId: other, version: 1 }],
  ]);
  const deliveries: Delivery[] = [];
  const budgets = new Map<string, number>();
  let sends = 0;
  let failRecipient = false;
  let tail = Promise.resolve();

  function result(rows: Array<Record<string, unknown>>) {
    return { rows, rowCount: rows.length };
  }

  function execute(sql: string, params: unknown[] = []) {
    if (sql.includes("FROM auth_sessions")) {
      const session = sessions.find((item) => item.tokenHash === params[0]);
      return result(session ? [{ id: randomUUID(), account_id: session.accountId, token_hash: session.tokenHash, csrf_token: session.csrf, expires_at: session.expiresAt }] : []);
    }
    if (sql.startsWith("SELECT email, status, verified_at")) {
      const account = accounts.get(String(params[0]));
      return result(account ? [{ email: account.email, status: account.status, verified_at: account.verifiedAt }] : []);
    }
    if (sql.includes("FROM accounts")) {
      const account = accounts.get(String(params[0]));
      return result(account ? [{
        id: params[0],
        email: account.email,
        password_hash: "not-returned",
        status: account.status,
        verified_at: account.verifiedAt,
        created_at: new Date().toISOString(),
      }] : []);
    }
    if (sql.includes("request_budgets")) {
      const key = String(params[0]);
      const limit = Number(params[2]);
      const used = (budgets.get(key) ?? 0) + 1;
      if (used > limit) return { rows: [], rowCount: 0 };
      budgets.set(key, used);
      return result([{ used }]);
    }
    if (sql.includes("FROM education_routes")) {
      const route = routes.get(String(params[0]));
      if (!route || route.accountId !== params[1]) return result([]);
      return result([{
        id: params[0],
        session_id: randomUUID(),
        profession_key: "prof_001",
        profession_title: "Инженер-механик",
        completed: [0],
        saved_ids: [],
        version: route.version,
        created_at: "2026-11-30T09:30:00.000Z",
        updated_at: "2026-11-30T10:00:00.000Z",
        school_grade: 10,
        municipality: "Екатеринбург",
      }]);
    }
    if (sql.includes("FROM diagnostics") || sql.includes("FROM recommendations")) return result([]);
    if (sql === REPORT_DELIVERY_SELECT_SQL) {
      const row = deliveries.find((item) => item.accountId === params[0] && item.requestId === params[1]);
      return result(row ? [{
        id: row.id,
        route_id: row.routeId,
        route_version: row.version,
        status: row.status,
        updated_at: new Date(row.updatedAt),
      }] : []);
    }
    if (sql === REPORT_DELIVERY_INSERT_SQL) {
      if (deliveries.some((item) => item.accountId === params[0] && item.requestId === params[2])) return result([]);
      const row: Delivery = {
        id: randomUUID(),
        accountId: String(params[0]),
        routeId: String(params[1]),
        requestId: String(params[2]),
        version: Number(params[3]),
        status: "sending",
        updatedAt: Date.now(),
      };
      deliveries.push(row);
      return result([{ id: row.id }]);
    }
    if (sql === REPORT_DELIVERY_RETRY_SQL || sql === REPORT_DELIVERY_RECLAIM_SQL) {
      const row = deliveries.find((item) => item.accountId === params[0] && item.requestId === params[1] && item.routeId === params[2] && item.version === Number(params[3]));
      const retry = sql === REPORT_DELIVERY_RETRY_SQL && row?.status === "failed";
      const reclaim = sql === REPORT_DELIVERY_RECLAIM_SQL && row?.status === "sending" && row.updatedAt < Date.now() - 120_000;
      if (!row || (!retry && !reclaim)) return result([]);
      row.status = "sending";
      row.updatedAt = Date.now();
      return result([{ id: row.id }]);
    }
    if (sql === REPORT_DELIVERY_SENT_SQL || sql === REPORT_DELIVERY_FAILED_SQL) {
      const row = deliveries.find((item) => item.id === params[0] && item.status === "sending");
      if (!row) return result([]);
      row.status = sql === REPORT_DELIVERY_SENT_SQL ? "sent" : "failed";
      row.updatedAt = Date.now();
      return result([{ id: row.id }]);
    }
    throw new Error(`unexpected sql: ${sql}`);
  }

  const query = (sql: string, params?: unknown[]) => {
    const run = tail.then(() => execute(sql, params));
    tail = run.then(() => undefined, () => undefined);
    return run;
  };
  const previous = (globalThis as { pgPool?: unknown }).pgPool;
  (globalThis as { pgPool?: unknown }).pgPool = { query, connect: async () => ({ query, release() {} }) };

  function request(method: string, url: string, body?: unknown, cookie = `vector_auth_session=${token}; vector_csrf=${csrf}`, header = csrf) {
    return new NextRequest(url, {
      method,
      headers: {
        cookie,
        ...(method === "POST" ? { "content-type": "application/json", "x-csrf-token": header } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  return {
    request,
    deliveries,
    get sends() { return sends; },
    failNext() { failRecipient = true; },
    removeAccount() {
      accounts.delete(owner);
      sessions.splice(0, sessions.length);
      for (let index = deliveries.length - 1; index >= 0; index -= 1) {
        if (deliveries[index]?.accountId === owner) deliveries.splice(index, 1);
      }
    },
    async deliver(_env: NodeJS.ProcessEnv, message: { to: string; attachment?: { bytes: Uint8Array } }) {
      sends += 1;
      assert.equal(message.to, ownerEmail);
      assert.equal(Buffer.from(message.attachment?.bytes ?? []).includes(ownerEmail), false);
      if (failRecipient) {
        failRecipient = false;
        throw new DeliveryError(false, "recipient");
      }
    },
    query,
    restore() {
      if (previous) (globalThis as { pgPool?: unknown }).pgPool = previous;
      else delete (globalThis as { pgPool?: unknown }).pgPool;
    },
  };
}

test("pdf download and email keep owner, csrf, replay and failure rules", async () => {
  const state = world();
  const deps = { query: state.query, deliver: state.deliver, env: process.env };
  const GET = (request: NextRequest) => exportRoutePdf(request, deps);
  const POST = (request: NextRequest) => sendRoutePdf(request, deps);
  const previousDeliver = process.env.AUTH_EMAIL_TRANSPORT;
  try {
    const downloaded = await GET(state.request("GET", `http://localhost/api/route/export/pdf?route_id=${routeId}`));
    assert.equal(downloaded.status, 200);
    assert.equal(downloaded.headers.get("content-type"), "application/pdf");
    const bytes = Buffer.from(await downloaded.arrayBuffer());
    assert.equal(bytes.subarray(0, 4).toString(), "%PDF");
    assert.equal(bytes.includes(ownerEmail), false);
    assert.equal((await GET(state.request("GET", `http://localhost/api/route/export/pdf?route_id=${foreignRoute}`))).status, 404);
    assert.equal((await GET(state.request("GET", `http://localhost/api/route/export/pdf?route_id=${routeId}&version=9`))).status, 409);
    assert.equal((await GET(state.request("GET", "http://localhost/api/route/export/pdf?route_id=bad"))).status, 400);

    const requestId = randomUUID();
    const missing = await POST(state.request("POST", "http://localhost/api/route/export/pdf", {
      route_id: routeId,
      request_id: requestId,
    }, `vector_auth_session=${token}; vector_csrf=${csrf}`, "wrong"));
    assert.equal(missing.status, 403);
    assert.equal(state.sends, 0);

    const rejected = await POST(state.request("POST", "http://localhost/api/route/export/pdf", {
      route_id: routeId,
      request_id: requestId,
      email: "stranger@example.test",
    }));
    assert.equal(rejected.status, 422);
    assert.equal(state.sends, 0);

    const foreign = await POST(state.request("POST", "http://localhost/api/route/export/pdf", {
      route_id: foreignRoute,
      request_id: randomUUID(),
    }));
    assert.equal(foreign.status, 404);
    assert.equal(JSON.stringify(await foreign.json()).includes(ownerEmail), false);

    const sent = await POST(state.request("POST", "http://localhost/api/route/export/pdf", {
      route_id: routeId,
      version: 2,
      request_id: requestId,
    }));
    assert.equal(sent.status, 200);
    assert.deepEqual(await sent.json(), { status: "sent", replayed: false });
    assert.equal(state.sends, 1);
    const replay = await POST(state.request("POST", "http://localhost/api/route/export/pdf", {
      route_id: routeId,
      request_id: requestId,
    }));
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), { status: "sent", replayed: true });
    assert.equal(state.sends, 1);

    const conflict = await POST(state.request("POST", "http://localhost/api/route/export/pdf", {
      route_id: foreignRoute,
      request_id: requestId,
    }));
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json() as { error: string }).error, "request_id_conflict");

    state.failNext();
    const failedId = randomUUID();
    const failed = await POST(state.request("POST", "http://localhost/api/route/export/pdf", {
      route_id: routeId,
      request_id: failedId,
    }));
    assert.equal(failed.status, 502);
    assert.equal((await failed.json() as { error: string }).error, "email_recipient_rejected");
    assert.equal(state.deliveries.find((item) => item.requestId === failedId)?.status, "failed");
    const retried = await POST(state.request("POST", "http://localhost/api/route/export/pdf", {
      route_id: routeId,
      request_id: failedId,
    }));
    assert.equal(retried.status, 200);
    assert.equal(state.sends, 3);

    const limited = await POST(state.request("POST", "http://localhost/api/route/export/pdf", {
      route_id: routeId,
      request_id: randomUUID(),
    }));
    assert.equal(limited.status, 429);

    state.removeAccount();
    const gone = await POST(state.request("POST", "http://localhost/api/route/export/pdf", {
      route_id: routeId,
      request_id: randomUUID(),
    }));
    assert.equal(gone.status, 401);
    assert.equal(JSON.stringify(await gone.json()).includes(ownerEmail), false);
    assert.equal(state.deliveries.length, 0);
    assert.equal(previousDeliver, process.env.AUTH_EMAIL_TRANSPORT);
  } finally {
    state.restore();
  }
});

test("one report request is delivered once when two sends race", async () => {
  const state = world();
  const deps = { query: state.query, deliver: state.deliver, env: process.env };
  const POST = (request: NextRequest) => sendRoutePdf(request, deps);
  try {
    const requestId = randomUUID();
    const body = { route_id: routeId, request_id: requestId };
    const [first, second] = await Promise.all([
      POST(state.request("POST", "http://localhost/api/route/export/pdf", body)),
      POST(state.request("POST", "http://localhost/api/route/export/pdf", body)),
    ]);
    const statuses = [first.status, second.status].sort((left, right) => left - right);
    assert.equal(statuses[0], 200);
    assert.ok(statuses[1] === 200 || statuses[1] === 409);
    assert.equal(state.sends, 1);
    const follow = await POST(state.request("POST", "http://localhost/api/route/export/pdf", body));
    assert.equal(follow.status, 200);
    assert.equal((await follow.json() as { replayed: boolean }).replayed, true);
    assert.equal(state.sends, 1);
  } finally {
    state.restore();
  }
});
