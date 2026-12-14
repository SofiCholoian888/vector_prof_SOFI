import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

const route = "/api/track/select";
const firstAddress = "127.0.0.1";
const secondAddress = "127.0.0.2";

function startSession(endpoint, localAddress, id = randomUUID(), headers = {}) {
  const body = JSON.stringify({trackType: "explore", schoolGrade: 10});
  const started = performance.now();
  return new Promise((resolve, reject) => {
    const req = request(new URL(route, endpoint), {
      localAddress, method: "POST", timeout: 15_000,
      headers: {"Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "X-Session-ID": id, ...headers},
    }, response => {
      response.resume();
      response.on("error", reject);
      response.once("end", () => resolve({
        id, status: response.statusCode, ms: performance.now() - started,
        cookie: response.headers["set-cookie"]?.[0]?.split(";")[0],
        retryAfter: Number(response.headers["retry-after"] ?? 0),
      }));
    });
    req.once("error", reject);
    req.once("timeout", () => req.destroy(new Error("pilot request timed out")));
    req.end(body);
  });
}

function ingress(upstream, token) {
  return createServer((incoming, outgoing) => {
    if (incoming.url !== route || incoming.method !== "POST") {
      outgoing.writeHead(404).end();
      return;
    }
    // Both clients use real loopback source addresses. The edge sets both
    // headers independently of any forwarding headers present on the request.
    const outbound = request(new URL(route, upstream), {
      method: "POST", timeout: 15_000,
      headers: {
        "Content-Type": "application/json",
        "Content-Length": incoming.headers["content-length"],
        "X-Session-ID": incoming.headers["x-session-id"],
        ...(incoming.headers.cookie ? {Cookie: incoming.headers.cookie} : {}),
        "X-Vector-Proxy-Token": token,
        "X-Vector-Client-IP": incoming.socket.remoteAddress,
      },
    }, response => {
      outgoing.writeHead(response.statusCode, response.headers);
      response.pipe(outgoing);
    });
    outbound.once("timeout", () => outbound.destroy());
    outbound.once("error", () => {
      if (!outgoing.headersSent) outgoing.writeHead(502);
      outgoing.end();
    });
    incoming.pipe(outbound);
  });
}

function admissionSummary(rows) {
  const elapsed = rows.map(r => r.ms).sort((a, b) => a - b);
  const p95Ms = Math.round(elapsed[Math.ceil(rows.length * .95) - 1]);
  return {requests: rows.length, admitted: rows.filter(r => r.status === 200).length, p95Ms};
}

export async function verifyPilotAdmission(base, psql, token) {
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal(psql("SELECT current_database() || ':' || current_user;"), "vector_dr_target:vector");
  const msInWindow = () => Number(psql("SELECT (60000 - (floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint % 60000))::int;"));
  const initiallyRemaining = msInWindow();
  if (initiallyRemaining < 12_000) await delay(initiallyRemaining + 150);
  const edge = ingress(base, token).listen(0, firstAddress);
  await once(edge, "listening");
  const endpoint = "http://" + firstAddress + ":" + edge.address().port;
  try {
    const cohort = address => Promise.all(Array.from({length: 50}, () => startSession(endpoint, address)));
    const [first, second] = await Promise.all([cohort(firstAddress), cohort(secondAddress)]);
    for (const row of [...first, ...second]) {
      assert.equal(row.status, 200, "both school NATs must admit their first 50 sessions");
      assert.ok(row.cookie, "each new session must receive ownership proof");
    }
    const [original] = first;
    const replay = await startSession(endpoint, firstAddress, original.id, {Cookie: original.cookie});
    assert.equal(replay.status, 200, "a proven retry retains its session");
    assert.match(original.id, /^[0-9a-f-]{36}$/);
    assert.equal(psql("SELECT count(*) FROM sessions WHERE id='" + original.id + "';"), "1");
    for (const row of await Promise.all(Array.from({length: 9}, () => startSession(endpoint, firstAddress)))) {
      assert.equal(row.status, 200);
    }
    const overflow = await startSession(endpoint, firstAddress);
    assert.equal(overflow.status, 429);
    assert.ok(overflow.retryAfter > 0 && overflow.retryAfter <= 60);
    const untrusted = await startSession(base, firstAddress, randomUUID(), {
      "X-Forwarded-For": secondAddress, "X-Vector-Client-IP": secondAddress,
    });
    assert.equal(untrusted.status, 200);
    assert.equal(psql("SELECT used FROM request_budgets WHERE key='sessions:ip:unverified';"), "1");
    for (const row of await Promise.all(Array.from({length: 8}, () => startSession(endpoint, secondAddress)))) {
      assert.equal(row.status, 200, "the second NAT keeps its own budget after the first reaches its ceiling");
    }
    const global = await startSession(endpoint, secondAddress);
    assert.equal(global.status, 429);
    assert.equal(psql("SELECT used FROM request_budgets WHERE key='sessions:global';"), "120");
    await delay(msInWindow() + 150);
    const recovered = await startSession(endpoint, firstAddress, overflow.id);
    assert.equal(recovered.status, 200, "a rejected diagnostic can start after the real budget window rolls over");
    return {
      first: admissionSummary(first), second: admissionSummary(second),
      repeatKeptSession: true, forwardedHeaderIgnored: true, perNatLimit: 60, globalLimit: 120,
      perNatOverflow: overflow.status, retryAfterSeconds: overflow.retryAfter, globalOverflow: global.status,
      recovered: recovered.status,
    };
  } finally {
    edge.closeAllConnections();
    await new Promise(resolve => edge.close(resolve));
  }
}
