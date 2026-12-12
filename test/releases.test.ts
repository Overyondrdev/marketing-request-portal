// Media releases (README "Media releases"; owner, 11 Dec 2026): which work needs them, the submit block, the "no
// identifiable people" path, the verify gate on starting and delivering work and on the Yondr Tasks project, who sees
// the signed releases (and the audit of every view), the official forms and the Operations contact.
import { env, exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { TYPE_BY_ID, mediaReleaseNeeded, tipsFor } from '../public/js/shared/catalog.js';
import {
  can,
  canCheckReleases,
  canSeeReleases,
  nextAction,
  releaseBlocks,
  releaseStateOf,
  trackerOf,
  waitingOn,
} from '../public/js/shared/workflow.js';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const E = env as unknown as Env & { TASKS: Fetcher };
const SAM = 'sam.requester@overyondr.com',
  MGR = 'morgan.manager@overyondr.com',
  DANA = 'dana.designer@overyondr.com',
  CASEY = 'casey.copy@overyondr.com',
  LEE = 'lee.lead@overyondr.com',
  OWNER = 'alex.owner@overyondr.com',
  JO = 'jo.sales@overyondr.com',
  OLIVE = 'olive.ops@overyondr.com';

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
        cookie: `yondr_session=fake-${who}`,
      },
      body: file ? file.data : body !== undefined ? JSON.stringify(body) : undefined,
    }),
  );
  const ct = res.headers.get('content-type') || '';
  const data: any = ct.includes('json') ? await res.json().catch(() => ({})) : { body: await res.arrayBuffer() };
  return { status: res.status, headers: res.headers, ...data };
}
const pdf = (t = 'signed') => ({ type: 'application/pdf', data: new TextEncoder().encode(`%PDF-1.4 ${t}`) });
const due = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
const tasks = (path: string, method = 'POST') =>
  E.TASKS.fetch(new Request('https://tasks.test' + path, { method })).then((r) => r.json<any>());
const linkOf = (ref: string) =>
  E.DB.prepare('SELECT t.* FROM tasks_links t JOIN requests r ON r.id = t.request_id WHERE r.ref = ?').bind(ref).first<any>();

const VIDEO = {
  objective: 'A short testimonial from a principal for the website.',
  audience: ['Schools (K-12)'],
  video_kind: 'testimonial',
  length: '30-60 seconds',
  shoot_needed: 'yes',
  shoot_details: 'At the school, next month, the principal on camera.',
  where_shown: ['Website'],
};

async function draft(brief: Record<string, unknown> = VIDEO, type = 'video', who = SAM) {
  const { request } = await call(who, 'POST', '/api/requests', { type_id: type });
  await call(who, 'PATCH', `/api/requests/${request.ref}`, {
    title: 'Principal testimonial',
    due_date: due(30),
    approver_email: MGR,
    brief,
  });
  return request.ref as string;
}
const upload = (who: string, ref: string, name = 'release.pdf', file = pdf()) =>
  call(who, 'PUT', `/api/requests/${ref}/releases?name=${encodeURIComponent(name)}`, undefined, file);

async function submittedWithRelease() {
  const ref = await draft();
  expect((await upload(SAM, ref)).status).toBe(201);
  await call(SAM, 'PATCH', `/api/requests/${ref}/release`, { confirmed: true });
  const s = await call(SAM, 'POST', `/api/requests/${ref}/actions/submit`, {});
  expect(s.status).toBe(200);
  return ref;
}

beforeAll(async () => {
  for (const e of [SAM, MGR, DANA, CASEY, LEE, OWNER, JO, OLIVE]) await call(e, 'GET', '/api/me');
  await call(OWNER, 'PUT', `/api/admin/people/${DANA}`, { role: 'marketing' });
  await call(OWNER, 'PUT', `/api/admin/people/${CASEY}`, { role: 'marketing' });
  await call(OWNER, 'PUT', `/api/admin/people/${LEE}`, { role: 'lead' });
  await call(OWNER, 'PUT', `/api/admin/people/${MGR}`, { is_approver: true });
  await call(OWNER, 'PUT', '/api/admin/types/video', { default_assignee: DANA });
  await call(OWNER, 'PUT', '/api/admin/types/photography', { default_assignee: DANA });
});

