// Who may approve, process settings, ownership of assigned work and deactivated people, through the Worker.
// The rules live in public/js/shared/workflow.js (test/shared.test.ts); these check the API enforces them.
import { env, exports } from 'cloudflare:workers';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;

// Fictional people, distinct from test/api.test.ts.
const REQ = 'rory.requester@overyondr.com',
  BOSS = 'bea.boss@overyondr.com', // marked as an approver
  PEER = 'pip.peer@overyondr.com', // not an approver
  MAKER = 'max.maker@overyondr.com', // marketing
  OTHER_MAKER = 'ola.maker@overyondr.com', // marketing
  LEAD = 'liv.lead@overyondr.com', // marketing lead (not an admin)
  OWNER = 'alex.owner@overyondr.com'; // owner (OWNER_EMAILS in vitest.config.ts) = admin

async function call(who: string, method: string, path: string, body?: unknown, raw?: BodyInit) {
  const res = await worker.fetch(
    new Request('https://requests.example' + path, {
      method,
      headers: {
        'x-dev-email': who,
        'x-requested-with': 'mrp',
        'content-type': raw ? 'image/png' : 'application/json',
        ...(raw ? { 'content-length': '3' } : {}),
      },
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    }),
  );
  const data: any = await res.json().catch(() => ({}));
  return { status: res.status, ...data };
}
// Email is on in tests (vitest.config.ts): answer Resend's endpoint here instead of sending anything.
const realFetch = globalThis.fetch;
vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('https://api.resend.com/')) return Response.json({ data: [{ id: 'test' }] });
  return realFetch(input as any, init);
});
const due = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
const act = (who: string, ref: string, action: string, body: unknown = {}) =>
  call(who, 'POST', `/api/requests/${ref}/actions/${action}`, body);
const setProcess = (body: Record<string, boolean>) => call(OWNER, 'PUT', '/api/admin/process', body);

const BRIEF = {
  objective: 'Help sales win districts.',
  audience: ['Schools (K-12)'],
  purpose: 'sales',
  starting_point: 'new',
  file_format: 'PowerPoint',
};

/** A presentation draft by `who`, ready to submit, with this approver. */
async function draft(who = REQ, approver: string | null = BOSS) {
  const { request } = await call(who, 'POST', '/api/requests', { type_id: 'presentation' });
  const p = await call(who, 'PATCH', `/api/requests/${request.ref}`, {
    title: 'District deck',
    due_date: due(30),
    brief: BRIEF,
    ...(approver ? { approver_email: approver } : {}),
  });
  expect(p.status).toBe(200);
  return request.ref as string;
}

/** Submitted and approved, assigned to `assignee` (or unassigned). */
async function approved(assignee: string | null = MAKER) {
  const ref = await draft();
  expect((await act(REQ, ref, 'submit')).request.status).toBe('pending_approval');
  expect((await act(BOSS, ref, 'approve')).request.status).toBe('approved');
  if (assignee) expect((await act(LEAD, ref, 'assign', { assignee })).request.assignee_email).toBe(assignee);
  return ref;
}

beforeAll(async () => {
  for (const e of [REQ, BOSS, PEER, MAKER, OTHER_MAKER, LEAD, OWNER]) await call(e, 'GET', '/api/me');
  await call(OWNER, 'PUT', `/api/admin/people/${BOSS}`, { is_approver: true });
  for (const e of [MAKER, OTHER_MAKER]) await call(OWNER, 'PUT', `/api/admin/people/${e}`, { role: 'marketing' });
  await call(OWNER, 'PUT', `/api/admin/people/${LEAD}`, { role: 'lead' });
  // No default owner for presentations here: work stays unassigned until assigned.
  await call(OWNER, 'PUT', '/api/admin/types/presentation', { default_assignee: null });
});
afterAll(async () => {
  await setProcess({ leads_skip_approval: true, complete_without_acceptance: true });
});

