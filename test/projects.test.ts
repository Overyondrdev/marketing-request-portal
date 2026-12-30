// Projects, "Your work", follow-ups ("Ask for an update") and quiet requests, through the real Worker.
import { exports } from 'cloudflare:workers';
import { describe, expect, it, beforeAll, vi } from 'vitest';
import { quietDays, canViewProject, canEditProject, canFileRequest, processSettings, nextAction } from '../public/js/shared/workflow.js';
import { businessDaysBetween } from '../public/js/shared/catalog.js';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const SAM = 'sam.requester@overyondr.com',
  MGR = 'morgan.manager@overyondr.com',
  DANA = 'dana.designer@overyondr.com',
  OWNER = 'alex.owner@overyondr.com',
  JO = 'jo.sales@overyondr.com';
async function call(who: string, method: string, path: string, body?: unknown) {
  const res = await worker.fetch(
    new Request('https://requests.example' + path, {
      method,
      headers: { 'x-dev-email': who, 'x-requested-with': 'mrp', 'content-type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  );
  return { status: res.status, ...((await res.json().catch(() => ({}))) as any) };
}
// Email goes to Resend in these tests' config: answer it here instead of the network.
const realFetch = globalThis.fetch;
vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) =>
  String(input instanceof Request ? input.url : input).startsWith('https://api.resend.com/')
    ? Response.json({ data: [{ id: 'test' }] })
    : realFetch(input as any, init),
);
const due = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);

beforeAll(async () => {
  for (const e of [SAM, MGR, DANA, OWNER, JO]) await call(e, 'GET', '/api/me');
  await call(OWNER, 'PUT', `/api/admin/people/${DANA}`, { role: 'marketing' });
  await call(OWNER, 'PUT', `/api/admin/people/${MGR}`, { is_approver: true });
});

describe('rules', () => {
  const sam = { email: SAM, role: 'requester' };
  const p = { owner_email: SAM };
  it('projects: owners and marketing see them; owners and leads change them; requesters file only into their own', () => {
    expect(canViewProject(sam, p)).toBe(true);
    expect(canViewProject({ email: JO, role: 'requester' }, p)).toBe(false);
    expect(canViewProject({ email: DANA, role: 'marketing' }, p)).toBe(true);
    expect(canEditProject({ email: DANA, role: 'marketing' }, p)).toBe(false);
    expect(canEditProject({ email: 'lee@overyondr.com', role: 'lead' }, p)).toBe(true);
    const req = { status: 'draft', requester_email: SAM };
    expect(canFileRequest(sam, req, p)).toBe(true);
    expect(canFileRequest(sam, req, { owner_email: JO })).toBe(false);
    expect(canFileRequest(sam, { ...req, status: 'completed' }, p)).toBe(false);
  });
  it('a request goes quiet after the stale threshold, only while it is with someone else', () => {
    expect(processSettings({}).stale_days).toBe(5);
    expect(processSettings({ stale_days: '99' }).stale_days).toBe(30);
    const r = { status: 'in_progress', requester_email: SAM, last_update_at: '2026-11-02T10:00:00Z' };
    expect(quietDays(r, 5, '2026-11-09', businessDaysBetween)).toBe(5);
    expect(quietDays(r, 5, '2026-11-06', businessDaysBetween)).toBe(0);
    expect(quietDays({ ...r, status: 'in_review' }, 5, '2026-11-20', businessDaysBetween)).toBe(0);
    expect(nextAction(sam, { ...r, quiet_days: 6 })?.kind).toBe('follow_up');
    expect(nextAction({ email: DANA, role: 'marketing' }, { ...r, assignee_email: DANA, followup_open: true })?.kind).toBe('reply');
  });
});

describe('projects through the API', () => {
  let pj = '';
  it('creates a project, starts a request in it with the shared context, and lists both', async () => {
    const made = await call(SAM, 'POST', '/api/projects', {
      name: 'Back-to-school 2027',
      description: 'Help families get ready for the phone-free year.',
      event_date: due(40),
      audience: ['Parents & families', 'Not an audience'],
    });
    expect(made.status).toBe(201);
    pj = made.project.ref;
    expect(pj).toMatch(/^PJ-\d+$/);
    expect(made.project.audience).toEqual(['Parents & families']);
    expect((await call(SAM, 'POST', '/api/projects', { name: 'x' })).status).toBe(400);

    const { request } = await call(SAM, 'POST', '/api/requests', { type_id: 'collateral', project: pj });
    expect(request.project_ref).toBe(pj);
    expect(request.brief.audience).toEqual(['Parents & families']);
    expect(request.brief.objective).toBe('Help families get ready for the phone-free year.');
    expect(request.brief.due_reason).toContain('Back-to-school 2027');

    const page = await call(SAM, 'GET', `/api/projects/${pj}`);
    expect(page.requests.map((r: any) => r.ref)).toContain(request.ref);
    expect(page.me.can_add).toBe(true);
    expect((await call(SAM, 'GET', '/api/projects')).items.map((p: any) => p.ref)).toContain(pj);
  });
  it('keeps projects private to their owner and the marketing team', async () => {
    expect((await call(JO, 'GET', `/api/projects/${pj}`)).status).toBe(404);
    expect((await call(JO, 'POST', '/api/requests', { type_id: 'copywriting', project: pj })).status).toBe(404);
    expect((await call(DANA, 'GET', `/api/projects/${pj}`)).status).toBe(200);
    expect((await call(DANA, 'GET', '/api/projects?scope=all')).items.map((p: any) => p.ref)).toContain(pj);
    expect((await call(JO, 'GET', '/api/projects?scope=all')).items.map((p: any) => p.ref)).not.toContain(pj);
    expect((await call(DANA, 'PATCH', `/api/projects/${pj}`, { name: 'Renamed' })).status).toBe(403);
    const { request } = await call(JO, 'POST', '/api/requests', { type_id: 'copywriting' });
    expect((await call(JO, 'PATCH', `/api/requests/${request.ref}`, { project: pj })).status).toBe(404);
    expect((await call(SAM, 'PATCH', `/api/projects/${pj}`, { event_date: due(45) })).project.event_date).toBe(due(45));
  });
  it('moves an existing request into a project and out again; Your work groups it', async () => {
    const { request } = await call(SAM, 'POST', '/api/requests', { type_id: 'copywriting', title: 'Parent email' });
    await call(SAM, 'PATCH', `/api/requests/${request.ref}`, {
      due_date: due(20),
      approver_email: MGR,
      project: pj,
      brief: { objective: 'Invite parents to the info night.', audience: ['Parents & families'], copy_for: 'email', scope: 'new' },
    });
    expect((await call(SAM, 'POST', `/api/requests/${request.ref}/actions/submit`, {})).request.status).toBe('pending_approval');
    const w = await call(SAM, 'GET', '/api/work');
    const g = w.projects.find((p: any) => p.ref === pj);
    expect(g.requests.map((r: any) => r.ref)).toContain(request.ref);
    expect(w.other.map((r: any) => r.ref)).not.toContain(request.ref);
    const mgr = await call(MGR, 'GET', '/api/work');
    expect(mgr.waiting.map((r: any) => r.ref)).toContain(request.ref);
    await call(SAM, 'PATCH', `/api/requests/${request.ref}`, { project: null });
    expect((await call(SAM, 'GET', '/api/work')).other.map((r: any) => r.ref)).toContain(request.ref);
  });
});

describe('ask for an update', () => {
  it('posts a flagged follow-up, tells whoever has it, and allows one a day', async () => {
    const { request } = await call(SAM, 'POST', '/api/requests', { type_id: 'copywriting', title: 'Follow-up check' });
    await call(SAM, 'PATCH', `/api/requests/${request.ref}`, {
      due_date: due(20),
      approver_email: MGR,
      brief: { objective: 'Check follow-ups.', audience: ['Workplaces'], copy_for: 'email', scope: 'new' },
    });
    await call(SAM, 'POST', `/api/requests/${request.ref}/actions/submit`, {});
    expect((await call(MGR, 'POST', `/api/requests/${request.ref}/actions/follow_up`, {})).status).toBe(409); // not theirs
    const f = await call(SAM, 'POST', `/api/requests/${request.ref}/actions/follow_up`, { note: 'Any news?' });
    expect(f.status).toBe(200);
    expect(f.comments.some((c: any) => c.followup === 1 && c.body === 'Any news?')).toBe(true);
    expect(f.request.followup_open).toBe(true);
    expect((await call(SAM, 'POST', `/api/requests/${request.ref}/actions/follow_up`, {})).status).toBe(429);
    const inbox = await call(MGR, 'GET', '/api/notifications');
    expect(inbox.items.some((n: any) => n.kind === 'follow_up' && n.ref === request.ref && n.action_needed === 1)).toBe(true);
    // An answer from the approver closes the follow-up.
    await call(MGR, 'POST', `/api/requests/${request.ref}/comments`, { body: 'Looking at it today.' });
    expect((await call(SAM, 'GET', `/api/requests/${request.ref}`)).request.followup_open).toBe(false);
  });
  it('lets admins set the quiet threshold (2–30 working days)', async () => {
    expect((await call(OWNER, 'PUT', '/api/admin/process', { stale_days: 1 })).status).toBe(400);
    const ok = await call(OWNER, 'PUT', '/api/admin/process', { stale_days: 7 });
    expect(ok.settings.find((x: any) => x.key === 'stale_days').value).toBe(7);
    await call(OWNER, 'PUT', '/api/admin/process', { stale_days: 5 });
  });
});

describe('quiet requests in the reminders job', () => {
  it('reminds whoever has a quiet request once, and lets the requester file an approved request into a project', async () => {
    const { env } = await import('cloudflare:workers');
    const { reminders } = await import('../src/cron');
    const { request } = await call(SAM, 'POST', '/api/requests', { type_id: 'copywriting', title: 'Quiet in the cron' });
    await call(SAM, 'PATCH', `/api/requests/${request.ref}`, {
      due_date: due(30),
      approver_email: MGR,
      brief: { objective: 'Check the quiet reminder.', audience: ['Workplaces'], copy_for: 'email', scope: 'new' },
    });
    await call(SAM, 'POST', `/api/requests/${request.ref}/actions/submit`, {});
    // Far enough back to be quiet on any date, holidays included (Christmas to New Year is closed).
    const old = new Date(Date.now() - 30 * 864e5).toISOString();
    const db = (env as any).DB;
    await db.prepare('UPDATE events SET created_at = ? WHERE request_id = ?').bind(old, request.id).run();
    await db.prepare('UPDATE requests SET submitted_at = ? WHERE id = ?').bind(old, request.id).run();
    const ctx = { waitUntil: (p: Promise<unknown>) => p, passThroughOnException() {} } as any;
    await reminders(env as any, ctx);
    await reminders(env as any, ctx);
    const quiet = await db
      .prepare("SELECT COUNT(*) AS n FROM notifications WHERE email = ? AND kind = 'quiet' AND request_id = ?")
      .bind(MGR, request.id)
      .first();
    expect(quiet.n).toBe(1);
    expect((await call(SAM, 'GET', `/api/requests/${request.ref}`)).request.quiet_days).toBeGreaterThanOrEqual(5);

    // Approved (so the brief is no longer the requester's to edit): they can still file it into their project.
    await call(MGR, 'POST', `/api/requests/${request.ref}/actions/approve`, {});
    const pj = (await call(SAM, 'POST', '/api/projects', { name: 'Filed later' })).project.ref;
    const moved = await call(SAM, 'PATCH', `/api/requests/${request.ref}`, { project: pj });
    expect(moved.request.project_ref).toBe(pj);
    expect((await call(SAM, 'PATCH', `/api/requests/${request.ref}`, { title: 'Renamed' })).status).toBe(403);
  });
});