describe('which work needs a media release (catalog MEDIA_RELEASE_RULES)', () => {
  const need = (t: string, a: any = {}) => mediaReleaseNeeded(TYPE_BY_ID[t], a).needed;
  it('video and photography always; other types only when their answers make new photos or video', () => {
    expect(need('video')).toBe(true);
    expect(need('photography')).toBe(true);
    expect(need('presentation')).toBe(false);
    expect(need('case_study', { formats: ['Web page'] })).toBe(false);
    expect(need('case_study', { formats: ['Video'] })).toBe(true);
    expect(need('case_study', { photos_available: 'No, we need a shoot' })).toBe(true);
    expect(need('event_support', { support_needed: ['Signage'] })).toBe(false);
    expect(need('event_support', { support_needed: ['Photography'] })).toBe(true);
    expect(need('social_media', { new_media: 'no' })).toBe(false);
    expect(need('social_media', { new_media: 'yes' })).toBe(true);
    // The question shows only when it applies: an ad that reuses creative never needs one.
    expect(need('paid_ads', { creative_ready: 'have', new_media: 'yes' })).toBe(false);
    expect(need('paid_ads', { creative_ready: 'new', new_media: 'yes' })).toBe(true);
    expect(need('webinar', { webinar_support: ['Recording and follow-up'], new_media: 'yes' })).toBe(true);
    expect(need('trade_show', { kit_items: ['Table throw'], new_media: 'yes' })).toBe(false);
    expect(need('other', { new_media: 'yes' })).toBe(true);
  });
  it('the state, and the gate on start, deliver and complete', () => {
    expect(releaseStateOf({ needed: false, files: 2 })).toBeNull();
    expect(releaseStateOf({ needed: true })).toBe('needed');
    expect(releaseStateOf({ needed: true, files: 1 })).toBe('needed'); // not confirmed yet
    expect(releaseStateOf({ needed: true, files: 1, confirmed: true })).toBe('uploaded');
    expect(releaseStateOf({ needed: true, files: 1, confirmed: true, review: 'verified' })).toBe('verified');
    expect(releaseStateOf({ needed: true, files: 1, confirmed: true, review: 'changes' })).toBe('changes');
    expect(releaseStateOf({ needed: true, none: true })).toBe('none');
    const dana = { email: DANA, role: 'marketing' };
    const req = { status: 'approved', assignee_email: DANA, release_required: 1, release_state: 'uploaded', requester_email: SAM };
    expect(releaseBlocks(req)).toBe(true);
    expect(can(dana, req, 'start')).toBe(false);
    expect(can(dana, { ...req, release_state: 'verified' }, 'start')).toBe(true);
    expect(can(dana, { ...req, release_state: 'none' }, 'start')).toBe(true);
    // In flight before the rule (release_required NULL): never blocks.
    expect(can(dana, { ...req, release_required: null }, 'start')).toBe(true);
    expect(can(dana, { ...req, status: 'in_progress' }, 'deliver')).toBe(false);
    expect(nextAction(dana, req)).toEqual({ label: 'Check the media release', kind: 'check_release' });
    expect(nextAction({ email: SAM, role: 'requester' }, { ...req, release_state: 'changes' })?.kind).toBe('release');
    // Nobody is told to "Start work" while it waits; the requester has the next move while their release is missing.
    expect(nextAction(dana, { ...req, release_state: 'changes' })).toBeNull();
    expect(waitingOn({ ...req, release_state: 'changes' })).toBe(SAM);
    expect(waitingOn(req)).toBe(DANA);
    expect(trackerOf(req, (e: string) => e, DANA).note).toMatch(/media release is being checked/);
  });
  it('who sees and checks the signed releases', () => {
    const req = { status: 'approved', requester_email: SAM, approver_email: MGR, assignee_email: DANA };
    expect(canSeeReleases({ email: SAM, role: 'requester' }, req)).toBe(true);
    expect(canSeeReleases({ email: MGR, role: 'requester' }, req)).toBe(true);
    expect(canSeeReleases({ email: DANA, role: 'marketing' }, req)).toBe(true);
    expect(canSeeReleases({ email: LEE, role: 'lead' }, req)).toBe(true);
    expect(canSeeReleases({ email: CASEY, role: 'marketing' }, req)).toBe(false); // the rest of the team
    expect(canSeeReleases({ email: JO, role: 'requester' }, req)).toBe(false); // followers, collaborators
    expect(canCheckReleases({ email: DANA, role: 'marketing' }, req)).toBe(true);
    expect(canCheckReleases({ email: LEE, role: 'lead' }, req)).toBe(true);
    expect(canCheckReleases({ email: MGR, role: 'requester' }, req)).toBe(false);
    expect(canCheckReleases({ email: CASEY, role: 'marketing' }, req)).toBe(false);
    expect(canCheckReleases({ email: LEE, role: 'lead' }, { ...req, requester_email: LEE })).toBe(false); // never their own
  });
  it('tips: the release tip on the details step, and "ask the Operations team" while there are no forms', () => {
    const t = (n: number) =>
      tipsFor({ type: TYPE_BY_ID.photography, step: 'details', answers: {}, releaseTemplates: n }, 5).map((x) => x.text);
    expect(t(0).some((x) => /media release/.test(x))).toBe(true);
    expect(t(0).some((x) => /Ask the Operations team for the current media release form/.test(x))).toBe(true);
    expect(t(2).some((x) => /Operations team/.test(x))).toBe(false);
    for (const x of t(0)) expect(x).not.toMatch(/marketing team for the current/);
  });
});

