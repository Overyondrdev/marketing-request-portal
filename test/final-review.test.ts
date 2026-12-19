// Final review, the daily veto (README "Final review"): the window maths across weekends and daylight saving time, the
// state machine (manager approves → final review → approved at the window; veto; approve now; nobody named = today's
// flow), who may veto, the daily email only on days with requests, and Yondr Tasks only after the final approval.
// Fictional people only.
import { env, exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  closesFrom,
  closesLabel,
  digestDayAt,
  finalReviewConfig,
  nextWorkingDay,
  windowFor,
  zonedTime,
} from '../public/js/shared/final-review.js';
import { can, statusSql, storedStatus, virtualStatus } from '../public/js/shared/workflow.js';
import { closeWindows, sendDigests } from '../src/lib/final-review';
import { flushEmailQueue } from '../src/lib/email-queue';

/** The newest bell notification of a kind for a person on a request (plain updates are bell only: README "Emails"). */
async function bell(email: string, ref: string, kind?: string) {
  return E.DB.prepare(
    `SELECT n.kind, n.text FROM notifications n JOIN requests r ON r.id = n.request_id WHERE n.email = ? AND r.ref = ? ${kind ? 'AND n.kind = ?' : ''} ORDER BY n.id DESC LIMIT 1`,
  )
    .bind(email, ref, ...(kind ? [kind] : []))
    .first<{ kind: string; text: string }>();
}

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const E = env as unknown as Env;
const SAM = 'sam.requester@overyondr.com',
  MGR = 'morgan.manager@overyondr.com',
  DANA = 'dana.designer@overyondr.com',
  LEAD = 'lee.lead@overyondr.com',
  RILEY = 'riley.director@overyondr.com',
  OWNER = 'alex.owner@overyondr.com',
  OTHER = 'pat.other@overyondr.com';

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
const linkOf = (ref: string) =>
  E.DB.prepare('SELECT t.* FROM tasks_links t JOIN requests r ON r.id = t.request_id WHERE r.ref = ?').bind(ref).first<any>();
const setReviewers = (list: string[]) => call(OWNER, 'PUT', '/api/admin/process', { final_reviewers: list });

// Email goes to Resend's batch endpoint: capture it instead of sending.
const sent: any[] = [];
const realFetch = globalThis.fetch;
vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('https://api.resend.com/')) {
    sent.push(...JSON.parse(String(init?.body)));
    return Response.json({ data: [{ id: 'test' }] });
  }
  return realFetch(input, init);
});

beforeAll(async () => {
  for (const e of [SAM, MGR, DANA, LEAD, RILEY, OWNER, OTHER]) await call(e, 'GET', '/api/me');
  await call(OWNER, 'PUT', `/api/admin/people/${DANA}`, { role: 'marketing' });
  await call(OWNER, 'PUT', `/api/admin/people/${LEAD}`, { role: 'lead' });
  await call(OWNER, 'PUT', `/api/admin/people/${MGR}`, { is_approver: true });
  await call(OWNER, 'PUT', '/api/admin/types/presentation', { default_assignee: DANA });
});

async function submitted(title = 'District deck') {
  const { request } = await call(SAM, 'POST', '/api/requests', { type_id: 'presentation' });
  await call(SAM, 'PATCH', `/api/requests/${request.ref}`, {
    title,
    due_date: due(30),
    approver_email: MGR,
    brief: {
      objective: 'Help sales win districts.',
      audience: ['Schools (K-12)'],
      purpose: 'sales',
      starting_point: 'new',
      file_format: 'PowerPoint',
    },
  });
  expect((await act(SAM, request.ref, 'submit')).request.status).toBe('pending_approval');
  return request.ref as string;
}

