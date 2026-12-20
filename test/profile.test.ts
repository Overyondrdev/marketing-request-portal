// Round 4: requester profiles (directory first), the snapshot on submit, collaborative projects, upload purposes, the
// double opt-in draft delete and the three groups — through the real Worker.
import { exports, env } from 'cloudflare:workers';
import { describe, expect, it, beforeAll, vi } from 'vitest';
import { canView, canViewProject, canFileRequest, stageTag, groupOf } from '../public/js/shared/workflow.js';
import { audiencesFor } from '../public/js/shared/catalog.js';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const SAM = 'sam.requester@overyondr.com',
  MGR = 'morgan.manager@overyondr.com',
  DANA = 'dana.designer@overyondr.com',
  OWNER = 'alex.owner@overyondr.com',
  JO = 'jo.sales@overyondr.com',
  KAI = 'kai.partnerships@overyondr.com',
  RILEY = 'riley.director@overyondr.com';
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
const realFetch = globalThis.fetch;
vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) =>
  String(input instanceof Request ? input.url : input).startsWith('https://api.resend.com/')
    ? Response.json({ data: [{ id: 'test' }] })
    : realFetch(input as any, init),
);
const due = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);

beforeAll(async () => {
  // The people directory (yondr-auth's KV): Sam and Jo are in it with the optional columns; Kai isn't.
  await (env as any).DIRECTORY.put(
    'directory:v1',
    JSON.stringify({
      people: [
        {
          email: SAM,
          name: 'Sam Requester',
          title: 'Account Executive',
          team: 'Sales',
          manager: MGR,
          vertical: 'Education',
          region: 'West',
        },
        { email: JO, name: 'Jo Sales', title: 'Sales Manager', team: 'Sales', manager: MGR, vertical: 'Commercial', region: 'Northeast' },
        { email: MGR, name: 'Morgan Manager', title: 'VP Sales', team: 'Sales' },
      ],
    }),
  );
  for (const e of [SAM, MGR, DANA, OWNER, JO, KAI, RILEY]) await call(e, 'GET', '/api/me');
  await call(OWNER, 'PUT', `/api/admin/people/${DANA}`, { role: 'marketing' });
  await call(OWNER, 'PUT', `/api/admin/people/${MGR}`, { is_approver: true });
  await call(OWNER, 'PUT', `/api/admin/people/${RILEY}`, { is_approver: true });
});

describe('requester profile', () => {
  it('takes what the directory has, read-only, and asks once to confirm', async () => {
    const { profile } = await call(SAM, 'GET', '/api/me');
    expect(profile.vertical).toMatchObject({ value: 'Education', source: 'directory' });
    // Department: pre-filled from the directory's team, still the person's to change.
    expect(profile.department).toMatchObject({ value: 'Sales', source: 'directory' });
    expect(profile.region).toEqual({ value: 'West', source: 'directory' });
    expect(profile.manager_email).toEqual({ value: MGR, source: 'directory' });
    expect(profile.needs_region).toBe(true);
    expect(profile.missing).toEqual([]);
    expect(profile.needs_confirm).toBe(true);
    // The vertical isn't the person's to set: a vertical sent by an (older) page is ignored.
    const d = await call(SAM, 'PATCH', '/api/me', { vertical: 'Commercial', profile_confirmed: true });
    expect(d.profile.vertical.value).toBe('Education');
    expect(d.profile.needs_confirm).toBe(false);
  });
  it('asks for what the directory doesn’t have, never guesses it, and validates the department', async () => {
    const { profile } = await call(KAI, 'GET', '/api/me');
    // Nothing known: Inside Team (none of the four verticals), and the department is asked.
    expect(profile.vertical).toMatchObject({ value: 'Inside Team', source: 'directory', via: 'default' });
    expect(profile.department).toEqual({ value: '', source: '' });
    expect(profile.missing).toEqual(expect.arrayContaining(['title', 'department', 'manager_email']));
    expect((await call(KAI, 'PATCH', '/api/me', { department: 'Pets' })).status).toBe(400);
    const d = await call(KAI, 'PATCH', '/api/me', {
      title: 'Partnerships Manager',
      vertical: '',
      department: 'Partnerships',
      manager_email: RILEY,
      profile_confirmed: true,
    });
    expect(d.profile.department).toEqual({ value: 'Partnerships', source: 'you' });
    expect(d.profile.needs_region).toBe(false);
    expect(d.profile.missing).toEqual([]);
  });
  it('snapshots who asked at submit, and the manager approves without being asked who', async () => {
    const { request } = await call(SAM, 'POST', '/api/requests', { type_id: 'copywriting', title: 'Snapshot check' });
    expect(request.approver_email).toBe(MGR);
    await call(SAM, 'PATCH', `/api/requests/${request.ref}`, {
      due_date: due(20),
      brief: { objective: 'Invite district leaders to the webinar.', audience: ['Schools (K-12)'], copy_for: 'email', scope: 'new' },
    });
    const s = await call(SAM, 'POST', `/api/requests/${request.ref}/actions/submit`, {});
    expect(s.request.status).toBe('pending_approval');
    expect(s.request).toMatchObject({
      approver_email: MGR,
      requester_name: 'Sam Requester',
      requester_title: 'Account Executive',
      requester_vertical: 'Education',
      requester_department: 'Sales',
      requester_region: 'West',
      requester_manager: MGR,
    });
  });
  it('orders audiences by vertical (unknown vertical: all of them)', () => {
    expect(audiencesFor('Education').own).toContain('Schools (K-12)');
    expect(audiencesFor('Education').rest).not.toContain('Schools (K-12)');
    expect(audiencesFor('').own).toEqual([]);
    expect(audiencesFor('').rest.length).toBeGreaterThan(10);
  });
});

