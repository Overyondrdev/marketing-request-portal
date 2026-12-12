// Approver by vertical (owner, 12 Dec 2026; README "Approver by vertical"): a Commercial or Entertainment request goes to
// that vertical's approver instead of the requester's manager; which vertical (the brief's audiences, else the
// requester's profile); the vertical approver's own request (their manager, or an owner); Education keeps its managers;
// final review still follows the approval; the media-release gate is unchanged; the setting (admins, audited, marks the
// approver). Fictional people only.
import { env, exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { processSettings, requestVertical, routeApprover, verticalPeople } from '../public/js/shared/workflow.js';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const E = env as unknown as Env;
const SAM = 'sam.requester@overyondr.com', // Commercial, reports to MGR
  ED = 'ed.educator@overyondr.com', // Education, reports to MGR
  MGR = 'morgan.manager@overyondr.com',
  CORA = 'cora.commercial@overyondr.com', // the Commercial approver, reports to VIC
  VIC = 'vic.president@overyondr.com',
  ELI = 'eli.entertainment@overyondr.com', // the Entertainment approver, no manager
  DANA = 'dana.designer@overyondr.com',
  LEE = 'lee.lead@overyondr.com',
  RILEY = 'riley.director@overyondr.com',
  OWNER = 'alex.owner@overyondr.com';

vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ data: [{ id: 't' }] }));

async function call(who: string, method: string, path: string, body?: unknown, file?: { type: string; data: Uint8Array }) {
  const res = await worker.fetch(
    new Request('https://requests.example' + path, {
      method,
      headers: {
        'x-dev-email': who,
        'x-requested-with': 'mrp',
        'content-type': file ? file.type : 'application/json',
        ...(file ? { 'content-length': String(file.data.byteLength) } : {}),
      },
      body: file ? file.data : body !== undefined ? JSON.stringify(body) : undefined,
    }),
  );
  return { status: res.status, ...((await res.json().catch(() => ({}))) as any) };
}
const due = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
const act = (who: string, ref: string, a: string, body: unknown = {}) => call(who, 'POST', `/api/requests/${ref}/actions/${a}`, body);
const row = (ref: string) => E.DB.prepare('SELECT * FROM requests WHERE ref = ?').bind(ref).first<any>();
const setApprovers = (v: Record<string, string>, who = OWNER) => call(who, 'PUT', '/api/admin/process', { vertical_approvers: v });

const DECK = (audience: string[]) => ({
  objective: 'Help the team win new accounts.',
  audience,
  purpose: 'sales',
  starting_point: 'new',
  file_format: 'PowerPoint',
});

/** A presentation request from `who` with these audiences, submitted. Returns its ref and the submit response. */
async function submit(who: string, audience: string[], extra: Record<string, unknown> = {}) {
  const { request } = await call(who, 'POST', '/api/requests', { type_id: 'presentation' });
  await call(who, 'PATCH', `/api/requests/${request.ref}`, { title: 'Pitch deck', due_date: due(30), brief: DECK(audience), ...extra });
  const s = await act(who, request.ref, 'submit');
  return { ref: request.ref as string, s };
}

beforeAll(async () => {
  for (const e of [SAM, ED, MGR, CORA, VIC, ELI, DANA, LEE, RILEY, OWNER]) await call(e, 'GET', '/api/me');
  await call(OWNER, 'PUT', `/api/admin/people/${DANA}`, { role: 'marketing' });
  await call(OWNER, 'PUT', `/api/admin/people/${LEE}`, { role: 'lead' });
  for (const e of [MGR, VIC]) await call(OWNER, 'PUT', `/api/admin/people/${e}`, { is_approver: true });
  await call(OWNER, 'PUT', `/api/admin/people/${SAM}`, { vertical: 'Commercial', manager_email: MGR });
  await call(OWNER, 'PUT', `/api/admin/people/${ED}`, { vertical: 'Education', manager_email: MGR });
  await call(OWNER, 'PUT', `/api/admin/people/${CORA}`, { vertical: 'Commercial', manager_email: VIC });
  await call(OWNER, 'PUT', `/api/admin/people/${ELI}`, { vertical: 'Entertainment' });
  await call(OWNER, 'PUT', '/api/admin/types/presentation', { default_assignee: DANA });
});

