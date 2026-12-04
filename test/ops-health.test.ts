// GET /api/ops/health: Yondr Ops' token-only deep health check (README "Sign-in").
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { opsHealth, tokenOk } from '../src/lib/ops-health';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const TOKEN = 'test-ops-health-token-0123456789abcdef';
const withToken = { ...(env as unknown as { DB: D1Database }), OPS_HEALTH_TOKEN: TOKEN };
const get = (headers: Record<string, string> = {}, method = 'GET') =>
  new Request('https://requests.example/api/ops/health', { method, headers });

describe('GET /api/ops/health', () => {
  it('the right token: 200 with { ok, db_ms } and nothing else', async () => {
    const res = await opsHealth(get({ 'x-ops-token': TOKEN }), withToken);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body: any = await res.json();
    expect(Object.keys(body).sort()).toEqual(['db_ms', 'ok']);
    expect(body.ok).toBe(true);
    expect(typeof body.db_ms).toBe('number');
    expect(JSON.stringify(body)).not.toMatch(/@/);
  });
  it('a wrong or missing token, or not GET: 401 JSON', async () => {
    for (const req of [
      get({ 'x-ops-token': 'wrong' }),
      get({ 'x-ops-token': TOKEN + 'x' }),
      get(),
      get({ 'x-ops-token': TOKEN }, 'POST'),
    ]) {
      const res = await opsHealth(req, withToken);
      expect(res.status).toBe(401);
      expect(res.headers.get('content-type')).toMatch(/application\/json/);
      expect(Object.keys((await res.json()) as object)).toEqual(['error']);
    }
  });
  it('without the secret: always 401, even through the Worker for someone signed in', async () => {
    expect((await opsHealth(get({ 'x-ops-token': TOKEN }), { DB: withToken.DB })).status).toBe(401);
    const res = await worker.fetch(
      new Request('https://requests.example/api/ops/health', {
        headers: { 'x-dev-email': 'sam.requester@overyondr.com', 'x-ops-token': '' },
      }),
    );
    expect(res.status).toBe(401);
    expect(Object.keys((await res.json()) as object)).toEqual(['error']);
  });
  it('compares tokens exactly', async () => {
    expect(await tokenOk(TOKEN, TOKEN)).toBe(true);
    expect(await tokenOk('', TOKEN)).toBe(false);
    expect(await tokenOk(TOKEN, undefined)).toBe(false);
    expect(await tokenOk(TOKEN.slice(0, -1), TOKEN)).toBe(false);
  });
});