describe('collaborative projects', () => {
  let pj = '';
  let samReq = '';
  it('the owner invites; members see every request, add their own and comment; others get 404', async () => {
    pj = (await call(SAM, 'POST', '/api/projects', { name: 'District webinar series' })).project.ref;
    const { request } = await call(SAM, 'POST', '/api/requests', { type_id: 'copywriting', title: 'Webinar invite', project: pj });
    samReq = request.ref;
    await call(SAM, 'PATCH', `/api/requests/${samReq}`, {
      due_date: due(20),
      brief: { objective: 'Invite district leaders to the webinar.', audience: ['Schools (K-12)'], copy_for: 'email', scope: 'new' },
    });
    await call(SAM, 'POST', `/api/requests/${samReq}/actions/submit`, {});
    // Not a member yet: the project and its requests don't exist for Jo.
    expect((await call(JO, 'GET', `/api/projects/${pj}`)).status).toBe(404);
    expect((await call(JO, 'GET', `/api/requests/${samReq}`)).status).toBe(404);
    // Only the owner invites.
    expect((await call(KAI, 'POST', `/api/projects/${pj}/members`, { email: JO })).status).toBe(404);
    const inv = await call(SAM, 'POST', `/api/projects/${pj}/members`, { email: JO });
    expect(inv.members.map((m: any) => m.email)).toEqual([JO]);
    expect((await call(SAM, 'POST', `/api/projects/${pj}/members`, { email: 'someone@example.com' })).status).toBe(400);
    const inbox = await call(JO, 'GET', '/api/notifications');
    expect(inbox.items.some((n: any) => n.kind === 'project_invite' && n.link === `/projects/${pj}`)).toBe(true);
    // Jo sees it all, adds a request, comments; can't accept or approve Sam's.
    const page = await call(JO, 'GET', `/api/projects/${pj}`);
    expect(page.status).toBe(200);
    expect(page.me).toMatchObject({ member: true, can_add: true, can_manage: false });
    expect(page.requests.map((r: any) => r.ref)).toContain(samReq);
    const seen = await call(JO, 'GET', `/api/requests/${samReq}`);
    expect(seen.status).toBe(200);
    expect(seen.me.actions).not.toContain('accept');
    expect(seen.me.actions).not.toContain('approve');
    expect(seen.me.can_edit).toBe(false);
    expect((await call(JO, 'POST', `/api/requests/${samReq}/comments`, { body: 'I can share the district list.' })).status).toBeLessThan(
      300,
    );
    const mine = await call(JO, 'POST', '/api/requests', { type_id: 'copywriting', title: 'Follow-up email', project: pj });
    expect(mine.status).toBe(201);
    expect(mine.request.project_ref).toBe(pj);
    // Following includes other people's requests in projects they belong to.
    expect((await call(JO, 'GET', '/api/requests?scope=watching')).items.map((r: any) => r.ref)).toContain(samReq);
    // Marketing sees it; a non-member still doesn't.
    expect((await call(DANA, 'GET', `/api/projects/${pj}`)).status).toBe(200);
    expect((await call(KAI, 'GET', `/api/requests/${samReq}`)).status).toBe(404);
  });
  it('the owner removes people; a member can leave; then it is gone for them', async () => {
    expect((await call(JO, 'DELETE', `/api/projects/${pj}/members?email=${encodeURIComponent(SAM)}`)).status).toBe(403);
    await call(SAM, 'POST', `/api/projects/${pj}/members`, { email: KAI });
    expect((await call(KAI, 'DELETE', `/api/projects/${pj}/members?email=${encodeURIComponent(KAI)}`)).left).toBe(true);
    const out = await call(SAM, 'DELETE', `/api/projects/${pj}/members?email=${encodeURIComponent(JO)}`);
    expect(out.members).toEqual([]);
    expect((await call(JO, 'GET', `/api/projects/${pj}`)).status).toBe(404);
    expect((await call(JO, 'GET', `/api/requests/${samReq}`)).status).toBe(404);
  });
  it('rules: members view and file; outsiders don’t', () => {
    const jo = { email: JO, role: 'requester' };
    const p = { owner_email: SAM };
    expect(canViewProject(jo, p, true)).toBe(true);
    expect(canViewProject(jo, p, false)).toBe(false);
    expect(canFileRequest(jo, { status: 'draft', requester_email: JO }, p, true)).toBe(true);
    expect(canFileRequest(jo, { status: 'draft', requester_email: SAM }, p, true)).toBe(false);
    expect(canView(jo, { status: 'in_progress', requester_email: SAM }, false, true)).toBe(true);
    expect(canView(jo, { status: 'draft', requester_email: SAM }, false, true)).toBe(false);
  });
});