// ------------------------------------------------------------------ the rule (pure)
describe('which vertical a request belongs to, and who approves it', () => {
  const process = processSettings({ vertical_approvers: JSON.stringify({ Commercial: CORA, Entertainment: ELI }) });

  it('the brief’s audiences when they point to one vertical; otherwise the requester’s profile', () => {
    expect(requestVertical({ audience: ['Workplaces', 'Hospitality'] }, 'Education')).toEqual({ vertical: 'Commercial', source: 'brief' });
    expect(requestVertical({ audience: ['Productions (film & TV)', 'Music & live events'] }, 'Commercial')).toEqual({
      vertical: 'Entertainment',
      source: 'brief',
    });
    // Audiences of no vertical don't count; mixed or shared audiences don't decide: the profile does.
    expect(requestVertical({ audience: ['Investors', 'Schools (K-12)'] }, 'Commercial').vertical).toBe('Education');
    expect(requestVertical({ audience: ['Schools (K-12)', 'Workplaces'] }, 'Entertainment')).toEqual({
      vertical: 'Entertainment',
      source: 'profile',
    });
    expect(requestVertical({ audience: ['Music & live events'] }, 'Special Events')).toEqual({
      vertical: 'Special Events',
      source: 'profile',
    });
    expect(requestVertical({ audience: ['Investors'] }, 'commercial')).toEqual({ vertical: 'Commercial', source: 'profile' });
    expect(requestVertical({}, null)).toEqual({ vertical: null, source: null });
  });

  it('routing per vertical: Commercial and Entertainment to their approvers, Education to the manager', () => {
    const r = (brief: any, profileVertical: string, requester = SAM, manager: string | null = MGR) =>
      routeApprover({ requester, manager, brief, profileVertical, process, fallback: OWNER });
    expect(r({ audience: ['Workplaces'] }, 'Education')).toMatchObject({ approver: CORA, rule: 'vertical', vertical: 'Commercial' });
    expect(r({ audience: ['Comedy', 'Productions (film & TV)'] }, 'Commercial')).toMatchObject({ approver: ELI, rule: 'vertical' });
    expect(r({ audience: ['Schools (K-12)'] }, 'Commercial')).toMatchObject({ approver: MGR, rule: 'manager', vertical: 'Education' });
    expect(r({ audience: ['Events & weddings'] }, 'Commercial')).toMatchObject({ approver: MGR, rule: 'manager' });
    // Nobody named: everyone keeps their manager.
    expect(
      routeApprover({ requester: SAM, manager: MGR, brief: { audience: ['Workplaces'] }, process: processSettings({}) }),
    ).toMatchObject({
      approver: MGR,
      rule: 'manager',
    });
  });

  it('the vertical’s own approver: their manager approves, or an owner when they have none', () => {
    const r = (requester: string, manager: string | null) =>
      routeApprover({ requester, manager, brief: { audience: ['Workplaces'] }, profileVertical: 'Commercial', process, fallback: OWNER });
    expect(r(CORA, VIC)).toMatchObject({ approver: VIC, rule: 'manager' });
    expect(r(CORA, null)).toMatchObject({ approver: OWNER, rule: 'fallback' });
    expect(routeApprover({ requester: OWNER, manager: null, brief: { audience: ['Workplaces'] }, process, fallback: null })).toMatchObject({
      approver: CORA,
    });
  });

  it('the stored setting keeps Yondr’s verticals and email addresses only, in a fixed order', () => {
    expect(verticalPeople(JSON.stringify({ entertainment: ELI.toUpperCase(), Commercial: CORA, Sales: LEE, Education: 'nobody' }))).toEqual(
      {
        Entertainment: ELI,
        Commercial: CORA,
      },
    );
    expect(Object.keys(verticalPeople({ Entertainment: ELI, Commercial: CORA }))).toEqual(['Entertainment', 'Commercial']);
    expect(verticalPeople('not json')).toEqual({});
    expect(processSettings({}).vertical_approvers).toEqual({});
  });
});

