// Approval choices: "No approval needed", a final reviewer's own approval skipping final review, "Approvals go
// straight to work", and the second approval by vertical (README "No approval needed", "Second approval", "Final
// review"): the pure rules, who may set them, the audit, and the submit and approve flows. Fictional people only.
import { env, exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_PROCESS, routeApprover, secondApprover, skipsApproval } from '../public/js/shared/workflow.js';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const E = env as unknown as Env;
const SAM = 'sam.requester@overyondr.com',
  NOAH = 'noah.leader@overyondr.com',
  MGR = 'morgan.manager@overyondr.com',
  RILEY = 'riley.director@overyondr.com',
  LEAD = 'lee.lead@overyondr.com',
  DANA = 'dana.designer@overyondr.com',
  OWNER = 'alex.owner@overyondr.com';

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
const due = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
const act = (who: string, ref: string, a: string, body: unknown = {}) => call(who, 'POST', `/api/requests/${ref}/actions/${a}`, body);
const row = (ref: string) => E.DB.prepare('SELECT * FROM requests WHERE ref = ?').bind(ref).first<any>();
const user = (email: string) => E.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<any>();
const lastEvent = async (ref: string, action: string) => {
  const e = await E.DB.prepare(
    'SELECT e.* FROM events e JOIN requests r ON r.id = e.request_id WHERE r.ref = ? AND e.action = ? ORDER BY e.id DESC LIMIT 1',
  )
    .bind(ref, action)
    .first<any>();
  return e ? { ...e, detail: JSON.parse(e.detail || '{}') } : null;
};

async function draft(who: string, title: string, approver?: string) {
  const { request } = await call(who, 'POST', '/api/requests', { type_id: 'presentation' });
  await call(who, 'PATCH', `/api/requests/${request.ref}`, {
    title,
    due_date: due(30),
    ...(approver ? { approver_email: approver } : {}),
    brief: {
      objective: 'Help sales win districts.',
      audience: ['Schools (K-12)'],
      purpose: 'sales',
      starting_point: 'new',
      file_format: 'PowerPoint',
    },
  });
  return request.ref as string;
}

beforeAll(async () => {
  for (const e of [SAM, NOAH, MGR, RILEY, LEAD, DANA, OWNER]) await call(e, 'GET', '/api/me');
  await call(OWNER, 'PUT', `/api/admin/people/${DANA}`, { role: 'marketing' });
  await call(OWNER, 'PUT', `/api/admin/people/${LEAD}`, { role: 'lead' });
  await call(OWNER, 'PUT', `/api/admin/people/${MGR}`, { is_approver: true });
  await call(OWNER, 'PUT', `/api/admin/people/${RILEY}`, { is_approver: true });
  await call(OWNER, 'PUT', '/api/admin/types/presentation', { default_assignee: DANA });
});

describe('the rules (pure)', () => {
  it('skipsApproval: marked people skip, whatever their role; never when deactivated', () => {
    expect(skipsApproval({ role: 'requester', no_approval: true }, DEFAULT_PROCESS)).toBe(true);
    expect(skipsApproval({ role: 'requester', no_approval: true }, { ...DEFAULT_PROCESS, leads_skip_approval: false })).toBe(true);
    expect(skipsApproval({ role: 'requester', no_approval: false }, DEFAULT_PROCESS)).toBe(false);
    expect(skipsApproval({ role: 'requester' }, DEFAULT_PROCESS)).toBe(false);
    expect(skipsApproval({ role: 'requester', no_approval: true, active: false }, DEFAULT_PROCESS)).toBe(false);
    // Leads unchanged.
    expect(skipsApproval({ role: 'lead' }, DEFAULT_PROCESS)).toBe(true);
    expect(skipsApproval({ role: 'lead' }, { ...DEFAULT_PROCESS, leads_skip_approval: false })).toBe(false);
  });

  it('routeApprover: no approver at all for a marked person, even with a manager or a vertical approver', () => {
    const process = { vertical_approvers: { Commercial: 'cora.commercial@overyondr.com' } };
    expect(routeApprover({ requester: SAM, manager: MGR, profileVertical: 'Commercial', process, noApproval: true })).toEqual({
      approver: null,
      rule: 'not_needed',
      vertical: 'Commercial',
      source: 'profile',
    });
    expect(routeApprover({ requester: SAM, manager: MGR, profileVertical: 'Education', process })).toMatchObject({
      approver: MGR,
      rule: 'manager',
    });
  });
});