describe('files, drafts and groups', () => {
  it('keeps why each file is here', async () => {
    const { request } = await call(SAM, 'POST', '/api/requests', { type_id: 'collateral', title: 'Purpose check' });
    const res = await worker.fetch(
      new Request(
        `https://requests.example/api/requests/${request.ref}/files?kind=reference&name=old.pdf&purpose=reference&note=Tone%20only`,
        {
          method: 'PUT',
          headers: { 'x-dev-email': SAM, 'x-requested-with': 'mrp', 'content-type': 'application/pdf', 'content-length': '4' },
          body: new Uint8Array([37, 80, 68, 70]),
        },
      ),
    );
    const d = (await res.json()) as any;
    expect(res.status).toBe(201);
    const f = d.files[0];
    expect(f).toMatchObject({ purpose: 'reference', purpose_note: 'Tone only' });
    expect((await call(SAM, 'PATCH', `/api/files/${f.id}`, { purpose: 'bogus' })).status).toBe(400);
    expect((await call(JO, 'PATCH', `/api/files/${f.id}`, { purpose: 'use' })).status).toBe(404);
    const u = await call(SAM, 'PATCH', `/api/files/${f.id}`, { purpose: 'use', note: 'Put it on the cover' });
    expect(u.files[0]).toMatchObject({ purpose: 'use', purpose_note: 'Put it on the cover' });
  });
  it('deletes a draft only with the double opt-in', async () => {
    const { request } = await call(SAM, 'POST', '/api/requests', { type_id: 'copywriting', title: 'Delete me' });
    expect((await call(SAM, 'DELETE', `/api/requests/${request.ref}`)).status).toBe(400);
    expect((await call(SAM, 'DELETE', `/api/requests/${request.ref}?confirm=delete`)).status).toBe(200);
    expect((await call(SAM, 'GET', `/api/requests/${request.ref}`)).status).toBe(404);
  });
  it('groups and tags requests the way people think of them', () => {
    const me = { email: SAM, role: 'requester' };
    expect(groupOf({ status: 'draft' })).toBe('drafts');
    expect(groupOf({ status: 'on_hold' })).toBe('progress');
    expect(groupOf({ status: 'cancelled' })).toBe('delivered');
    expect(stageTag(me, { status: 'pending_approval', requester_email: SAM }).tag).toBe('Awaiting approval');
    expect(stageTag(me, { status: 'approved', requester_email: SAM }).tag).toBe('Queued');
    expect(stageTag(me, { status: 'in_review', requester_email: SAM }).tag).toBe('Ready for your review');
    expect(stageTag(me, { status: 'needs_info', requester_email: SAM }).tag).toBe('Question for you');
    expect(stageTag(me, { status: 'in_progress', requester_email: SAM, overdue: true }).flag).toBe('Overdue');
    expect(stageTag(me, { status: 'in_progress', requester_email: SAM, quiet_days: 6 }).flag).toBe('No update for 6 days');
  });
});

// Owner, 20 Dec 2026: "my profile access should be through my profile picture in the bottom of the nav". The picture
// at the foot of the sidebar links to Your profile, which shows Email settings in place; old links still get there.
describe('the profile picture opens Your profile with Email settings', () => {
  const file = async (path: string) => {
    const res = await worker.fetch(new Request('https://requests.example' + path, { headers: { 'x-dev-email': SAM } }));
    expect(res.status, path).toBe(200);
    return res.text();
  };
  it('links the picture to /profile and no longer turns it into a menu', async () => {
    const app = await file('/js/app.js');
    expect(app).toMatch(/me: \{[^}]*href: '\/profile' \}/);
    expect(app).not.toContain('data-me-menu');
    expect(app).not.toMatch(/closest\?\.\('\.y-sb \.y-sb-me'\)/);
    expect(await file('/')).not.toContain('data-me-menu');
  });
  it('shows Email settings in place on Your profile, and sends /settings#email there', async () => {
    const profile = await file('/js/views/profile.js');
    expect(profile).toContain('emailSettingsHtml(store.me)');
    const ui = await file('/js/lib/email-settings-ui.js');
    for (const name of ['asks_mode', 'mentions_mode', 'other_mode']) expect(ui).toContain(`'${name}'`);
    for (const name of ['roundup_hour', 'roundup_day', 'roundup_workdays']) expect(ui).toContain(`name="${name}"`);
    expect(ui).toContain('id="email"');
    expect(await file('/js/app.js')).toContain(
      "if (path === '/settings' && location.hash === '#email') return navigate('/profile#email', { replace: true });",
    );
    // The page itself still loads at the old address (the redirect happens in the browser: a #hash never reaches us).
    expect(await file('/settings')).toContain('<main id="main"');
  });
});