describe('the brief: submit needs a release, drafts don’t', () => {
  it('a draft saves without one; submitting is blocked until a release is uploaded and confirmed', async () => {
    const ref = await draft();
    const d = await call(SAM, 'GET', `/api/requests/${ref}`);
    expect(d.release).toMatchObject({ needed: true, state: 'needed', can_edit: true, why: 'Video or animation' });
    let s = await call(SAM, 'POST', `/api/requests/${ref}/actions/submit`, {});
    expect(s.status).toBe(422);
    expect(s.errors.media_release).toMatch(/Upload the signed media release/);
    expect((await upload(SAM, ref, 'notes.txt', { type: 'text/plain', data: new Uint8Array([1, 2]) })).status).toBe(415);
    const up = await upload(SAM, ref, 'Principal release.pdf');
    expect(up.status).toBe(201);
    expect(up.release.files).toHaveLength(1);
    s = await call(SAM, 'POST', `/api/requests/${ref}/actions/submit`, {});
    expect(s.errors.media_release).toMatch(/Confirm the releases are signed/);
    const c = await call(SAM, 'PATCH', `/api/requests/${ref}/release`, { confirmed: true });
    expect(c.release.state).toBe('uploaded');
    s = await call(SAM, 'POST', `/api/requests/${ref}/actions/submit`, {});
    expect(s.status).toBe(200);
    expect(s.request.status).toBe('pending_approval');
    expect(s.request.release_required).toBe(1);
    expect(s.release.blocks).toBe(true);
    // The release never shows up in the brief's files.
    expect(s.files).toHaveLength(0);
  });

  it('work that needs no release can’t take one', async () => {
    const ref = await draft({ objective: 'x', audience: ['Schools (K-12)'] }, 'presentation');
    expect((await upload(SAM, ref)).status).toBe(400);
  });

  it('“No identifiable people or private locations” needs a reason, then submits; the approver sees it flagged', async () => {
    const ref = await draft({ ...VIDEO, video_kind: 'animation', shoot_needed: undefined, shoot_details: undefined });
    expect((await call(SAM, 'PATCH', `/api/requests/${ref}/release`, { none: true, none_reason: '' })).status).toBe(400);
    const n = await call(SAM, 'PATCH', `/api/requests/${ref}/release`, { none: true, none_reason: 'A pure animation, no people.' });
    expect(n.release).toMatchObject({ state: 'none', none: true, none_reason: 'A pure animation, no people.' });
    const s = await call(SAM, 'POST', `/api/requests/${ref}/actions/submit`, {});
    expect(s.status).toBe(200);
    const seen = await call(MGR, 'GET', `/api/requests/${ref}`);
    expect(seen.release).toMatchObject({ none: true, state: 'none', blocks: false });
    // Approved: nothing waits, and the Tasks project is made straight away.
    await call(MGR, 'POST', `/api/requests/${ref}/actions/approve`, {});
    expect((await linkOf(ref)).state).toBe('created');
  });
});