// ------------------------------------------------------------------ the window maths (pure)
describe('the veto window', () => {
  const ny = finalReviewConfig({}); // the defaults: New York, 5 pm email, 9 am close
  const at = (iso: string) => new Date(iso);

  it('defaults to 5:00 pm New York for the email and 9:00 am the next working day for the close', () => {
    expect(ny).toMatchObject({ on: false, timezone: 'America/New_York', send_hour: 17, close_hour: 9 });
  });

  it('approved before the email: in today’s email, closes 9 am the next working day', () => {
    // Tue 15 Dec 2026, 10:00 EST (15:00Z)
    expect(windowFor(at('2026-12-15T15:00:00Z'), ny)).toEqual({ day: '2026-12-15', closes_at: '2026-12-16T14:00:00.000Z' });
  });

  it('approved after the email: in the next working day’s email', () => {
    // Tue 15 Dec 2026, 17:30 EST (22:30Z) → Wednesday's email, closes Thursday 9 am
    expect(windowFor(at('2026-12-15T22:30:00Z'), ny)).toEqual({ day: '2026-12-16', closes_at: '2026-12-17T14:00:00.000Z' });
  });

  it('weekends roll forward: Friday’s email closes Monday; Friday evening and Saturday go in Monday’s email', () => {
    expect(windowFor(at('2026-12-18T15:00:00Z'), ny)).toEqual({ day: '2026-12-18', closes_at: '2026-12-21T14:00:00.000Z' });
    expect(windowFor(at('2026-12-18T23:00:00Z'), ny)).toEqual({ day: '2026-12-21', closes_at: '2026-12-22T14:00:00.000Z' });
    expect(windowFor(at('2026-12-19T16:00:00Z'), ny)).toEqual({ day: '2026-12-21', closes_at: '2026-12-22T14:00:00.000Z' });
    expect(nextWorkingDay('2026-12-18')).toBe('2026-12-21');
  });

  it('daylight saving time: 9 am local on either side of the change', () => {
    // US clocks go forward Sun 14 Mar 2027: Friday's email (EST) closes Monday 9:00 EDT = 13:00Z.
    expect(windowFor(at('2027-03-12T15:00:00Z'), ny).closes_at).toBe('2027-03-15T13:00:00.000Z');
    // And back Sun 7 Nov 2027: Friday's email (EDT) closes Monday 9:00 EST = 14:00Z.
    expect(windowFor(at('2027-11-05T14:00:00Z'), ny).closes_at).toBe('2027-11-08T14:00:00.000Z');
    // Another zone: London, 9 am BST on 29 Mar 2027 is 08:00Z.
    expect(zonedTime('2027-03-29', 9, 'Europe/London').toISOString()).toBe('2027-03-29T08:00:00.000Z');
  });

  it('the daily email is due on working days from the send hour, local time, all year', () => {
    expect(digestDayAt(at('2026-12-15T22:00:00Z'), ny)).toBe('2026-12-15'); // 17:00 EST
    expect(digestDayAt(at('2026-12-15T21:59:00Z'), ny)).toBeNull(); // 16:59 EST
    expect(digestDayAt(at('2027-06-15T21:00:00Z'), ny)).toBe('2027-06-15'); // 17:00 EDT
    expect(digestDayAt(at('2026-12-19T23:00:00Z'), ny)).toBeNull(); // Saturday
  });

  it('says when it closes, plainly', () => {
    expect(closesFrom('2026-12-16T14:00:00.000Z', '2026-12-15', ny.timezone)).toBe('9:00 am tomorrow');
    expect(closesFrom('2026-12-21T14:00:00.000Z', '2026-12-18', ny.timezone)).toBe('9:00 am Monday');
    expect(closesLabel('2026-12-16T14:00:00.000Z', ny.timezone)).toBe('9:00 am EST, Wed, Dec 16');
  });
});

