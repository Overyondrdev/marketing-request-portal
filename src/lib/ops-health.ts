// Yondr Ops' deep health check (its README "Deep health checks"): GET /api/ops/health, token-only, no session.
// One cheap read of the main table, timed; the answer is { ok, db_ms } and nothing else (no personal data). Without
// the OPS_HEALTH_TOKEN secret, or with a missing or wrong X-Ops-Token, it is a 401 whoever is signed in.
import { json } from './http';

export const OPS_HEALTH_PATH = '/api/ops/health';

async function digest(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

/** Constant-time comparison (of SHA-256 digests, so the token's length doesn't leak either). */
export async function tokenOk(given: string, expected: string | undefined): Promise<boolean> {
  if (!expected || !given) return false;
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function opsHealth(request: Request, env: { DB: D1Database; OPS_HEALTH_TOKEN?: string }): Promise<Response> {
  if (request.method !== 'GET' || !(await tokenOk(request.headers.get('x-ops-token') || '', env.OPS_HEALTH_TOKEN)))
    return json({ error: 'Missing or wrong X-Ops-Token.' }, 401);
  try {
    const started = Date.now();
    await env.DB.prepare('SELECT 1 AS ok FROM requests LIMIT 1').first();
    return json({ ok: true, db_ms: Date.now() - started });
  } catch (e) {
    console.error('ops health', e);
    return json({ ok: false }, 503);
  }
}
