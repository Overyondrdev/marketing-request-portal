// The tour (handbook 13 "Tours"): GET/POST /api/tour by login, the version only goes up, done sets completed_at, the
// CSRF header on POST, bad input refused. Fictional people only.
import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const SAM = 'tess.tour@overyondr.com';
const OTHER = 'tom.tour@overyondr.com';

async function call(who: string, method: string, path: string, body?: unknown, csrf = true) {
  const res = await worker.fetch(
    new Request('https://requests.example' + path, {
      method,
      headers: { 'x-dev-email': who, ...(csrf ? { 'x-requested-with': 'mrp' } : {}), 'content-type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  );
  const data: any = await res.json().catch(() => ({}));
  return { status: res.status, ...data };
}

describe('tour progress', () => {
  it('never seen, then seen; per person; only goes up; done sets completed_at', async () => {
    expect(await call(SAM, 'GET', '/api/tour?tour=requests')).toMatchObject({
      status: 200,
      tour: 'requests',
      seen_version: null,
      completed_at: null,
    });
    expect((await call(SAM, 'POST', '/api/tour', { tour: 'requests', seen_version: 2 })).status).toBe(200);
    expect((await call(SAM, 'POST', '/api/tour', { tour: 'requests', seen_version: 1, done: true })).status).toBe(200);
    const r = await call(SAM, 'GET', '/api/tour?tour=requests');
    expect(r.seen_version).toBe(2);
    expect(r.completed_at).toBeTruthy();
    expect((await call(OTHER, 'GET', '/api/tour?tour=requests')).seen_version).toBe(null);
  });
  it('needs the CSRF header; refuses bad input', async () => {
    expect((await call(SAM, 'POST', '/api/tour', { tour: 'requests', seen_version: 1 }, false)).status).toBe(403);
    for (const b of [
      { tour: 'Requests!', seen_version: 1 },
      { tour: 'requests', seen_version: -1 },
      { tour: 'requests', seen_version: '1' },
    ])
      expect((await call(SAM, 'POST', '/api/tour', b)).status).toBe(400);
  });
});