describe('approvers', () => {
  it('only people marked as approvers (or leads and admins) can be chosen', async () => {
    const ref = await draft(REQ, null);
    const bad = await call(REQ, 'PATCH', `/api/requests/${ref}`, { approver_email: PEER });
    expect(bad.status).toBe(400);
    expect(bad.errors.approver_email).toMatch(/isn’t set up to approve/);
    expect((await call(REQ, 'PATCH', `/api/requests/${ref}`, { approver_email: BOSS })).request.approver_email).toBe(BOSS);
    expect((await call(REQ, 'PATCH', `/api/requests/${ref}`, { approver_email: LEAD })).request.approver_email).toBe(LEAD);
    expect((await call(REQ, 'PATCH', `/api/requests/${ref}`, { approver_email: OWNER })).request.approver_email).toBe(OWNER);
  });

  it('prefills the manager as approver only if they may approve', async () => {
    await call(REQ, 'PATCH', '/api/me', { manager_email: PEER });
    expect((await call(REQ, 'POST', '/api/requests', { type_id: 'presentation' })).request.approver_email).toBe(null);
    // Once a manager is known, changing it is a suggestion a portal admin approves.
    expect((await call(REQ, 'PATCH', '/api/me', { manager_email: BOSS })).status).toBe(409);
    const sug = await call(REQ, 'POST', '/api/me/manager-suggestion', { manager_email: BOSS });
    expect(sug.status).toBe(201);
    expect(sug.profile.manager_suggestion.suggested_manager).toBe(BOSS);
    expect(sug.profile.manager_email.value).toBe(PEER);
    const list = await call(OWNER, 'GET', '/api/admin/manager-suggestions');
    const id = list.pending.find((x: any) => x.email === REQ).id;
    await call(OWNER, 'POST', `/api/admin/manager-suggestions/${id}`, { decision: 'approve' });
    expect((await call(REQ, 'POST', '/api/requests', { type_id: 'presentation' })).request.approver_email).toBe(BOSS);
  });

  it('keeps an in-flight request whose approver isn’t allowed: visible, not approvable by them, reassignable by a lead', async () => {
    const ref = await draft();
    await act(REQ, ref, 'submit');
    // As if chosen before approvers were enforced.
    await env.DB.prepare('UPDATE requests SET approver_email = ? WHERE ref = ?').bind(PEER, ref).run();
    const seen = await call(PEER, 'GET', `/api/requests/${ref}`);
    expect(seen.status).toBe(200);
    expect(seen.request.approver_ok).toBe(false);
    expect(seen.me.actions).not.toContain('approve');
    expect((await act(PEER, ref, 'approve')).status).toBe(409);
    // A resubmission is checked too.
    expect((await act(REQ, ref, 'cancel', { note: 'x' })).status).toBe(200);

    const ref2 = await draft();
    await act(REQ, ref2, 'submit');
    await env.DB.prepare('UPDATE requests SET approver_email = ? WHERE ref = ?').bind(PEER, ref2).run();
    // The requester can't move it on their own after submitting... a lead changes the approver, who is told.
    const changed = await call(LEAD, 'PATCH', `/api/requests/${ref2}`, { approver_email: BOSS });
    expect(changed.request.approver_email).toBe(BOSS);
    expect(changed.request.approver_ok).toBe(true);
    const inbox = await call(BOSS, 'GET', '/api/notifications');
    expect(inbox.items.some((n: any) => n.kind === 'approval_requested' && n.ref === ref2)).toBe(true);
    expect((await act(BOSS, ref2, 'approve')).request.status).toBe('approved');
  });

  it('refuses to submit to an approver who isn’t allowed', async () => {
    const ref = await draft();
    await env.DB.prepare('UPDATE requests SET approver_email = ? WHERE ref = ?').bind(PEER, ref).run();
    const r = await act(REQ, ref, 'submit');
    expect(r.status).toBe(422);
    expect(r.errors.approver_email).toMatch(/isn’t set up to approve/);
  });

  it('an approver whose flag is removed can no longer approve', async () => {
    const ref = await draft();
    await act(REQ, ref, 'submit');
    await call(OWNER, 'PUT', `/api/admin/people/${BOSS}`, { is_approver: false });
    expect((await act(BOSS, ref, 'approve')).status).toBe(409);
    await call(OWNER, 'PUT', `/api/admin/people/${BOSS}`, { is_approver: true });
    expect((await act(BOSS, ref, 'approve')).request.status).toBe('approved');
  });
});