// ------------------------------------------------------------------ statuses and permissions (pure)
describe('statuses and who may veto', () => {
  const reviewer = { email: RILEY, role: 'requester', final_reviewer: true };
  const owner = { email: OWNER, role: 'admin', owner: true };
  const lead = { email: LEAD, role: 'lead' };
  const inReview = (extra = {}) => ({
    status: 'final_review',
    requester_email: SAM,
    approver_email: MGR,
    final_review_at: '2026-12-15T15:00:00Z',
    final_review_closes_at: new Date(Date.now() + 864e5).toISOString(),
    ...extra,
  });

  it('final_review and vetoed are stored as existing statuses, and read back', () => {
    expect(storedStatus('final_review')).toEqual({ status: 'pending_approval', final_review: 'review' });
    expect(storedStatus('vetoed')).toEqual({ status: 'rejected', final_review: 'vetoed' });
    expect(storedStatus('approved')).toEqual({ status: 'approved' });
    expect(virtualStatus({ status: 'pending_approval', final_review: 'review' })).toBe('final_review');
    expect(virtualStatus({ status: 'rejected', final_review: 'vetoed' })).toBe('vetoed');
    expect(virtualStatus({ status: 'pending_approval', final_review: null })).toBe('pending_approval');
    expect(virtualStatus({ status: 'approved', final_review: 'approved' })).toBe('approved');
    expect(statusSql('pending_approval')).toContain("<> 'review'");
  });

  it('only final reviewers and owners veto or approve now; never the requester, the manager or a lead', () => {
    for (const a of ['veto', 'approve_now']) {
      expect(can(reviewer, inReview(), a)).toBe(true);
      expect(can(owner, inReview(), a)).toBe(true);
      expect(can(lead, inReview(), a)).toBe(false);
      expect(can({ email: MGR, role: 'requester', is_approver: true }, inReview(), a)).toBe(false);
      expect(can({ email: SAM, role: 'requester' }, inReview(), a)).toBe(false);
      expect(can({ ...reviewer, email: SAM }, inReview(), a)).toBe(false); // their own request
      expect(can({ ...reviewer, active: false }, inReview(), a)).toBe(false);
    }
    // After the window, no veto.
    expect(can(reviewer, inReview({ final_review_closes_at: new Date(Date.now() - 1000).toISOString() }), 'veto')).toBe(false);
    // The manager can't approve again while it is in final review; the requester resubmits a vetoed one.
    expect(can({ email: MGR, role: 'requester', is_approver: true }, inReview(), 'approve')).toBe(false);
    expect(can({ email: SAM, role: 'requester' }, inReview({ status: 'vetoed' }), 'resubmit')).toBe(true);
  });
});