describe('the verify gate', () => {
  it('approval holds the Tasks project; nobody starts or delivers until the release is verified', async () => {
    const ref = await submittedWithRelease();
    const ap = await call(MGR, 'POST', `/api/requests/${ref}/actions/approve`, {});
    expect(ap.request.status).toBe('approved');
    expect(ap.request.assignee_email).toBe(DANA);
    expect((await linkOf(ref)).state).toBe('held');
    expect((await call(SAM, 'GET', `/api/requests/${ref}/tasks`)).state).toBe('held');
    // Dana can't start: the Worker refuses, whatever the page shows.
    const st = await call(DANA, 'POST', `/api/requests/${ref}/actions/start`, { estimated_date: due(10) });
    expect(st.status).toBe(409);
    expect(st.code).toBe('release_not_verified');
    expect((await call(DANA, 'GET', `/api/requests/${ref}`)).me.actions).not.toContain('start');
    // Only a lead or admin, or the assignee, checks it; never the requester, the approver or the rest of the team.
    for (const who of [SAM, MGR, CASEY])
      expect((await call(who, 'POST', `/api/requests/${ref}/release/check`, { decision: 'verified' })).status).toBe(403);
    const v = await call(DANA, 'POST', `/api/requests/${ref}/release/check`, { decision: 'verified', note: 'Right form, signed.' });
    expect(v.status).toBe(200);
    expect(v.release).toMatchObject({ state: 'verified', blocks: false, review: { decision: 'verified', by: DANA } });
    // The held project is created now, with only "Media release: Verified ✓" from the release.
    const link = await linkOf(ref);
    expect(link.state).toBe('created');
    const pr = (await tasks('/__test/state', 'GET')).projects.find((p: any) => p.link === link.link_id);
    expect(pr.body.media_release).toBe('verified');
    expect(pr.body.brief).toContainEqual({ label: 'Media release', value: 'Verified ✓' });
    expect(JSON.stringify(pr.body)).not.toMatch(/release\.pdf|\/api\/releases\//);
    expect((await call(DANA, 'POST', `/api/requests/${ref}/actions/start`, { estimated_date: due(10) })).request.status).toBe(
      'in_progress',
    );
    // Someone else appears after all: a new release needs a new check before the work is delivered.
    await upload(SAM, ref, 'Second person.pdf');
    const again = await call(SAM, 'GET', `/api/requests/${ref}`);
    expect(again.release.state).toBe('uploaded');
    await call(DANA, 'PUT', `/api/requests/${ref}/files?kind=deliverable&name=cut.mp4`, undefined, {
      type: 'video/mp4',
      data: new Uint8Array([1]),
    });
    expect((await call(DANA, 'POST', `/api/requests/${ref}/actions/deliver`, { note: 'v1' })).status).toBe(409);
    await call(LEE, 'POST', `/api/requests/${ref}/release/check`, { decision: 'verified' });
    expect((await call(DANA, 'POST', `/api/requests/${ref}/actions/deliver`, { note: 'v1' })).request.status).toBe('in_review');
  });

  it('“Needs a different release” goes back to the requester as a to-do, with the note', async () => {
    const ref = await submittedWithRelease();
    await call(MGR, 'POST', `/api/requests/${ref}/actions/approve`, {});
    expect((await call(LEE, 'POST', `/api/requests/${ref}/release/check`, { decision: 'changes' })).status).toBe(400); // needs a note
    const c = await call(LEE, 'POST', `/api/requests/${ref}/release/check`, {
      decision: 'changes',
      note: 'Students appear: we need the parent release for each.',
    });
    expect(c.release.state).toBe('changes');
    expect(c.release.blocks).toBe(true);
    const inbox = await call(SAM, 'GET', '/api/notifications');
    const n = inbox.items.find((x: any) => x.kind === 'release_changes' && x.ref === ref);
    expect(n.action_needed).toBe(1);
    const sam = await call(SAM, 'GET', `/api/requests/${ref}`);
    expect(sam.release.review).toMatchObject({ decision: 'changes', note: 'Students appear: we need the parent release for each.' });
    expect((await call(DANA, 'POST', `/api/requests/${ref}/actions/start`, { estimated_date: due(10) })).status).toBe(409);
    // The requester adds the right one: it's waiting for a check again, and the assignee is told.
    const up = await upload(SAM, ref, 'Parent releases.pdf');
    expect(up.release.state).toBe('uploaded');
    expect(up.release.review).toBeNull();
    const dana = await call(DANA, 'GET', '/api/notifications');
    expect(dana.items.some((x: any) => x.kind === 'release_uploaded' && x.ref === ref)).toBe(true);
  });

  it('requests in flight before the rule get a gentle prompt and are never blocked', async () => {
    const ref = await draft({ ...VIDEO });
    // As the migration leaves an in-flight request: approved and assigned, "needed", release_required NULL.
    await E.DB.prepare(
      "UPDATE requests SET status = 'approved', submitted_at = ?, approved_at = ?, assignee_email = ?, release_state = 'needed', release_required = NULL WHERE ref = ?",
    )
      .bind(new Date().toISOString(), new Date().toISOString(), DANA, ref)
      .run();
    const d = await call(DANA, 'GET', `/api/requests/${ref}`);
    expect(d.release).toMatchObject({ state: 'needed', legacy: true, blocks: false });
    expect(d.me.actions).toContain('start');
    expect((await call(DANA, 'POST', `/api/requests/${ref}/actions/start`, { estimated_date: due(5) })).request.status).toBe('in_progress');
    const q = await call(LEE, 'GET', '/api/admin/releases');
    expect(q.items.find((x: any) => x.ref === ref)).toMatchObject({ release_state: 'needed', legacy: true });
    expect((await call(SAM, 'GET', '/api/admin/releases')).status).toBe(403);
  });
});

describe('privacy: who sees the signed releases, and the audit', () => {
  it('requester, approver, assignee and leads open them; followers and the rest of the team never see them', async () => {
    const ref = await submittedWithRelease();
    await call(MGR, 'POST', `/api/requests/${ref}/actions/approve`, {});
    await call(SAM, 'POST', `/api/requests/${ref}/watchers`, { email: JO });
    const id = (await call(SAM, 'GET', `/api/requests/${ref}`)).release.files[0].id;
    for (const who of [SAM, MGR, DANA, LEE]) {
      const r = await call(who, 'GET', `/api/releases/${id}?inline=1`);
      expect(r.status).toBe(200);
      expect(r.headers.get('cache-control')).toBe('private, no-store');
    }
    for (const who of [JO, CASEY]) {
      const d = await call(who, 'GET', `/api/requests/${ref}`);
      expect(d.status).toBe(200);
      expect(d.release.files).toBeNull();
      expect(d.release.can_see).toBe(false);
      expect((await call(who, 'GET', `/api/releases/${id}`)).status).toBe(404);
    }
    // Never in the duplicate check (only the brief's files are).
    const sha = (await E.DB.prepare('SELECT sha256 FROM media_releases WHERE id = ?').bind(id).first<any>()).sha256;
    expect(sha).toBeNull();
    const log = await E.DB.prepare('SELECT email, action FROM release_access WHERE release_id = ? ORDER BY id').bind(id).all<any>();
    expect(log.results.map((x) => `${x.action}:${x.email}`)).toEqual([
      `upload:${SAM}`,
      `view:${SAM}`,
      `view:${MGR}`,
      `view:${DANA}`,
      `view:${LEE}`,
    ]);
    // Removing one deletes the stored file too, and is audited.
    expect((await call(CASEY, 'DELETE', `/api/releases/${id}`)).status).toBe(404);
    const rm = await call(SAM, 'DELETE', `/api/releases/${id}`);
    expect(rm.release.files).toHaveLength(0);
    const key = (await E.DB.prepare('SELECT r2_key FROM media_releases WHERE id = ?').bind(id).first<any>()).r2_key;
    expect(await E.FILES.head(key)).toBeNull();
  });
});

describe('the official forms and the Operations contact', () => {
  it('admins add forms; staff download active ones; until there are any, requesters ask the Operations contact', async () => {
    const empty = await call(SAM, 'GET', '/api/release-templates');
    expect(empty).toMatchObject({ templates: [], ops_contact: null, can_manage: false });
    expect((await call(SAM, 'POST', '/api/release-templates/ask', {})).status).toBe(409); // no contact set: text only
    expect((await call(LEE, 'PUT', '/api/admin/release-contact', { email: OLIVE })).status).toBe(403);
    const set = await call(OWNER, 'PUT', '/api/admin/release-contact', { email: OLIVE });
    expect(set.ops_contact.email).toBe(OLIVE);
    const ref = await draft();
    const ask = await call(SAM, 'POST', '/api/release-templates/ask', { ref });
    expect(ask.status).toBe(200);
    const inbox = await call(OLIVE, 'GET', '/api/notifications');
    expect(inbox.items.find((x: any) => x.kind === 'release_form_asked')).toMatchObject({ action_needed: 1 });
    expect((await call(SAM, 'POST', '/api/release-templates/ask', { ref })).status).toBe(429); // once a day

    expect((await call(LEE, 'PUT', '/api/release-templates?title=Adult%20release&name=a.pdf', undefined, pdf('form'))).status).toBe(403);
    expect(
      (
        await call(OWNER, 'PUT', '/api/release-templates?title=Adult%20release&name=a.png', undefined, {
          type: 'image/png',
          data: new Uint8Array([1]),
        })
      ).status,
    ).toBe(415);
    const add = await call(
      OWNER,
      'PUT',
      '/api/release-templates?title=Adult%20release&note=For%20adults&name=adult.pdf',
      undefined,
      pdf('form'),
    );
    expect(add.templates).toHaveLength(1);
    const t = add.templates[0];
    const dl = await call(SAM, 'GET', `/api/release-templates/${t.id}`);
    expect(dl.status).toBe(200);
    expect(dl.headers.get('content-disposition')).toMatch(/^attachment/);
    // Chosen on the brief; switched off, it's no longer offered (or downloadable for requesters), and can't be chosen.
    expect((await call(SAM, 'PATCH', `/api/requests/${ref}/release`, { templates: [t.id] })).release.templates).toEqual([t.id]);
    await call(OWNER, 'PATCH', `/api/release-templates/${t.id}`, { active: false });
    expect((await call(SAM, 'GET', '/api/release-templates')).templates).toHaveLength(0);
    expect((await call(SAM, 'GET', `/api/release-templates/${t.id}`)).status).toBe(404);
    expect((await call(OWNER, 'GET', '/api/release-templates')).templates).toHaveLength(1);
    expect((await call(SAM, 'PATCH', `/api/requests/${ref}/release`, { templates: [t.id] })).status).toBe(400);
  });
});