describe('People & routing → No approval needed', () => {
  it('admins set it, leads can’t; it is audited and shows on the person', async () => {
    expect((await call(LEAD, 'PUT', `/api/admin/people/${NOAH}`, { no_approval: true })).status).toBe(403);
    expect((await user(NOAH)).no_approval).toBe(0);
    const d = await call(OWNER, 'PUT', `/api/admin/people/${NOAH}`, { no_approval: true });
    expect(d.people.find((p: any) => p.email === NOAH).no_approval).toBe(1);
    const a = d.audit.find((x: any) => x.action === 'person_updated' && x.target === NOAH);
    expect(JSON.parse(a.detail)).toEqual({ no_approval: 1 });
    expect((await call(NOAH, 'GET', '/api/me')).me.no_approval).toBe(true);
    // Saving the same value again records nothing new.
    const before = (await call(OWNER, 'GET', '/api/admin/people')).audit.length;
    await call(OWNER, 'PUT', `/api/admin/people/${NOAH}`, { no_approval: true });
    expect((await call(OWNER, 'GET', '/api/admin/people')).audit.length).toBe(before);
    // A lead may still edit the person's other fields with the flag unchanged.
    expect((await call(LEAD, 'PUT', `/api/admin/people/${NOAH}`, { no_approval: true, title: 'Head of things' })).status).toBe(200);
  });

  it('a marked person’s request goes straight to the marketing queue, recorded as such', async () => {
    const ref = await draft(NOAH, 'Leader deck');
    const d = await act(NOAH, ref, 'submit');
    expect(d.request.status).toBe('approved');
    expect(await row(ref)).toMatchObject({ status: 'approved', assignee_email: DANA, approver_email: null, final_review: null });
    expect((await lastEvent(ref, 'submit'))?.detail.auto_approved).toBe('no_approval');
  });

  it('everyone else still needs approval', async () => {
    const ref = await draft(SAM, 'Requester deck', MGR);
    expect((await act(SAM, ref, 'submit')).request.status).toBe('pending_approval');
  });

  it('final review doesn’t apply to a marked person’s request', async () => {
    await call(OWNER, 'PUT', '/api/admin/process', { final_reviewers: [RILEY] });
    const ref = await draft(NOAH, 'Leader deck, final review on');
    expect((await act(NOAH, ref, 'submit')).request.status).toBe('approved');
    await call(OWNER, 'PUT', '/api/admin/process', { final_reviewers: [] });
  });

  it('deactivating clears it; reactivating doesn’t bring it back', async () => {
    await call(OWNER, 'PUT', `/api/admin/people/${NOAH}`, { active: false });
    expect((await user(NOAH)).no_approval).toBe(0);
    await call(OWNER, 'PUT', `/api/admin/people/${NOAH}`, { active: true });
    expect((await call(NOAH, 'GET', '/api/me')).me.no_approval).toBe(false);
    const ref = await draft(NOAH, 'Back again', MGR);
    expect((await act(NOAH, ref, 'submit')).request.status).toBe('pending_approval');
  });
});