// ------------------------------------------------------------------ the flow, through the API
describe('the flow', () => {
  it('with nobody named, approval goes straight to marketing and Tasks, as today', async () => {
    const ref = await submitted('No final review');
    const d = await act(MGR, ref, 'approve');
    expect(d.request.status).toBe('approved');
    expect(d.final_review).toEqual({ on: false, timezone: 'America/New_York' });
    expect((await row(ref)).final_review).toBeNull();
    expect(await linkOf(ref)).toBeTruthy();
  });

  it('settings: owners and admins name final reviewers with the picker; bad values are refused; it is audited', async () => {
    expect((await call(LEAD, 'PUT', '/api/admin/process', { final_reviewers: [RILEY] })).status).toBe(403);
    expect((await setReviewers(['someone@example.com'])).status).toBe(400);
    expect((await call(OWNER, 'PUT', '/api/admin/process', { final_review_timezone: 'Mars/Base' })).status).toBe(400);
    expect((await call(OWNER, 'PUT', '/api/admin/process', { final_review_send_hour: 24 })).status).toBe(400);
    const d = await call(OWNER, 'PUT', '/api/admin/process', { final_reviewers: [RILEY.toUpperCase()], note: 'Owner’s request' });
    expect(d.settings.find((s: any) => s.key === 'final_reviewers').value).toEqual([RILEY]);
    expect(d.names[RILEY]).toBeTruthy();
    const audit = (await call(OWNER, 'GET', '/api/admin/people')).audit.find((a: any) => a.action === 'process_updated');
    expect(JSON.parse(audit.detail)).toEqual({ final_reviewers: [RILEY], note: 'Owner’s request' });
    // Everyone learns only whether it is on; the reviewer learns they are one.
    const me = await call(SAM, 'GET', '/api/me');
    expect(me.process.final_review_on).toBe(true);
    expect(me.process.final_reviewers).toBeUndefined();
    expect((await call(RILEY, 'GET', '/api/me')).me.final_reviewer).toBe(true);
  });

  it('manager approves → final review: the requester gets a calm note, nothing goes to marketing or Tasks yet', async () => {
    sent.length = 0;
    const ref = await submitted('Final review deck');
    const d = await act(MGR, ref, 'approve');
    expect(d.request.status).toBe('final_review');
    expect(d.request.status_label).toBe('Approved · in final review');
    expect(d.request.final_review_closes_label).toMatch(/^9:00 am E[SD]T, /);
    const r = await row(ref);
    expect(r).toMatchObject({ status: 'pending_approval', final_review: 'review', final_review_by: MGR, approved_at: null });
    expect(r.assignee_email).toBeNull();
    expect(await linkOf(ref)).toBeNull();
    // A calm note in the bell; not emailed any more (README "Emails").
    expect((await bell(SAM, ref, 'final_review'))?.text).toContain('Approved by your manager. Final review closes 9:00 am');
    await flushEmailQueue(E, { force: true });
    expect(sent.find((m) => m.to[0].includes(SAM))).toBeUndefined();
    // Not in the manager's approvals any more; in the reviewer's queue; the requester sees it, Pat doesn't.
    expect((await call(MGR, 'GET', '/api/requests?scope=approvals')).items.some((x: any) => x.ref === ref)).toBe(false);
    const q = await call(RILEY, 'GET', '/api/requests?scope=final_review');
    expect(q.items.map((x: any) => x.ref)).toContain(ref);
    expect((await call(SAM, 'GET', '/api/requests?scope=final_review')).status).toBe(403);
    expect((await call(OTHER, 'GET', `/api/requests/${ref}`)).status).toBe(404);
    expect((await call(RILEY, 'GET', '/api/me')).counts.final_review).toBeGreaterThan(0);
    expect((await call(RILEY, 'GET', `/api/requests/${ref}`)).me.actions).toEqual(expect.arrayContaining(['veto', 'approve_now']));
  });

  it('veto: only reviewers and owners, a reason required; the requester and manager are told, it is audited', async () => {
    const ref = await submitted('Vetoed deck');
    await act(MGR, ref, 'approve');
    sent.length = 0;
    expect((await act(SAM, ref, 'veto', { note: 'no' })).status).toBe(409);
    expect((await act(MGR, ref, 'veto', { note: 'no' })).status).toBe(409);
    expect((await act(LEAD, ref, 'veto', { note: 'no' })).status).toBe(409);
    expect((await act(RILEY, ref, 'veto', {})).status).toBe(400);
    const d = await act(RILEY, ref, 'veto', { note: 'We have this deck already.' });
    expect(d.request.status).toBe('vetoed');
    expect(d.request.veto_reason).toBe('We have this deck already.');
    expect(await row(ref)).toMatchObject({ status: 'rejected', final_review: 'vetoed', final_decided_by: RILEY });
    expect(await linkOf(ref)).toBeNull();
    // Told in the bell (decisions are bell only: README "Emails").
    expect((await bell(SAM, ref, 'vetoed'))?.text).toContain('vetoed this request in final review');
    expect((await bell(MGR, ref, 'vetoed_info'))?.text).toContain('vetoed a request you approved');
    const audit = (await call(OWNER, 'GET', '/api/admin/people')).audit;
    expect(audit.some((a: any) => a.action === 'request_vetoed' && a.target === ref && a.actor_email === RILEY)).toBe(true);
    // The requester revises and resubmits: back to the manager, as a normal approval.
    const s = await call(SAM, 'GET', `/api/requests/${ref}`);
    expect(s.me.can_edit).toBe(true);
    expect(s.me.actions).toContain('resubmit');
    expect((await act(SAM, ref, 'resubmit')).request.status).toBe('pending_approval');
    expect((await row(ref)).final_review).toBeNull();
    expect((await call(MGR, 'GET', '/api/requests?scope=approvals')).items.some((x: any) => x.ref === ref)).toBe(true);
    expect((await act(MGR, ref, 'approve')).request.status).toBe('final_review');
  });

  it('approve now: straight to marketing (routing and Tasks), and an owner can too', async () => {
    const ref = await submitted('Approved now');
    await act(MGR, ref, 'approve');
    const d = await act(RILEY, ref, 'approve_now');
    expect(d.request.status).toBe('approved');
    expect(await row(ref)).toMatchObject({ final_review: 'approved_now', final_decided_by: RILEY, assignee_email: DANA });
    const link = await linkOf(ref);
    expect(link).toBeTruthy();
    expect(link.approved_by).toBe(MGR); // the manager approved it; the final reviewer only let it through
    const ref2 = await submitted('Owner approves now');
    await act(MGR, ref2, 'approve');
    expect((await act(OWNER, ref2, 'approve_now')).request.status).toBe('approved');
  });

  it('the window closes: what wasn’t vetoed is approved, routed and sent to Tasks; a late veto is refused', async () => {
    const ref = await submitted('Closes at the window');
    await act(MGR, ref, 'approve');
    const { final_review_closes_at: closes } = await row(ref);
    // Not yet: nothing happens before the close.
    expect(await closeWindows(E, undefined, new Date(Date.parse(closes) - 60_000))).toBe(0);
    expect(await linkOf(ref)).toBeNull();
    // A veto after the close is refused, even before the hourly run.
    await E.DB.prepare('UPDATE requests SET final_review_closes_at = ? WHERE ref = ?')
      .bind(new Date(Date.now() - 1000).toISOString(), ref)
      .run();
    expect((await act(RILEY, ref, 'veto', { note: 'Too late' })).status).toBe(409);
    sent.length = 0;
    expect(await closeWindows(E, undefined, new Date())).toBeGreaterThanOrEqual(1);
    const r = await row(ref);
    expect(r).toMatchObject({ status: 'approved', final_review: 'approved', final_decided_by: 'system', assignee_email: DANA });
    expect(r.approved_at).toBeTruthy();
    expect(await linkOf(ref)).toBeTruthy();
    expect((await bell(SAM, ref, 'approved'))?.text).toContain('Final review is done');
    // Once only.
    expect(await closeWindows(E, undefined, new Date())).toBe(0);
  });

  it('existing approved requests are unaffected', async () => {
    const { results } = await E.DB.prepare("SELECT * FROM requests WHERE title = 'No final review'").all<any>();
    expect(results[0]).toMatchObject({ status: 'approved', final_review: null });
  });
});

