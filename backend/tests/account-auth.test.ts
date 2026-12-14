import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { NextRequest } from "next/server";

import { createAccountApi, createMemoryAccountStore, hashPassword, verifyPassword, type OwnedNavigatorSession } from "../lib/auth/account-api.ts";

const PASSWORD = "correct-horse-battery";
const env = { NODE_ENV: "test", AUTH_REGISTRATION_ENABLED: "true", AUTH_CHALLENGE_SECRET: "test-challenge-pepper" } as NodeJS.ProcessEnv;

function request(url: string, init: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) {
  return new NextRequest(url, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: {
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...(init.cookie ? { cookie: init.cookie } : {}),
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function cookieHeader(response: Response) {
  const cookies = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  return cookies.map((cookie) => cookie.split(";")[0]).join("; ");
}

function navigatorSession(id: string, mode: string, accountId: string | null = null): OwnedNavigatorSession {
  return {
    id,
    mode,
    accountId,
    schoolGrade: 9,
    municipality: "Екатеринбург",
    trackType: "explore",
    createdAt: "2026-11-25T00:00:00.000Z",
    updatedAt: "2026-11-25T00:00:00.000Z",
    expiresAt: null,
    hasDiagnostic: true,
    hasRecommendation: true,
    hasRoute: false,
  };
}

async function registered(store: ReturnType<typeof createMemoryAccountStore>, clock: { now: Date }, codes: string[]) {
  const api = createAccountApi({
    store,
    env,
    now: () => clock.now,
    deliver: async (_email, _purpose, code) => {
      codes.push(code);
    },
  });
  const pending = await api.register(request("http://localhost/api/auth/register", {
    body: { email: "student@example.test", password: PASSWORD },
  }));
  assert.equal(pending.status, 202);
  const body = await pending.json() as { status: string; code?: string };
  assert.equal(body.status, "accepted");
  assert.equal(body.code, undefined);
  assert.equal(JSON.stringify(body).includes(codes[0]), false);
  const verified = await api.verify(request("http://localhost/api/auth/verify", {
    body: { email: "student@example.test", code: codes[0] },
  }));
  assert.equal(verified.status, 200);
  return api;
}

test("password is stored only as an adaptive scrypt hash", async () => {
  const first = await hashPassword(PASSWORD);
  const second = await hashPassword(PASSWORD);
  assert.match(first, /^scrypt\$16384\$8\$1\$/);
  assert.notEqual(first, second);
  assert.equal(await verifyPassword(PASSWORD, first), true);
  assert.equal(await verifyPassword("wrong-password-value", first), false);
  assert.equal(first.includes(PASSWORD), false);
});

test("register, verify, login, restore after reload, logout and expiry", async () => {
  const store = createMemoryAccountStore();
  const clock = { now: new Date("2026-11-25T10:00:00.000Z") };
  const codes: string[] = [];
  const api = await registered(store, clock, codes);

  const anonymous = await api.me(request("http://localhost/api/auth/me"));
  assert.deepEqual(await anonymous.json(), { authenticated: false, user: null });

  const login = await api.login(request("http://localhost/api/auth/login", {
    body: { email: "Student@Example.TEST", password: PASSWORD },
  }));
  assert.equal(login.status, 200);
  const setCookies = login.headers.getSetCookie();
  const sessionCookie = setCookies.find((cookie) => cookie.startsWith("vector_auth_session="));
  const csrfCookie = setCookies.find((cookie) => cookie.startsWith("vector_csrf="));
  assert.ok(sessionCookie?.includes("HttpOnly"));
  assert.ok(csrfCookie && !csrfCookie.includes("HttpOnly"));
  const header = cookieHeader(login);

  const restored = await api.me(request("http://localhost/api/auth/me", { cookie: header }));
  const me = await restored.json() as { authenticated: boolean; user: { email: string } };
  assert.equal(me.authenticated, true);
  assert.equal(me.user.email, "student@example.test");

  const logout = await api.logout(request("http://localhost/api/auth/logout", {
    cookie: header,
    headers: { "x-csrf-token": csrfCookie!.split(";")[0].split("=")[1] },
  }));
  assert.equal(logout.status, 200);
  const afterLogout = await api.me(request("http://localhost/api/auth/me", { cookie: header }));
  assert.equal((await afterLogout.json() as { authenticated: boolean }).authenticated, false);

  const again = await api.login(request("http://localhost/api/auth/login", {
    body: { email: "student@example.test", password: PASSWORD },
  }));
  const live = cookieHeader(again);
  clock.now = new Date("2026-12-03T10:00:00.000Z");
  const expired = await api.me(request("http://localhost/api/auth/me", { cookie: live }));
  assert.deepEqual(await expired.json(), { authenticated: false, user: null });
});

test("one account cannot read or link another account's session", async () => {
  const store = createMemoryAccountStore();
  const clock = { now: new Date("2026-11-25T10:00:00.000Z") };
  const ownId = "11111111-1111-4111-8111-111111111111";
  const otherId = "22222222-2222-4222-8222-222222222222";
  store.seedNavigatorSession(navigatorSession(ownId, "own"));
  store.seedNavigatorSession(navigatorSession(otherId, "own", "99999999-9999-4999-8999-999999999999"));
  store.seedNavigatorSession(navigatorSession("33333333-3333-4333-8333-333333333333", "demo"));
  const codes: string[] = [];
  const api = await registered(store, clock, codes);
  const login = await api.login(request("http://localhost/api/auth/login", {
    body: { email: "student@example.test", password: PASSWORD },
  }));
  const header = cookieHeader(login);
  const csrf = login.headers.getSetCookie().find((cookie) => cookie.startsWith("vector_csrf="))!.split(";")[0].split("=")[1];

  const denied = await api.linkSession(request("http://localhost/api/auth/link-session", {
    cookie: header,
    headers: { "x-csrf-token": csrf, "x-session-id": ownId },
  }));
  assert.equal(denied.status, 403);

  const proving = createAccountApi({
    store,
    env,
    now: () => clock.now,
    deliver: async () => undefined,
    verifyOwnership: (_sessionId, proof) => proof === "owned-proof",
  });
  const ok = await proving.linkSession(request("http://localhost/api/auth/link-session", {
    cookie: `${header}; vector_session_proof_${ownId.replace(/-/g, "")}=owned-proof`,
    headers: { "x-csrf-token": csrf, "x-session-id": ownId },
  }));
  assert.equal(ok.status, 200);
  const foreign = await proving.linkSession(request("http://localhost/api/auth/link-session", {
    cookie: `${header}; vector_session_proof_${otherId.replace(/-/g, "")}=owned-proof`,
    headers: { "x-csrf-token": csrf, "x-session-id": otherId },
  }));
  assert.equal(foreign.status, 409);
  const demo = await proving.linkSession(request("http://localhost/api/auth/link-session", {
    cookie: `${header}; vector_session_proof_33333333333343338333333333333333=owned-proof`,
    headers: { "x-csrf-token": csrf, "x-session-id": "33333333-3333-4333-8333-333333333333" },
  }));
  assert.equal(demo.status, 409);

  const overview = await proving.overview(request("http://localhost/api/account", { cookie: header }));
  const cabinet = await overview.json() as { sessions: Array<{ sessionId: string }> };
  assert.deepEqual(cabinet.sessions.map((session) => session.sessionId), [ownId]);
});

test("login attempts are limited and missing registration settings fail closed", async () => {
  const store = createMemoryAccountStore();
  const clock = { now: new Date("2026-11-25T10:00:00.000Z") };
  const api = await registered(store, clock, []);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const failed = await api.login(request("http://localhost/api/auth/login", {
      body: { email: "student@example.test", password: "not-the-right-secret" },
    }));
    assert.equal(failed.status, 401);
  }
  const limited = await api.login(request("http://localhost/api/auth/login", {
    body: { email: "student@example.test", password: PASSWORD },
  }));
  assert.equal(limited.status, 429);

  const closed = createAccountApi({
    store,
    env: { ...env, AUTH_REGISTRATION_ENABLED: "false" },
    now: () => clock.now,
  });
  const blocked = await closed.register(request("http://localhost/api/auth/register", {
    body: { email: "other@example.test", password: PASSWORD },
  }));
  assert.equal(blocked.status, 503);
  assert.equal((await blocked.json() as { error: string }).error, "registration_not_configured");

  const productionClosed = createAccountApi({
    store,
    env: {
      NODE_ENV: "production",
      AUTH_REGISTRATION_ENABLED: "true",
      AUTH_CHALLENGE_SECRET: "pepper-at-least-thirty-two-bytes-ok",
      AUTH_EMAIL_TRANSPORT: "smtp",
      SMTP_HOST: "smtp.mail.ru",
      SMTP_PORT: "465",
      SMTP_SECURE: "true",
    },
    now: () => clock.now,
  });
  const noFrom = await productionClosed.register(request("http://localhost/api/auth/register", {
    body: { email: "smtp@example.test", password: PASSWORD },
  }));
  assert.equal(noFrom.status, 503);
  assert.equal((await noFrom.json() as { error: string }).error, "registration_not_configured");

  const deletion = await api.remove(request("http://localhost/api/account", {
    method: "DELETE",
    body: { password: PASSWORD },
  }));
  assert.equal(deletion.status, 503);
  assert.equal((await deletion.json() as { error: string }).error, "deletion_disabled");
});

test("verification and reset codes expire, lock, and cannot be reused", async () => {
  const clock = { now: new Date("2026-11-25T10:00:00.000Z") };
  const sent: Array<{ purpose: "verify" | "reset"; code: string }> = [];
  const api = createAccountApi({
    store: createMemoryAccountStore(),
    env,
    now: () => clock.now,
    deliver: async (_email, purpose, code) => {
      sent.push({ purpose, code });
    },
  });
  const email = "codes@example.test";
  const hidden = async (response: Response) => {
    const body = await response.json() as { error?: string; status?: string; code?: string };
    assert.equal(body.code, undefined);
    assert.equal(JSON.stringify(body).includes(sent.at(-1)?.code ?? "missing-code"), false);
    return body;
  };

  const pending = await api.register(request("http://localhost/api/auth/register", {
    body: { email, password: PASSWORD },
  }));
  assert.equal(pending.status, 202);
  assert.equal((await hidden(pending)).status, "accepted");
  const code = sent[0]?.code ?? "";
  assert.equal(sent[0]?.purpose, "verify");
  const verified = await api.verify(request("http://localhost/api/auth/verify", {
    body: { email, code },
  }));
  assert.equal(verified.status, 200);
  const reused = await api.verify(request("http://localhost/api/auth/verify", {
    body: { email, code },
  }));
  assert.equal(reused.status, 400);
  assert.equal((await hidden(reused)).error, "invalid_code");

  const beforeLogin = sent.length;
  const login = await api.login(request("http://localhost/api/auth/login", {
    body: { email, password: PASSWORD },
  }));
  assert.equal(login.status, 200);
  assert.equal(sent.length, beforeLogin);

  const forgot = await api.forgot(request("http://localhost/api/auth/password/forgot", {
    body: { email },
  }));
  assert.equal(forgot.status, 202);
  assert.equal((await hidden(forgot)).status, "accepted");
  assert.equal(sent.at(-1)?.purpose, "reset");
  const resetCode = sent.at(-1)?.code ?? "";
  const nextPassword = "replacement-horse-battery";
  const reset = await api.reset(request("http://localhost/api/auth/password/reset", {
    body: { email, code: resetCode, password: nextPassword },
  }));
  assert.equal(reset.status, 200);
  const oldPassword = await api.login(request("http://localhost/api/auth/login", {
    body: { email, password: PASSWORD },
  }));
  assert.equal(oldPassword.status, 401);
  const newPassword = await api.login(request("http://localhost/api/auth/login", {
    body: { email, password: nextPassword },
  }));
  assert.equal(newPassword.status, 200);
  const resetAgain = await api.reset(request("http://localhost/api/auth/password/reset", {
    body: { email, code: resetCode, password: "another-horse-battery" },
  }));
  assert.equal(resetAgain.status, 400);
  assert.equal((await hidden(resetAgain)).error, "invalid_code");
});

test("a verification code locks after five misses, expires, and resend is limited", async () => {
  const clock = { now: new Date("2026-11-25T12:00:00.000Z") };
  const sent: Array<{ purpose: "verify" | "reset"; code: string }> = [];
  const api = createAccountApi({
    store: createMemoryAccountStore(),
    env,
    now: () => clock.now,
    deliver: async (_email, purpose, code) => {
      sent.push({ purpose, code });
    },
  });
  const email = "limits@example.test";
  const pending = await api.register(request("http://localhost/api/auth/register", {
    body: { email, password: PASSWORD },
  }));
  assert.equal(pending.status, 202);
  assert.equal(JSON.stringify(await pending.json()).includes(sent[0]?.code ?? "missing"), false);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const wrong = await api.verify(request("http://localhost/api/auth/verify", {
      body: { email, code: "000000" },
    }));
    assert.equal(wrong.status, 400);
    assert.equal((await wrong.json() as { error: string }).error, "invalid_code");
  }
  const locked = await api.verify(request("http://localhost/api/auth/verify", {
    body: { email, code: sent[0]?.code },
  }));
  assert.equal(locked.status, 429);
  assert.equal((await locked.json() as { error: string }).error, "too_many_attempts");

  const replaced = await api.register(request("http://localhost/api/auth/register", {
    body: { email, password: PASSWORD },
  }));
  assert.equal(replaced.status, 202);
  await replaced.json();
  const freshCode = sent[1]?.code ?? "";
  const previous = await api.verify(request("http://localhost/api/auth/verify", {
    body: { email, code: sent[0]?.code },
  }));
  assert.equal(previous.status, 400);
  assert.equal((await previous.json() as { error: string }).error, "invalid_code");
  clock.now = new Date(clock.now.getTime() + 10 * 60 * 1000);
  const expired = await api.verify(request("http://localhost/api/auth/verify", {
    body: { email, code: freshCode },
  }));
  assert.equal(expired.status, 400);
  assert.equal((await expired.json() as { error: string }).error, "code_expired");

  const resent = await api.resend(request("http://localhost/api/auth/verification/resend", {
    body: { email },
  }));
  assert.equal(resent.status, 202);
  assert.equal(sent.at(-1)?.purpose, "verify");
  const limited = await api.resend(request("http://localhost/api/auth/verification/resend", {
    body: { email },
  }));
  assert.equal(limited.status, 429);
  const current = await api.verify(request("http://localhost/api/auth/verify", {
    body: { email, code: sent.at(-1)?.code },
  }));
  assert.equal(current.status, 200);
  const superseded = await api.verify(request("http://localhost/api/auth/verify", {
    body: { email, code: freshCode },
  }));
  assert.equal(superseded.status, 400);
  assert.equal((await superseded.json() as { error: string }).error, "invalid_code");
});

test("an older code stays rejected after the newer code is used", async () => {
  const clock = { now: new Date("2026-11-25T13:00:00.000Z") };
  const sent: string[] = [];
  const api = createAccountApi({
    store: createMemoryAccountStore(),
    env,
    now: () => clock.now,
    deliver: async (_email, _purpose, code) => {
      sent.push(code);
    },
  });
  const email = "replace@example.test";
  assert.equal((await api.register(request("http://localhost/api/auth/register", {
    body: { email, password: PASSWORD },
  }))).status, 202);
  assert.equal((await api.resend(request("http://localhost/api/auth/verification/resend", {
    body: { email },
  }))).status, 202);
  const [codeA, codeB] = sent;
  assert.notEqual(codeA, codeB);
  const used = await api.verify(request("http://localhost/api/auth/verify", {
    body: { email, code: codeB },
  }));
  assert.equal(used.status, 200);
  const rejected = await api.verify(request("http://localhost/api/auth/verify", {
    body: { email, code: codeA },
  }));
  assert.equal(rejected.status, 400);
  assert.equal((await rejected.json() as { error: string }).error, "invalid_code");
  assert.equal(JSON.stringify(await used.json()).includes(codeB ?? ""), false);
});

test("parallel code issues leave only the latest code valid", async () => {
  const sent: string[] = [];
  const api = createAccountApi({
    store: createMemoryAccountStore(),
    env,
    now: () => new Date("2026-11-25T13:30:00.000Z"),
    deliver: async (_email, _purpose, code) => {
      sent.push(code);
    },
  });
  const email = "race@example.test";
  const responses = await Promise.all([
    api.register(request("http://localhost/api/auth/register", { body: { email, password: PASSWORD } })),
    api.register(request("http://localhost/api/auth/register", { body: { email, password: PASSWORD } })),
  ]);
  assert.deepEqual(responses.map((response) => response.status), [202, 202]);
  assert.equal(sent.length, 2);
  const first = await api.verify(request("http://localhost/api/auth/verify", {
    body: { email, code: sent[0] },
  }));
  assert.equal(first.status, 400);
  const second = await api.verify(request("http://localhost/api/auth/verify", {
    body: { email, code: sent[1] },
  }));
  assert.equal(second.status, 200);
});

test("email login code opens a session without revealing whether the address exists", async () => {
  const clock = { now: new Date("2026-11-25T14:00:00.000Z") };
  const sent: Array<{ email: string; purpose: string; code: string }> = [];
  const api = createAccountApi({
    store: createMemoryAccountStore(),
    env,
    now: () => clock.now,
    deliver: async (email, purpose, code) => {
      sent.push({ email, purpose, code });
    },
  });
  const email = "otp@example.test";
  assert.equal((await api.register(request("http://localhost/api/auth/register", {
    body: { email, password: PASSWORD },
  }))).status, 202);
  assert.equal((await api.verify(request("http://localhost/api/auth/verify", {
    body: { email, code: sent[0]?.code },
  }))).status, 200);

  const missing = await api.requestLoginCode(request("http://localhost/api/auth/login/code", {
    body: { email: "nobody@example.test" },
  }));
  assert.equal(missing.status, 202);
  assert.equal((await missing.json() as { code?: string }).code, undefined);
  assert.equal(sent.filter((item) => item.purpose === "login").length, 0);

  const requested = await api.requestLoginCode(request("http://localhost/api/auth/login/code", {
    body: { email },
  }));
  assert.equal(requested.status, 202);
  assert.equal(JSON.stringify(await requested.json()).includes(sent.at(-1)?.code ?? "missing"), false);
  const codeA = sent.at(-1)?.code ?? "";
  assert.equal(sent.at(-1)?.purpose, "login");
  clock.now = new Date(clock.now.getTime() + 61_000);
  assert.equal((await api.requestLoginCode(request("http://localhost/api/auth/login/code", {
    body: { email },
  }))).status, 202);
  const codeB = sent.at(-1)?.code ?? "";
  assert.notEqual(codeA, codeB);

  const wrong = await api.confirmLoginCode(request("http://localhost/api/auth/login/code/verify", {
    body: { email, code: "000000" },
  }));
  assert.equal(wrong.status, 400);
  assert.equal((await wrong.json() as { error: string }).error, "invalid_code");
  const foreign = await api.confirmLoginCode(request("http://localhost/api/auth/login/code/verify", {
    body: { email: "nobody@example.test", code: codeB },
  }));
  assert.equal(foreign.status, 400);
  assert.equal((await foreign.json() as { error: string }).error, "invalid_code");
  clock.now = new Date(clock.now.getTime() + 10 * 60 * 1000);
  const expired = await api.confirmLoginCode(request("http://localhost/api/auth/login/code/verify", {
    body: { email, code: codeB },
  }));
  assert.equal(expired.status, 400);
  assert.equal((await expired.json() as { error: string }).error, "invalid_code");

  clock.now = new Date(clock.now.getTime() + 61_000);
  assert.equal((await api.requestLoginCode(request("http://localhost/api/auth/login/code", {
    body: { email },
  }))).status, 202);
  const current = sent.at(-1)?.code ?? "";
  const signedIn = await api.confirmLoginCode(request("http://localhost/api/auth/login/code/verify", {
    body: { email, code: current },
  }));
  assert.equal(signedIn.status, 200);
  assert.ok(signedIn.headers.getSetCookie().some((cookie) => cookie.startsWith("vector_auth_session=") && cookie.includes("HttpOnly")));
  assert.equal(JSON.stringify(await signedIn.json()).includes(current), false);
  const reused = await api.confirmLoginCode(request("http://localhost/api/auth/login/code/verify", {
    body: { email, code: current },
  }));
  assert.equal(reused.status, 400);
  const oldCode = await api.confirmLoginCode(request("http://localhost/api/auth/login/code/verify", {
    body: { email, code: codeA },
  }));
  assert.equal(oldCode.status, 400);
  const passwordLogin = await api.login(request("http://localhost/api/auth/login", {
    body: { email, password: PASSWORD },
  }));
  assert.equal(passwordLogin.status, 200);
});

test("one code can be confirmed only once under concurrent requests", async () => {
  const clock = { now: new Date("2026-11-25T16:00:00.000Z") };
  const sent: Array<{ email: string; purpose: string; code: string }> = [];
  const api = createAccountApi({
    store: createMemoryAccountStore(),
    env,
    now: () => clock.now,
    deliver: async (email, purpose, code) => {
      sent.push({ email, purpose, code });
    },
  });
  const sessionCookies = (response: Response) => response.headers.getSetCookie().filter((cookie) => cookie.startsWith("vector_auth_session="));

  async function activate(email: string) {
    assert.equal((await api.register(request("http://localhost/api/auth/register", {
      body: { email, password: PASSWORD },
    }))).status, 202);
    assert.equal((await api.verify(request("http://localhost/api/auth/verify", {
      body: { email, code: sent.at(-1)?.code },
    }))).status, 200);
  }

  const verifyEmail = "concurrent-verify@example.test";
  assert.equal((await api.register(request("http://localhost/api/auth/register", {
    body: { email: verifyEmail, password: PASSWORD },
  }))).status, 202);
  const verifyCode = sent.at(-1)?.code ?? "";
  const verifyResponses = await Promise.all(Array.from({ length: 20 }, () => api.verify(request("http://localhost/api/auth/verify", {
    body: { email: verifyEmail, code: verifyCode },
  }))));
  assert.equal(verifyResponses.filter((response) => response.status === 200).length, 1);
  for (const response of verifyResponses.filter((response) => response.status !== 200)) {
    assert.equal(response.status, 400);
    assert.equal((await response.json() as { error: string }).error, "invalid_code");
    assert.equal(sessionCookies(response).length, 0);
  }

  const loginEmail = "concurrent-login@example.test";
  await activate(loginEmail);
  clock.now = new Date(clock.now.getTime() + 61_000);
  assert.equal((await api.requestLoginCode(request("http://localhost/api/auth/login/code", {
    body: { email: loginEmail },
  }))).status, 202);
  const loginCode = sent.at(-1)?.code ?? "";
  const loginResponses = await Promise.all(Array.from({ length: 20 }, () => api.confirmLoginCode(request("http://localhost/api/auth/login/code/verify", {
    body: { email: loginEmail, code: loginCode },
  }))));
  const signedIn = loginResponses.filter((response) => response.status === 200);
  assert.equal(signedIn.length, 1);
  assert.equal(sessionCookies(signedIn[0]).some((cookie) => cookie.includes("HttpOnly")), true);
  for (const response of loginResponses.filter((response) => response.status !== 200)) {
    assert.equal(response.status, 400);
    assert.equal((await response.json() as { error: string }).error, "invalid_code");
    assert.equal(sessionCookies(response).length, 0);
  }

  const resetEmail = "concurrent-reset@example.test";
  await activate(resetEmail);
  assert.equal((await api.forgot(request("http://localhost/api/auth/password/forgot", {
    body: { email: resetEmail },
  }))).status, 202);
  const resetCode = sent.at(-1)?.code ?? "";
  const replacement = "replacement-horse-battery";
  const resetResponses = await Promise.all(Array.from({ length: 12 }, () => api.reset(request("http://localhost/api/auth/password/reset", {
    body: { email: resetEmail, code: resetCode, password: replacement },
  }))));
  assert.equal(resetResponses.filter((response) => response.status === 200).length, 1);
  for (const response of resetResponses.filter((response) => response.status !== 200)) {
    assert.equal(response.status, 400);
    assert.equal(sessionCookies(response).length, 0);
  }
  assert.equal((await api.login(request("http://localhost/api/auth/login", {
    body: { email: resetEmail, password: PASSWORD },
  }))).status, 401);
  assert.equal((await api.login(request("http://localhost/api/auth/login", {
    body: { email: resetEmail, password: replacement },
  }))).status, 200);
});

test('registration boundary: 9 characters rejected, 10 accepted; code works before ten minutes', async()=>{
 const store=createMemoryAccountStore();const clock={now:new Date('2026-11-29T10:00:00Z')};const codes:string[]=[];
 const api=createAccountApi({store,env,now:()=>clock.now,deliver:async(_email,_purpose,code)=>{codes.push(code);}});
 for(const length of [8,9,129]) assert.equal((await api.register(request('http://localhost/api/auth/register',{body:{email:'boundary@example.test',password:'x'.repeat(length)}}))).status,400);
 assert.equal((await api.register(request('http://localhost/api/auth/register',{body:{email:'boundary@example.test',password:'1234567890'}}))).status,202);
 clock.now=new Date(clock.now.getTime()+10*60*1000-1);
 assert.equal((await api.verify(request('http://localhost/api/auth/verify',{body:{email:'boundary@example.test',code:codes[0]}}))).status,200);
});
test("delete account removes owned data and leaves everyone else", async () => {
  const store = createMemoryAccountStore();
  const clock = { now: new Date("2026-11-29T10:00:00.000Z") };
  const sent: string[] = [];
  const api = createAccountApi({
    store,
    env: { ...env, AUTH_ACCOUNT_DELETION_ENABLED: "true" },
    now: () => clock.now,
    deliver: async (_email, _purpose, code) => {
      sent.push(code);
    },
  });
  async function activate(email: string) {
    assert.equal((await api.register(request("http://localhost/api/auth/register", {
      body: { email, password: PASSWORD },
    }))).status, 202);
    assert.equal((await api.verify(request("http://localhost/api/auth/verify", {
      body: { email, code: sent.at(-1) },
    }))).status, 200);
  }
  const ownerEmail = "owner-delete@example.test";
  const otherEmail = "other-keep@example.test";
  await activate(ownerEmail);
  await activate(otherEmail);
  const owner = await store.findAccountByEmail(ownerEmail);
  const other = await store.findAccountByEmail(otherEmail);
  assert.ok(owner && other);
  const ownerSession = "11111111-1111-4111-8111-111111111111";
  const anonymousSession = "22222222-2222-4222-8222-222222222222";
  const otherSession = "33333333-3333-4333-8333-333333333333";
  store.seedNavigatorSession(navigatorSession(ownerSession, "own", owner.id));
  store.seedNavigatorSession(navigatorSession(anonymousSession, "own", null));
  store.seedNavigatorSession(navigatorSession(otherSession, "own", other.id));
  await store.insertChallenge({
    id: "44444444-4444-4444-8444-444444444444",
    accountId: null,
    email: ownerEmail,
    purpose: "login",
    codeHash: "owner-code",
    expiresAt: "2026-11-29T12:00:00.000Z",
    attempts: 0,
    consumedAt: null,
  });
  await store.insertChallenge({
    id: "55555555-5555-4555-8555-555555555555",
    accountId: other.id,
    email: otherEmail,
    purpose: "reset",
    codeHash: "other-code",
    expiresAt: "2026-11-29T12:00:00.000Z",
    attempts: 0,
    consumedAt: null,
  });

  const ownerLogin = await api.login(request("http://localhost/api/auth/login", {
    body: { email: ownerEmail, password: PASSWORD },
  }));
  assert.equal(ownerLogin.status, 200);
  const ownerCookie = cookieHeader(ownerLogin);
  const csrf = ownerLogin.headers.getSetCookie().find((cookie) => cookie.startsWith("vector_csrf="))!.split(";")[0].split("=")[1];
  const otherLogin = await api.login(request("http://localhost/api/auth/login", {
    body: { email: otherEmail, password: PASSWORD },
  }));
  assert.equal(otherLogin.status, 200);
  const otherCookie = cookieHeader(otherLogin);

  const missingCsrf = await api.remove(request("http://localhost/api/account", {
    method: "DELETE",
    cookie: ownerCookie,
    body: { password: PASSWORD },
  }));
  assert.equal(missingCsrf.status, 403);
  assert.equal((await missingCsrf.json() as { error: string }).error, "csrf_token_invalid");
  assert.equal((await store.findNavigatorSession(ownerSession))?.accountId, owner.id);

  const wrongPassword = await api.remove(request("http://localhost/api/account", {
    method: "DELETE",
    cookie: ownerCookie,
    headers: { "x-csrf-token": csrf },
    body: { password: "wrong-password-value" },
  }));
  const wrongBody = await wrongPassword.json() as { error: string };
  assert.equal(wrongPassword.status, 401);
  assert.equal(wrongBody.error, "invalid_credentials");
  assert.equal(JSON.stringify(wrongBody).includes(ownerEmail), false);
  assert.ok(await store.findAccountByEmail(ownerEmail));

  const deleted = await api.remove(request("http://localhost/api/account", {
    method: "DELETE",
    cookie: ownerCookie,
    headers: { "x-csrf-token": csrf },
    body: { password: PASSWORD, accountId: other.id },
  }));
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { status: "deleted" });
  assert.equal(await store.findAccountByEmail(ownerEmail), null);
  assert.equal(await store.findNavigatorSession(ownerSession), null);
  assert.equal((await store.findNavigatorSession(anonymousSession))?.accountId, null);
  assert.equal((await store.findNavigatorSession(otherSession))?.accountId, other.id);
  assert.equal(await store.latestChallenge(ownerEmail, "login"), null);
  assert.equal(await store.latestChallenge(ownerEmail, "verify"), null);
  assert.equal((await store.latestChallenge(otherEmail, "reset"))?.codeHash, "other-code");
  const otherStill = await api.overview(request("http://localhost/api/account", { cookie: otherCookie }));
  assert.equal(otherStill.status, 200);
  const cabinet = await otherStill.json() as { user: { email: string }; sessions: Array<{ sessionId: string }> };
  assert.equal(cabinet.user.email, otherEmail);
  assert.deepEqual(cabinet.sessions.map((session) => session.sessionId), [otherSession]);

  const again = await api.remove(request("http://localhost/api/account", {
    method: "DELETE",
    cookie: ownerCookie,
    headers: { "x-csrf-token": csrf },
    body: { password: PASSWORD },
  }));
  const againBody = await again.json() as { error: string };
  assert.equal(again.status, 401);
  assert.equal(againBody.error, "not_authenticated");
  assert.equal(JSON.stringify(againBody).includes(ownerEmail), false);
  const relogin = await api.login(request("http://localhost/api/auth/login", {
    body: { email: ownerEmail, password: PASSWORD },
  }));
  assert.equal(relogin.status, 401);
  assert.equal(JSON.stringify(await relogin.json()).includes(ownerEmail), false);
});

test("postgres account deletion deletes owned sessions instead of unlinking them", () => {
  const source = fs.readFileSync(new URL("../lib/auth/account-store-pg.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /SET account_id = NULL/);
  assert.match(source, /DELETE FROM sessions WHERE account_id = \$1/);
  assert.match(source, /DELETE FROM auth_challenges WHERE account_id = \$1 OR email = \$2/);
  assert.match(source, /DELETE FROM audit_events/);
  assert.match(source, /DELETE FROM accounts WHERE id = \$1/);
});


test("injected shared auth budget survives recreation of the account API", async () => {
  const store = createMemoryAccountStore();
  const hits = new Map<string, number>();
  const consumeAuthLimit = async (key: string, _seconds: number, max: number) => {
    const count = hits.get(key) ?? 0;
    if (count >= max) return false;
    hits.set(key, count + 1);
    return true;
  };
  for (let i = 0; i < 6; i++) {
    const api = createAccountApi({ store, env, consumeAuthLimit });
    const result = await api.login(request("http://localhost/api/auth/login", {
      body: { email: "budget@example.test", password: PASSWORD },
    }));
    assert.equal(result.status, i < 5 ? 401 : 429);
  }
});
