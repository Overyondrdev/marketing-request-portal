// Roles from Yondr Ops (src/api/ops-roles.ts) through the Worker, as Ops sends them: X-Requested-With: mrp and
// Origin https://ops.overyondrdev.com (locally X-Dev-Email stands in for the person's own session).
import { env } from 'cloudflare:workers';
import { exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { opsRoleProblem } from '../src/api/ops-roles';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const OWNER = 'alex.owner@overyondr.com', // OWNER_EMAILS in vitest.config.ts
  ADMIN = 'ari.admin@overyondr.com',
  LEAD = 'lee.lead@overyondr.com',
  NEW = 'nia.new@overyondr.com';
const OPS = 'https://ops.overyondrdev.com';

async function call(who: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await worker.fetch(
    new Request('https://requests.example' + path, {
      method,
      headers: { 'x-dev-email': who, 'x-requested-with': 'mrp', 'content-type': 'application/json', origin: OPS, ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  );
  return { status: res.status, ...((await res.json().catch(() => ({}))) as any) };
}
const ops = (who: string, body?: unknown, headers?: Record<string, string>) =>
  call(who, body === undefined ? 'GET' : 'PUT', '/api/ops/roles', body, headers);

// Emails (role notices) go to Resend: answer locally instead of sending.
const realFetch = globalThis.fetch;
vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) =>
  String(input instanceof Request ? input.url : input).startsWith('https://api.resend.com/')
    ? Response.json({ data: [{ id: 'test' }] })
    : realFetch(input as any, init),
);

beforeAll(async () => {
  for (const e of [ADMIN, LEAD, NEW]) await call(e, 'GET', '/api/me', undefined, { origin: 'https://requests.example' });
  await call(OWNER, 'PUT', `/api/admin/people/${ADMIN}`, { role: 'admin' }, { origin: 'https://requests.example' });
  await call(OWNER, 'PUT', `/api/admin/people/${LEAD}`, { role: 'lead' }, { origin: 'https://requests.example' });
});

describe('roles from Ops', () => {
  it('a lead and a requester get 403 through the Ops path', async () => {
    for (const who of [LEAD, NEW]) {
      expect((await ops(who)).status).toBe(403);
      expect((await ops(who, { email: NEW, role: 'marketing' })).status).toBe(403);
    }
  });

  it('GET: roles, hint, people; the secret owner is listed, locked', async () => {
    const r = await ops(ADMIN);
    expect(r.status).toBe(200);
    expect(r.roles.map((x: any) => x.id)).toEqual(['marketing', 'lead', 'admin']);
    expect(r.hint).toMatch(/Only admins change roles/);
    expect(r.people[0]).toMatchObject({ email: OWNER, role: 'admin', locked: 'secret' });
    expect(r.people.find((x: any) => x.email === LEAD).role).toBe('lead');
  });

  it('an admin grants and removes a role; audited "via ops"', async () => {
    expect((await ops(ADMIN, { email: NEW, role: 'marketing' })).status).toBe(200);
    expect((await env.DB.prepare('SELECT role FROM users WHERE email = ?').bind(NEW).first<any>()).role).toBe('marketing');
    expect((await ops(ADMIN, { email: NEW, role: null })).status).toBe(200);
    expect((await env.DB.prepare('SELECT role FROM users WHERE email = ?').bind(NEW).first<any>()).role).toBe('requester');
    const { results } = await env.DB.prepare(
      "SELECT actor_email, detail FROM audit WHERE target = ? AND action = 'person_updated' ORDER BY id",
    )
      .bind(NEW)
      .all<any>();
    expect(results.map((a) => [a.actor_email, JSON.parse(a.detail).via, JSON.parse(a.detail).role])).toEqual([
      [ADMIN, 'ops', 'marketing'],
      [ADMIN, 'ops', 'requester'],
    ]);
  });

  it('secret owners are immutable; no changing your own role; the last admin stays; inactive people first', async () => {
    expect((await ops(ADMIN, { email: OWNER, role: 'lead' })).status).toBe(409);
    expect((await ops(ADMIN, { email: ADMIN, role: 'lead' })).status).toBe(403);
    expect((await ops(ADMIN, { email: NEW, role: 'boss' })).status).toBe(400);
    expect((await ops(ADMIN, { email: 'x@example.com', role: 'lead' })).status).toBe(400);
    const base = { actorEmail: 'a@x', targetEmail: 'b@x', secretOwner: false, inactive: false, current: 'admin', next: 'lead' };
    expect(opsRoleProblem({ ...base, admins: 1 })?.[0]).toBe(409);
    expect(opsRoleProblem({ ...base, admins: 2 })).toBe(null);
    expect(opsRoleProblem({ ...base, current: null, inactive: true, admins: 2 })?.[0]).toBe(409);
  });

  it('CSRF: the header is required; Ops is accepted on this path only', async () => {
    expect((await ops(ADMIN, { email: NEW, role: 'lead' }, { 'x-requested-with': '' })).status).toBe(403);
    expect((await ops(ADMIN, { email: NEW, role: 'lead' }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await call(ADMIN, 'PUT', `/api/admin/people/${NEW}`, { role: 'lead' })).status).toBe(403);
  });
});