// ------------------------------------------------------------------ the daily email
describe('the daily email', () => {
  it('goes once a day to each final reviewer, only on days with requests waiting, with Open and Veto links', async () => {
    // Clear what earlier tests left in final review.
    await E.DB.prepare("UPDATE requests SET final_review = NULL, status = 'cancelled' WHERE final_review = 'review'").run();
    const cfg = finalReviewConfig({ final_reviewers: [RILEY] });
    const { day, closes_at } = windowFor(new Date(), cfg);
    const sendAt = new Date(zonedTime(day, 17, cfg.timezone).getTime() + 5 * 60_000);
    // Nothing waiting: no email.
    expect(await sendDigests(E, undefined, cfg, sendAt)).toBe(0);

    const a = await submitted('Spring deck');
    const b = await submitted('Summer deck');
    await act(MGR, a, 'approve');
    await act(MGR, b, 'approve');
    expect((await row(a)).final_review_day).toBe(day);
    expect((await row(a)).final_review_closes_at).toBe(closes_at);
    // Before the send hour, or at the weekend: nothing.
    expect(await sendDigests(E, undefined, cfg, new Date(sendAt.getTime() - 3600_000))).toBe(0);
    sent.length = 0;
    expect(await sendDigests(E, undefined, cfg, sendAt)).toBe(1);
    const mail = sent.find((m) => m.to[0].includes(RILEY));
    expect(mail.subject).toMatch(
      /^2 marketing requests approved (today|by managers): veto by 9:00 am (tomorrow|Monday|Tuesday|Wednesday|Thursday|Friday)$/,
    );
    expect(mail.html).toContain(`/requests/${a}?veto=1`);
    expect(mail.html).toContain(`/requests/${b}`);
    expect(mail.html).toContain('Morgan Manager');
    expect(mail.text).toContain('Veto: https://');
    // Once a day.
    expect(await sendDigests(E, undefined, cfg, new Date(sendAt.getTime() + 3600_000))).toBe(0);
    // A reviewer's own request isn't in their email.
    const mine = finalReviewConfig({ final_reviewers: [SAM] });
    expect(await sendDigests(E, undefined, mine, sendAt)).toBe(0);
  });
});