describe('a final reviewer’s own approval skips final review', () => {
  beforeAll(async () => {
    await call(OWNER, 'PUT', '/api/admin/process', { final_reviewers: [RILEY] });
  });

  it('approved by a final reviewer: approved straight away, routed, not in final review', async () => {
    const ref = await draft(SAM, 'Approved by the reviewer', RILEY);
    expect((await act(SAM, ref, 'submit')).request.status).toBe('pending_approval');
    const d = await act(RILEY, ref, 'approve');
    expect(d.request.status).toBe('approved');
    const r = await row(ref);
    expect(r).toMatchObject({ status: 'approved', final_review: null, assignee_email: DANA });
    expect(r.approved_at).toBeTruthy();
    expect((await lastEvent(ref, 'approve'))?.detail.final_review_skipped).toBe('approver_is_final_reviewer');
    expect((await call(RILEY, 'GET', '/api/requests?scope=final_review')).items.some((x: any) => x.ref === ref)).toBe(false);
  });

  it('approved by a manager who isn’t a final reviewer: final review, as before', async () => {
    const ref = await draft(SAM, 'Approved by the manager', MGR);
    await act(SAM, ref, 'submit');
    expect((await act(MGR, ref, 'approve')).request.status).toBe('final_review');
  });

  it('a lead approving on a final reviewer’s behalf: final review, as before', async () => {
    const ref = await draft(SAM, 'Lead on the reviewer’s behalf', RILEY);
    await act(SAM, ref, 'submit');
    expect((await act(LEAD, ref, 'approve')).request.status).toBe('final_review');
  });
});

