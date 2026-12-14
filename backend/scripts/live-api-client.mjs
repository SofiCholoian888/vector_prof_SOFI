import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

// Remote write tests require an explicit operator decision. Never target old stands.
export function assertAuthorizedTestTarget(base, env = process.env) {
  const url = new URL(base);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid E2E target");
  if (["vector-app.ai4edu.ru", "vector-app.up.railway.app", "vectorprof-production.up.railway.app"].includes(url.hostname)) {
    throw new Error("Old stand is forbidden");
  }
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      (url.protocol !== "https:" || env.E2E_CONFIRM_REMOTE_WRITES !== "true")) {
    throw new Error("Remote test writes require HTTPS and E2E_CONFIRM_REMOTE_WRITES=true");
  }
}

export function createLiveApiClient(base, { fetchImpl = fetch, wait = sleep, now = Date.now, timeoutMs = 180000 } = {}) {
  const origin = new URL(base).origin;
  // A separate cookie jar for each synthetic user. Never print cookie values.
  const jars = new Map();
  async function request(method, path, sessionId, body, extraHeaders = {}) {
    const url = new URL(path, origin);
    if (url.origin !== origin) throw new Error("Cross-origin E2E request refused");
    const headers = { "Content-Type": "application/json", ...extraHeaders };
    if (sessionId) {
      headers["X-Session-ID"] = sessionId;
      const jar = jars.get(sessionId);
      if (jar?.size) headers.Cookie = [...jar.entries()].map(([key, value]) => key + "=" + value).join("; ");
    }
    const response = await fetchImpl(url, {
      method, headers, redirect: "error", signal: AbortSignal.timeout(60000),
      body: method === "GET" || body === undefined ? undefined : JSON.stringify(body),
    });
    if (sessionId) {
      const jar = jars.get(sessionId) ?? new Map();
      for (const raw of response.headers.getSetCookie()) {
        const pair = raw.split(";")[0];
        const split = pair.indexOf("=");
        if (split < 1) continue;
        const key = pair.slice(0, split);
        // Keep only the proof belonging to this synthetic session.
        if (key !== "vector_session_proof_" + sessionId.toLowerCase().replace(/-/g, "")) continue;
        const value = pair.slice(split + 1);
        if (value) jar.set(key, value); else jar.delete(key);
      }
      jars.set(sessionId, jar);
    }
    const json = await response.json().catch(() => null);
    return { status: response.status, json, retryAfter: response.headers.get("retry-after") };
  }
  async function generate(sessionId) {
    const start = now();
    const requestId = randomUUID();
    let result = await request("POST", "/api/recommendations/generate", sessionId, {}, { "Idempotency-Key": requestId });
    const queued = result.status === 202;
    while (result.status === 202 || (queued && result.status === 429)) {
      if (now() - start >= timeoutMs) return { status: 408, json: { error: "E2E generation deadline exceeded" }, elapsedMs: now() - start };
      const serverDelay = result.status === 429 ? Number(result.retryAfter || 5) * 1000 : Number(result.json?.retryAfterMs ?? 2000);
      const delay = Math.min(15000, Math.max(1000, Number.isFinite(serverDelay) ? serverDelay : 2000));
      await wait(delay);
      result = await request("GET", "/api/recommendations/jobs/" + requestId, sessionId);
    }
    return { ...result, elapsedMs: now() - start, queued };
  }
  return { request, generate };
}