describe('process settings', () => {
  it('leads see them, only admins change them, and changes are audited', async () => {
    const d = await call(LEAD, 'GET', '/api/admin/process');
    expect(d.status).toBe(200);
    expect(d.can_edit).toBe(false);
    expect(d.settings.map((s: any) => [s.key, s.value])).toEqual([
      ['leads_skip_approval', true],
      ['complete_without_acceptance', true],
      ['stale_days', 5],
      ['final_reviewers', []],
      ['final_review_timezone', 'America/New_York'],
      ['final_review_send_hour', 17],
      ['final_review_close_hour', 9],
      ['vertical_approvers', {}],
      ['second_approvers', {}],
      ['team_members_P', []],
      ['team_members_G', []],
      ['team_members_B', []],
      ['team_leads', {}],
      ['team_daily_hours', 6],
      ['print_portal_url', ''],
    ]);
    expect((await call(REQ, 'GET', '/api/admin/process')).status).toBe(403);
    expect((await call(LEAD, 'PUT', '/api/admin/process', { leads_skip_approval: false })).status).toBe(403);
    expect((await setProcess({ nonsense: true } as any)).status).toBe(400);
    expect((await setProcess({ leads_skip_approval: 'no' } as any)).status).toBe(400);
    const off = await setProcess({ leads_skip_approval: false });
    expect(off.settings.find((s: any) => s.key === 'leads_skip_approval')).toMatchObject({ value: false, updated_by: OWNER });
    expect((await call(REQ, 'GET', '/api/me')).process.leads_skip_approval).toBe(false);
    const people = await call(OWNER, 'GET', '/api/admin/people');
    expect(people.audit.some((a: any) => a.action === 'process_updated')).toBe(true);
    await setProcess({ leads_skip_approval: true });
  });

  it('leads skip approval on their own requests only while the setting is on', async () => {
    const quick = await draft(LEAD, null);
    expect((await act(LEAD, quick, 'submit')).request.status).toBe('approved');

    await setProcess({ leads_skip_approval: false });
    const ref = await draft(LEAD, null);
    const missing = await act(LEAD, ref, 'submit');
    expect(missing.status).toBe(422);
    expect(missing.errors.approver_email).toBeTruthy();
    await call(LEAD, 'PATCH', `/api/requests/${ref}`, { approver_email: BOSS });
    expect((await act(LEAD, ref, 'submit')).request.status).toBe('pending_approval');
    expect((await act(LEAD, ref, 'approve')).status).toBe(403); // never your own
    // Admins no longer approve their own either.
    const own = await draft(OWNER, BOSS);
    expect((await act(OWNER, own, 'submit')).request.status).toBe('pending_approval');
    expect((await act(OWNER, own, 'approve')).status).toBe(403);
    expect((await act(BOSS, own, 'approve')).request.status).toBe('approved');
    await setProcess({ leads_skip_approval: true });
  });

  it('“Mark delivered” without the requester accepting only while the setting is on', async () => {
    const ref = await approved(MAKER);
    await act(MAKER, ref, 'start', { estimated_date: due(10) });
    await setProcess({ complete_without_acceptance: false });
    expect((await call(MAKER, 'GET', `/api/requests/${ref}`)).me.actions).not.toContain('complete');
    expect((await act(MAKER, ref, 'complete')).status).toBe(409);
    expect((await act(LEAD, ref, 'complete')).status).toBe(409);
    await setProcess({ complete_without_acceptance: true });
    expect((await act(MAKER, ref, 'complete')).request.status).toBe('completed');
  });
});

describe('assigned work', () => {
  it('only the assignee or a lead starts it or sends it for review', async () => {
    const ref = await approved(MAKER);
    expect((await act(OTHER_MAKER, ref, 'start', { estimated_date: due(10) })).status).toBe(409);
    expect((await act(MAKER, ref, 'start', { estimated_date: due(10) })).request.status).toBe('in_progress');
    await call(MAKER, 'PUT', `/api/requests/${ref}/files?kind=deliverable&name=v1.png`, undefined, new Uint8Array([1, 2, 3]));
    expect((await act(OTHER_MAKER, ref, 'deliver', { note: 'v1' })).status).toBe(409);
    expect((await act(LEAD, ref, 'deliver', { note: 'v1' })).request.status).toBe('in_review');
  });

  it('anyone in marketing picks up unassigned work and becomes the assignee', async () => {
    const ref = await approved(null);
    const s = await act(OTHER_MAKER, ref, 'start', { estimated_date: due(10) });
    expect(s.request.status).toBe('in_progress');
    expect(s.request.assignee_email).toBe(OTHER_MAKER);
    expect((await act(MAKER, ref, 'deliver', { note: 'x' })).status).toBe(409);
  });
});