describe('second approval (Process → Second approver by vertical)', () => {
  const PRIYA = 'priya.private@overyondr.com',
    PAT = 'pat.events@overyondr.com',
    ARI = 'ari.entertainment@overyondr.com';

  beforeAll(async () => {
    for (const e of [PRIYA, PAT, ARI]) await call(e, 'GET', '/api/me');
    await call(OWNER, 'PUT', '/api/admin/process', { final_reviewers: [RILEY] });
    await call(OWNER, 'PUT', `/api/admin/people/${PRIYA}`, { is_approver: true, vertical: 'Special Events', manager_email: ARI });
    await call(OWNER, 'PUT', `/api/admin/people/${PAT}`, { vertical: 'Special Events', manager_email: PRIYA });
  });

  it('the rule (pure): the requester’s own vertical; never the requester or the first approver', () => {
    const process = { second_approvers: { 'Special Events': ARI } };
    expect(secondApprover({ requester: PAT, approver: PRIYA, profileVertical: 'Special Events', process })).toBe(ARI);
    expect(secondApprover({ requester: PAT, approver: PRIYA, profileVertical: 'Education', process })).toBeNull();
    expect(secondApprover({ requester: PRIYA, approver: ARI, profileVertical: 'Special Events', process })).toBeNull();
    expect(secondApprover({ requester: ARI, approver: MGR, profileVertical: 'Special Events', process })).toBeNull();
    expect(secondApprover({ requester: PAT, approver: PRIYA, profileVertical: 'Special Events', process: {} })).toBeNull();
  });

  it('admins set it in Process (leads can’t); audited; the second approver is marked as an approver', async () => {
    expect((await call(LEAD, 'PUT', '/api/admin/process', { second_approvers: { 'Special Events': ARI } })).status).toBe(403);
    const d = await call(OWNER, 'PUT', '/api/admin/process', { second_approvers: { 'special events': ARI }, note: 'Owner’s request' });
    expect(d.settings.find((s: any) => s.key === 'second_approvers').value).toEqual({ 'Special Events': ARI });
    expect((await user(ARI)).is_approver).toBe(1);
    const audit = (await call(OWNER, 'GET', '/api/admin/people')).audit;
    expect(audit.some((a: any) => a.action === 'process_updated' && JSON.parse(a.detail).second_approvers)).toBe(true);
    expect(
      audit.some(
        (a: any) => a.action === 'person_updated' && a.target === ARI && JSON.parse(a.detail).reason === 'Second approver by vertical',
      ),
    ).toBe(true);
  });

  it('first approval hands it to the second approver; the second approval goes on to final review', async () => {
    const ref = await draft(PAT, 'Private event flyer');
    expect((await act(PAT, ref, 'submit')).request.status).toBe('pending_approval');
    expect(await row(ref)).toMatchObject({ approver_email: PRIYA, second_approver_email: ARI, first_approved_at: null });
    const one = await act(PRIYA, ref, 'approve');
    expect(one.request.status).toBe('pending_approval');
    expect(await row(ref)).toMatchObject({ approver_email: ARI, first_approver_email: PRIYA, first_approved_by: PRIYA });
    expect((await lastEvent(ref, 'approve'))?.detail).toMatchObject({ step: 1, second_approver: ARI });
    // Priya still sees it; it is in Ari's approvals, not hers; she can't approve it again.
    expect((await call(PRIYA, 'GET', `/api/requests/${ref}`)).status).toBe(200);
    expect((await call(ARI, 'GET', '/api/requests?scope=approvals')).items.some((x: any) => x.ref === ref)).toBe(true);
    expect((await call(PRIYA, 'GET', '/api/requests?scope=approvals')).items.some((x: any) => x.ref === ref)).toBe(false);
    expect((await act(PRIYA, ref, 'approve')).status).toBe(409);
    const two = await act(ARI, ref, 'approve');
    expect(two.request.status).toBe('final_review');
    expect((await lastEvent(ref, 'approve'))?.detail.step).toBe(2);
  });

  it('declined at the second step and resubmitted: back to the first approver, two steps again', async () => {
    const ref = await draft(PAT, 'Private event deck');
    await act(PAT, ref, 'submit');
    await act(PRIYA, ref, 'approve');
    expect((await act(ARI, ref, 'reject', { note: 'Not this quarter.' })).request.status).toBe('rejected');
    expect((await act(PAT, ref, 'resubmit')).request.status).toBe('pending_approval');
    expect(await row(ref)).toMatchObject({
      approver_email: PRIYA,
      second_approver_email: ARI,
      first_approver_email: null,
      first_approved_at: null,
    });
  });

  it('the first approver’s own request (their manager is the second approver): one step', async () => {
    const ref = await draft(PRIYA, 'Priya’s own deck');
    await act(PRIYA, ref, 'submit');
    expect(await row(ref)).toMatchObject({ approver_email: ARI, second_approver_email: null });
    expect((await act(ARI, ref, 'approve')).request.status).toBe('final_review');
  });

  it('“Approvals go straight to work”: admins set it; the second approver’s approval then skips final review', async () => {
    expect((await call(LEAD, 'PUT', `/api/admin/people/${ARI}`, { skip_final_review: true })).status).toBe(403);
    const d = await call(OWNER, 'PUT', `/api/admin/people/${ARI}`, { skip_final_review: true });
    expect(d.people.find((p: any) => p.email === ARI).skip_final_review).toBe(1);
    expect(JSON.parse(d.audit.find((a: any) => a.action === 'person_updated' && a.target === ARI).detail)).toEqual({
      skip_final_review: 1,
    });
    const ref = await draft(PAT, 'Straight to work');
    await act(PAT, ref, 'submit');
    await act(PRIYA, ref, 'approve');
    expect((await act(ARI, ref, 'approve')).request.status).toBe('approved');
    expect(await row(ref)).toMatchObject({ final_review: null, assignee_email: DANA });
    expect((await lastEvent(ref, 'approve'))?.detail.final_review_skipped).toBe('approver_skips_final_review');
    // The first approver's approval alone never skips it: it still needs Ari.
    expect((await row(ref)).first_approved_by).toBe(PRIYA);
  });

  it('as a vertical approver too: an Entertainment request they approve goes straight to work', async () => {
    await call(OWNER, 'PUT', '/api/admin/process', { vertical_approvers: { Entertainment: ARI } });
    await call(OWNER, 'PUT', `/api/admin/people/${SAM}`, { vertical: 'Entertainment' });
    const ref = await draft(SAM, 'Show night poster');
    await act(SAM, ref, 'submit');
    expect((await row(ref)).approver_email).toBe(ARI);
    expect((await act(ARI, ref, 'approve')).request.status).toBe('approved');
    await call(OWNER, 'PUT', '/api/admin/process', { vertical_approvers: {} });
    await call(OWNER, 'PUT', `/api/admin/people/${SAM}`, { vertical: '' });
  });
});
