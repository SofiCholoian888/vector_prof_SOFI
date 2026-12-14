import assert from 'node:assert/strict';
import test from 'node:test';
import { consumeLimit, CapacityError, sessionClientBudget, sessionIngressConfig, SESSION_GLOBAL_LIMIT } from '../lib/request-limits.ts';

test('exhausted database budget rejects the request with a retry interval', async () => {
  await assert.rejects(consumeLimit(async () => ({ rowCount: 0, rows: [] }), 'ai:global:day', 86400, 200),
    (error: unknown) => error instanceof CapacityError && error.status === 429 && error.retryAfter === 86400);
});
test('available database budget accepts a request', async () => {
  await consumeLimit(async () => ({ rowCount: 1, rows: [{ used: 1 }] }), 'ai:global:day', 86400, 200);
});
const token = 'a'.repeat(64);
const pilot = {
  VECTOR_INGRESS_TOKEN: token, VECTOR_PILOT_NAT_IPS: '192.0.2.1,192.0.2.2', VECTOR_PILOT_TRACK_LIMIT: '60',
};
const ingress = (ip: string, value = token) => new Headers({
  'x-vector-client-ip': ip, 'x-vector-proxy-token': value, 'x-forwarded-for': '203.0.113.8',
});

test('school NATs get independent bounded budgets from the authenticated edge', () => {
  const first = sessionClientBudget(ingress('192.0.2.1'), pilot);
  const second = sessionClientBudget(ingress('192.0.2.2'), pilot);
  assert.equal(first.limit, 60);
  assert.equal(second.limit, 60);
  assert.equal(SESSION_GLOBAL_LIMIT, 120);
  assert.match(first.key, /^sessions:ip:[a-f0-9]{32}$/);
  assert.notEqual(first.key, second.key);
  assert.deepEqual(sessionClientBudget(ingress('::ffff:c000:201'), pilot), first);
  assert.equal(sessionClientBudget(ingress('192.0.2.3'), pilot).limit, 30);
});

test('forwarded IPs and malformed or unauthenticated edge headers cannot select a pilot bucket', () => {
  const fallback = sessionClientBudget(new Headers(), pilot);
  for (const headers of [
    new Headers({'x-real-ip':'192.0.2.1', 'x-forwarded-for':'192.0.2.1, 198.51.100.2'}),
    ingress('192.0.2.1', 'b'.repeat(64)),
    ingress('192.0.2.1, 192.0.2.2'),
  ]) assert.deepEqual(sessionClientBudget(headers, pilot), fallback);
  assert.deepEqual(sessionClientBudget(ingress('192.0.2.1'), {}), fallback);
  assert.equal(fallback.limit, 30);
});

test('preflight rejects out-of-range or unauthenticated pilot settings', () => {
  assert.throws(() => sessionIngressConfig({...pilot, VECTOR_INGRESS_TOKEN: ''}), /VECTOR_INGRESS_TOKEN/);
  assert.throws(() => sessionIngressConfig({...pilot, VECTOR_PILOT_TRACK_LIMIT: '120'}), /VECTOR_PILOT_TRACK_LIMIT/);
  assert.throws(() => sessionIngressConfig({...pilot, VECTOR_PILOT_NAT_IPS: '192.0.2.0\/24'}), /VECTOR_PILOT_NAT_IPS/);
});
