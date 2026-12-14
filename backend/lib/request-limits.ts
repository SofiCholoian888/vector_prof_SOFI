import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { DbQuery } from './sofi-generate.ts';

export class CapacityError extends Error {
  readonly status = 429;
  readonly retryAfter: number;
  constructor(retryAfter: number) { super('Слишком много запросов. Попробуй позже.'); this.retryAfter = retryAfter; }
}

// Fixed, bounded keys: shared counters survive restarts and work across replicas.
export async function consumeLimit(query: DbQuery, key: string, seconds: number, limit: number) {
  const result = await query(`INSERT INTO request_budgets (key, window_start, used)
    VALUES ($1, to_timestamp(floor(extract(epoch from now()) / $2) * $2), 1)
    ON CONFLICT (key) DO UPDATE SET
      window_start = EXCLUDED.window_start,
      used = CASE WHEN request_budgets.window_start = EXCLUDED.window_start
        THEN request_budgets.used + 1 ELSE 1 END
    WHERE request_budgets.window_start <> EXCLUDED.window_start OR request_budgets.used < $3
    RETURNING used`, [key, seconds, limit]);
  if (!result.rowCount) throw new CapacityError(seconds);
}

const ORDINARY_SESSION_LIMIT = 30;
export const SESSION_GLOBAL_LIMIT = 120;
const INGRESS_TOKEN = /^[a-f0-9]{64}$/;

function canonicalAddress(value: string) {
  const address = value.trim();
  switch (isIP(address)) {
    case 4: return address;
    case 6: {
      if (address.includes('%')) return null;
      const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1);
      const mapped = /^::ffff:([a-f0-9]{1,4}):([a-f0-9]{1,4})$/.exec(canonical);
      if (!mapped) return canonical;
      const high = Number.parseInt(mapped[1], 16), low = Number.parseInt(mapped[2], 16);
      return [high >> 8, high & 255, low >> 8, low & 255].join('.');
    }
    default: return null;
  }
}

export function sessionIngressConfig(env: NodeJS.ProcessEnv) {
  const token = env.VECTOR_INGRESS_TOKEN?.trim() || null;
  const addresses = (env.VECTOR_PILOT_NAT_IPS ?? '').trim();
  const schoolIps = new Set<string>();
  const limitText = env.VECTOR_PILOT_TRACK_LIMIT?.trim() || '60';
  const limit = Number(limitText);
  if ((token && !INGRESS_TOKEN.test(token)) || (addresses && !token)) {
    throw new Error('VECTOR_INGRESS_TOKEN must contain 64 lowercase hex characters for an authenticated ingress');
  }
  if (!/^\d+$/.test(limitText) || !Number.isInteger(limit) || limit < 50 || limit > 60) {
    throw new Error('VECTOR_PILOT_TRACK_LIMIT must be an integer from 50 to 60');
  }
  if (addresses) {
    for (const entry of addresses.split(',')) {
      const ip = canonicalAddress(entry);
      if (!ip) throw new Error('VECTOR_PILOT_NAT_IPS must list individual IPv4 or IPv6 addresses');
      schoolIps.add(ip);
    }
  }
  return { token, schoolIps, limit };
}

export function sessionClientBudget(headers: Pick<Headers, 'get'>, env: NodeJS.ProcessEnv = process.env) {
  const fallback = { key: 'sessions:ip:unverified', limit: ORDINARY_SESSION_LIMIT };
  const { token, schoolIps, limit } = sessionIngressConfig(env);
  const presented = headers.get('x-vector-proxy-token');
  if (!token || !presented || !INGRESS_TOKEN.test(presented) ||
      !timingSafeEqual(Buffer.from(token), Buffer.from(presented))) return fallback;
  const ip = canonicalAddress(headers.get('x-vector-client-ip') ?? '');
  if (!ip) return fallback;

  const digest = createHmac('sha256', token).update(ip).digest('hex').slice(0, 32);
  return { key: 'sessions:ip:' + digest, limit: schoolIps.has(ip) ? limit : ORDINARY_SESSION_LIMIT };
}