// ------------------------------------------------------------------ the setting
describe('People & routing → Process → Approver by vertical', () => {
  it('admins and owners set it with directory people; leads see it; it is audited and marks the approvers', async () => {
    expect((await setApprovers({ Commercial: CORA }, LEE)).status).toBe(403);
    expect((await setApprovers({ Sales: CORA })).status).toBe(400);
    expect((await setApprovers({ Commercial: 'someone@example.com' })).status).toBe(400);
    const saved = await call(OWNER, 'PUT', '/api/admin/process', {
      vertical_approvers: { Commercial: CORA, Entertainment: ELI, Education: '' },
      note: 'Owner’s request',
    });
    expect(saved.status).toBe(200);
    const setting = saved.settings.find((x: any) => x.key === 'vertical_approvers');
    expect(setting).toMatchObject({ type: 'vertical_people', value: { Commercial: CORA, Entertainment: ELI }, updated_by: OWNER });
    expect(saved.names[CORA]).toBeTruthy();
    // Leads see it, can't change it.
    const seen = await call(LEE, 'GET', '/api/admin/process');
    expect(seen.can_edit).toBe(false);
    expect(seen.settings.find((x: any) => x.key === 'vertical_approvers').value).toEqual({ Commercial: CORA, Entertainment: ELI });
    // Marked as approvers, audited.
    for (const e of [CORA, ELI])
      expect((await E.DB.prepare('SELECT is_approver FROM users WHERE email = ?').bind(e).first<any>()).is_approver).toBe(1);
    const log = await E.DB.prepare(
      "SELECT * FROM audit WHERE action IN ('process_updated', 'person_updated') ORDER BY id DESC LIMIT 5",
    ).all<any>();
    const proc = log.results.find((a) => a.action === 'process_updated');
    expect(JSON.parse(proc.detail)).toEqual({ vertical_approvers: { Commercial: CORA, Entertainment: ELI }, note: 'Owner’s request' });
    expect(log.results.filter((a) => a.action === 'person_updated').map((a) => a.target)).toEqual(expect.arrayContaining([CORA, ELI]));
    // Everyone's /api/me carries it, so the brief can say who approves.
    expect((await call(SAM, 'GET', '/api/me')).process.vertical_approvers).toEqual({ Commercial: CORA, Entertainment: ELI });
  });
});

// ------------------------------------------------------------------ routing through the Worker
describe('submitting routes the approval', () => {
  it('a Commercial request goes to the Commercial approver, even with the manager on the draft', async () => {
    const { ref, s } = await submit(SAM, ['Workplaces'], { approver_email: MGR });
    expect(s.status).toBe(200);
    expect(s.request).toMatchObject({ status: 'pending_approval', approver_email: CORA });
    // The manager can't approve it now; the vertical approver can.
    expect([403, 404]).toContain((await act(MGR, ref, 'approve')).status);
    expect((await act(CORA, ref, 'approve')).request.status).toBe('approved');
    const ev = await E.DB.prepare("SELECT detail FROM events WHERE request_id = ? AND action = 'submit'")
      .bind((await row(ref)).id)
      .first<any>();
    expect(JSON.parse(ev.detail)).toMatchObject({ approver_rule: 'vertical', vertical: 'Commercial' });
  });

  it('an Entertainment request goes to the Entertainment approver', async () => {
    const { s } = await submit(SAM, ['Productions (film & TV)']);
    expect(s.request.approver_email).toBe(ELI);
  });

  it('Education keeps the manager (the brief’s Education audiences beat a Commercial profile)', async () => {
    const { s } = await submit(SAM, ['Schools (K-12)', 'Parents & families']);
    expect(s.request.approver_email).toBe(MGR);
    expect((await submit(ED, ['Investors'])).s.request.approver_email).toBe(MGR);
  });

  it('the brief versus the profile: an Education person’s Commercial brief goes to the Commercial approver; no clear audience uses the profile', async () => {
    expect((await submit(ED, ['Hospitality'])).s.request.approver_email).toBe(CORA);
    expect((await submit(SAM, ['Investors', 'Press & media'])).s.request.approver_email).toBe(CORA);
    expect((await submit(SAM, ['Schools (K-12)', 'Workplaces'])).s.request.approver_email).toBe(CORA);
  });

  it('a revised brief is routed again: Commercial → Education goes back to the manager on resubmit', async () => {
    const { ref, s } = await submit(SAM, ['Workplaces']);
    expect(s.request.approver_email).toBe(CORA);
    expect((await act(CORA, ref, 'reject', { note: 'This is really for schools.' })).request.status).toBe('rejected');
    await call(SAM, 'PATCH', `/api/requests/${ref}`, { brief: DECK(['Schools (K-12)']) });
    const again = await act(SAM, ref, 'resubmit');
    expect(again.request).toMatchObject({ status: 'pending_approval', approver_email: MGR });
  });

  it('the vertical approver’s own request: their manager approves, or an owner when they have none', async () => {
    expect((await submit(CORA, ['Workplaces'])).s.request.approver_email).toBe(VIC);
    const eli = await submit(ELI, ['Productions (film & TV)']);
    expect(eli.s.status).toBe(200);
    expect(eli.s.request.approver_email).toBe(OWNER);
    // Not the other vertical's approver: Eli's Commercial request goes to Cora.
    expect((await submit(ELI, ['Workplaces'])).s.request.approver_email).toBe(CORA);
  });

  it('a lead can still change the approver of a submitted request', async () => {
    const { ref } = await submit(SAM, ['Workplaces']);
    const moved = await call(LEE, 'PATCH', `/api/requests/${ref}`, { approver_email: MGR });
    expect(moved.request.approver_email).toBe(MGR);
  });
});