describe('deactivated people', () => {
  const GONE = 'gil.gone@overyondr.com';
  it('lose their roles and can’t act; their open work stays and can be reassigned', async () => {
    await call(GONE, 'GET', '/api/me');
    await call(OWNER, 'PUT', `/api/admin/people/${GONE}`, { role: 'marketing', is_approver: true });
    const pending = await draft(REQ, GONE);
    await act(REQ, pending, 'submit');
    const work = await approved(GONE);

    // A lead can't strip a marketing role by deactivating; an admin can.
    expect((await call(LEAD, 'PUT', `/api/admin/people/${GONE}`, { active: false })).status).toBe(403);
    const off = await call(OWNER, 'PUT', `/api/admin/people/${GONE}`, { active: false });
    expect(off.people.find((p: any) => p.email === GONE)).toMatchObject({ active: 0, role: 'requester', is_approver: 0 });
    expect(off.audit[0]).toMatchObject({ action: 'person_updated', target: GONE });

    const me = await call(GONE, 'GET', '/api/me');
    expect(me.me).toMatchObject({ active: false, role: 'requester', is_approver: false });
    expect(me.counts.approvals).toBe(0);
    // No longer sees or acts on what was waiting on them.
    expect((await call(GONE, 'GET', `/api/requests/${pending}`)).status).toBe(404);
    expect((await call(GONE, 'GET', `/api/requests/${work}`)).status).toBe(404);
    expect((await call(GONE, 'GET', '/api/requests?scope=approvals')).items).toEqual([]);
    expect((await call(GONE, 'GET', '/api/requests?scope=all')).status).toBe(403);
    expect((await act(GONE, pending, 'approve')).status).toBe(403);
    expect((await call(GONE, 'POST', '/api/requests', { type_id: 'presentation' })).status).toBe(403);
    expect((await call(GONE, 'PATCH', '/api/me', { tour_done: true })).status).toBe(200);
    // Can't be chosen or assigned again; nothing was deleted.
    expect((await call(REQ, 'PATCH', `/api/requests/${await draft(REQ, null)}`, { approver_email: GONE })).status).toBe(400);
    expect((await act(LEAD, work, 'assign', { assignee: GONE })).status).toBe(400);
    const stillThere = await call(LEAD, 'GET', `/api/requests/${pending}`);
    expect(stillThere.request).toMatchObject({ status: 'pending_approval', approver_email: GONE, approver_ok: false });

    // A lead moves their open items on.
    expect((await call(LEAD, 'PATCH', `/api/requests/${pending}`, { approver_email: BOSS })).request.approver_email).toBe(BOSS);
    expect((await act(LEAD, work, 'assign', { assignee: MAKER })).request.assignee_email).toBe(MAKER);
  });

  it('a deactivated default owner gets no new work: it goes to the queue', async () => {
    const GONE2 = 'gus.gone@overyondr.com';
    await call(GONE2, 'GET', '/api/me');
    await call(OWNER, 'PUT', `/api/admin/people/${GONE2}`, { role: 'marketing' });
    await call(OWNER, 'PUT', '/api/admin/types/presentation', { default_assignee: GONE2 });
    await call(OWNER, 'PUT', `/api/admin/people/${GONE2}`, { active: false });
    const ref = await draft();
    await act(REQ, ref, 'submit');
    const ap = await act(BOSS, ref, 'approve');
    expect(ap.request.assignee_email).toBe(null);
    expect((await call(OWNER, 'PUT', '/api/admin/types/presentation', { default_assignee: GONE2 })).status).toBe(400);
    await call(OWNER, 'PUT', '/api/admin/types/presentation', { default_assignee: null });
  });

  it('owners can’t be deactivated', async () => {
    expect((await call(LEAD, 'PUT', `/api/admin/people/${OWNER}`, { active: false })).status).toBe(400);
  });
});
