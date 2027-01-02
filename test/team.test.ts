// The team page's API (/api/team; owner, 31 Dec 2026): everyone with their manager and the approver of their marketing
// requests, worked out with the same rule a new request follows (workflow.js routeApprover).
import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const OWNER = 'alex.owner@overyondr.com',
  REP = 'riley.teamrep@overyondr.com',
  BOSS = 'bill.teamboss@overyondr.com',
  HEAD = 'harper.teamhead@overyondr.com';

async function call(who: string, method: string, path: string, body?: unknown) {
  const res = await worker.fetch(
    new Request('https://requests.example' + path, {
      method,
      headers: { 'x-dev-email': who, 'x-requested-with': 'mrp', 'content-type': 'application/json', cookie: `yondr_session=fake-${who}` },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  );
  return { status: res.status, ...((await res.json().catch(() => ({}))) as any) };
}

describe('/api/team', () => {
  it('lists everyone for anyone signed in, with their manager and the approver the request form would pick', async () => {
    for (const e of [OWNER, REP, BOSS, HEAD]) await call(e, 'GET', '/api/me');
    await call(OWNER, 'PUT', `/api/admin/people/${REP}`, {
      manager_email: HEAD,
      vertical: 'Education',
      department: 'Sales',
      region: 'Western US',
    });
    await call(OWNER, 'PUT', `/api/admin/people/${HEAD}`, { manager_email: BOSS, approver_email: OWNER });
    const t = await call(REP, 'GET', '/api/team');
    expect(t.status).toBe(200);
    const by = new Map(t.people.map((p: any) => [p.email, p]));
    const rep: any = by.get(REP);
    expect(rep.manager).toBe(HEAD);
    expect(rep.vertical).toBe('Education');
    expect(rep.region).toBe('Western US');
    expect(rep.approver).toBe(HEAD); // their manager
    expect(rep.approval_rule).toBe('manager');
    const head: any = by.get(HEAD);
    expect(head.approver).toBe(OWNER); // set for them, over their manager
    expect(head.approval_rule).toBe('person');
    expect(t.verticals).toContain('Education');
    expect(t.inside_team).toBe('Inside Team');
    // Nothing private: no email settings, roles or audit in the answer.
    expect(Object.keys(rep).sort()).toEqual(
      [
        'approval_rule',
        'approval_text',
        'approver',
        'department',
        'email',
        'in_portal',
        'manager',
        'marketing',
        'name',
        'org_level',
        'region',
        'second_approver',
        'territory',
        'title',
        'vertical',
      ].sort(),
    );
    await call(OWNER, 'PUT', `/api/admin/people/${HEAD}`, { approver_email: null });
  });

  it('leaves test sign-ins (plus addresses) off the page', async () => {
    await call('alex.owner+tester@overyondr.com', 'GET', '/api/me');
    const t = await call(OWNER, 'GET', '/api/team');
    expect(t.status).toBe(200);
    expect(t.people.some((p: any) => p.email === 'alex.owner+tester@overyondr.com')).toBe(false);
    expect(t.people.some((p: any) => p.email === OWNER)).toBe(true);
  });
});