// ------------------------------------------------------------------ what follows the approval is unchanged
describe('final review and media releases are unaffected', () => {
  it('final review still follows the vertical approver’s approval', async () => {
    await call(OWNER, 'PUT', '/api/admin/process', { final_reviewers: [RILEY] });
    try {
      const { ref } = await submit(SAM, ['Hospitality']);
      const a = await act(CORA, ref, 'approve');
      expect(a.request.status).toBe('final_review');
      expect((await row(ref)).final_review_by).toBe(CORA);
      expect((await act(RILEY, ref, 'approve_now')).request.status).toBe('approved');
    } finally {
      await call(OWNER, 'PUT', '/api/admin/process', { final_reviewers: [] });
    }
  });

  it('the media-release gate still blocks a Commercial video until the release is there', async () => {
    const { request } = await call(SAM, 'POST', '/api/requests', { type_id: 'video' });
    await call(SAM, 'PATCH', `/api/requests/${request.ref}`, {
      title: 'Hotel lobby testimonial',
      due_date: due(30),
      brief: {
        objective: 'A short testimonial from a hotel manager.',
        audience: ['Hospitality'],
        video_kind: 'testimonial',
        length: '30-60 seconds',
        shoot_needed: 'yes',
        shoot_details: 'At the hotel, next month.',
        where_shown: ['Website'],
      },
    });
    const blocked = await act(SAM, request.ref, 'submit');
    expect(blocked.status).toBe(422);
    expect(blocked.errors.media_release).toBeTruthy();
    expect(blocked.errors.approver_email).toBeUndefined();
    const none = await call(SAM, 'PATCH', `/api/requests/${request.ref}/release`, {
      none: true,
      none_reason: 'Only the lobby, no people.',
    });
    expect(none.status).toBe(200);
    const ok = await act(SAM, request.ref, 'submit');
    expect(ok.request).toMatchObject({ status: 'pending_approval', approver_email: CORA });
  });
});

// ------------------------------------------------------------------ the Operations contact's audit note
describe('the Operations contact for media releases', () => {
  it('an admin sets it with a note, kept in the audit log', async () => {
    const OLIVE = 'olive.ops@overyondr.com';
    const set = await call(OWNER, 'PUT', '/api/admin/release-contact', { email: OLIVE, note: 'Owner’s request' });
    expect(set.ops_contact.email).toBe(OLIVE);
    const a = await E.DB.prepare("SELECT * FROM audit WHERE action = 'release_ops_contact' ORDER BY id DESC LIMIT 1").first<any>();
    expect(a).toMatchObject({ actor_email: OWNER, target: OLIVE });
    expect(JSON.parse(a.detail)).toEqual({ note: 'Owner’s request' });
  });
});
