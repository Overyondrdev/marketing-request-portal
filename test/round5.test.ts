// Round 5 of the requester flow: "Something else" answers, old briefs moved to the new layout, regions pre-selected
// from the profile, tips, source files gone, manager suggestions an admin approves, and the duplicate-upload check.
import { exports } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import {
  TYPE_BY_ID,
  FLOW_STEPS,
  BASE_FIELDS,
  visibleFields,
  validateBrief,
  fieldError,
  migrateBrief,
  regionsFor,
  tipsFor,
  TIPS,
} from '../public/js/shared/catalog.js';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const REQ = 'rhea.requester@overyondr.com',
  BOSS = 'bo.boss@overyondr.com',
  NEWBOSS = 'nia.newboss@overyondr.com',
  STRANGER = 'stu.stranger@overyondr.com',
  OWNER = 'alex.owner@overyondr.com'; // owner (OWNER_EMAILS in vitest.config.ts) = admin

async function call(who: string, method: string, path: string, body?: unknown, raw?: Uint8Array) {
  const res = await worker.fetch(
    new Request('https://requests.example' + path, {
      method,
      headers: {
        'x-dev-email': who,
        'x-requested-with': 'mrp',
        'content-type': raw ? 'image/png' : 'application/json',
        ...(raw ? { 'content-length': String(raw.length) } : {}),
      },
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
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
const hex = async (b: Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map((x) => x.toString(16).padStart(2, '0')).join('');

describe('the brief, round 5', () => {
  it('asks Examples before Timing', () => {
    expect(FLOW_STEPS.map((s: any) => s.id)).toEqual(['goal', 'details', 'message', 'references', 'timing', 'summary']);
  });

  it('asks what "Something else" is, and only then, and needs an answer', () => {
    const t = TYPE_BY_ID.graphic_design;
    const ids = (a: any) => visibleFields(t, a).map((f: any) => f.id);
    expect(ids({})).not.toContain('graphic_kind_other');
    expect(ids({ graphic_kind: 'other' })).toContain('graphic_kind_other');
    expect(ids({ where_used: ['Website', 'Other'] })).toContain('where_used_other');
    expect(ids({ region: ['Other'] })).toContain('region_other');
    const errs = validateBrief(t, { objective: 'x', audience: ['Workplaces'], graphic_kind: 'other', where_used: ['Website'] });
    expect(errs.graphic_kind_other).toBeTruthy();
    // Every "Something else" question sits right after its question, in the same step.
    for (const type of Object.values(TYPE_BY_ID) as any[]) {
      const all = [...BASE_FIELDS, ...type.fields];
      for (const [i, f] of all.entries()) if (f.otherOf) expect(all[i - 1].id).toBe(f.otherOf);
    }
  });

  it('offers delivery formats only, and older briefs with a source file still validate and move over', () => {
    const t = TYPE_BY_ID.graphic_design;
    const ft = t.fields.find((f: any) => f.id === 'file_types')!;
    expect(JSON.stringify(ft.options)).not.toMatch(/source|figma|indesign|psd/i);
    expect(t.deliverables).not.toMatch(/source/i);
    expect(fieldError(ft, ['PNG', 'Editable source (Figma, Canva…)'])).toBe('');
    const { brief, changed } = migrateBrief(t, {
      must_include: 'Our logo',
      content: 'Three stats from the report',
      inspiration: ['https://example.com/a'],
      reference_links: ['https://example.com/b'],
      file_types: ['Editable source (Figma, Canva…)'],
    });
    expect(changed).toBe(true);
    expect(brief).toEqual({
      must_include: 'Our logo\n\nThree stats from the report',
      reference_links: ['https://example.com/b', 'https://example.com/a'],
    });
    expect(migrateBrief(t, { must_include: 'x' }).changed).toBe(false);
  });

  it('pre-selects regions only for a region it recognises', () => {
    expect(regionsFor('')).toEqual([]);
    expect(regionsFor('Narnia')).toEqual([]);
    expect(regionsFor('UK & Ireland')).toEqual(['United Kingdom & Ireland']);
    expect(regionsFor('West')).toEqual(['United States']);
    expect(regionsFor('Western Europe')).toEqual(['Europe']);
  });

  it('changes tips with the type, vertical, step and answers, without numbers or claims', () => {
    const t = TYPE_BY_ID.graphic_design;
    const a = tipsFor({ type: t, step: 'details', answers: { where_used: ['Social'] } });
    expect(a[0].text).toMatch(/platforms/);
    const b = tipsFor({ type: t, step: 'details', answers: { where_used: ['Social'], sizes: '1080x1080' } });
    expect(b.map((x: any) => x.text).join()).not.toMatch(/platforms/);
    expect(
      tipsFor({ type: t, step: 'goal', answers: {}, vertical: 'Education' })
        .map((x: any) => x.text)
        .join(),
    ).toMatch(/schools/);
    for (const tip of TIPS) expect(tip.text).not.toMatch(/\d|%/);
  });
});

describe('manager suggestions', () => {
  it('a requester suggests; only an admin decides; declining keeps the manager', async () => {
    await call(OWNER, 'PUT', `/api/admin/people/${BOSS}`, { is_approver: true });
    await call(OWNER, 'PUT', `/api/admin/people/${NEWBOSS}`, { is_approver: true });
    expect((await call(REQ, 'PATCH', '/api/me', { manager_email: BOSS })).profile.manager_email).toEqual({ value: BOSS, source: 'you' });
    expect((await call(REQ, 'PATCH', '/api/me', { manager_email: NEWBOSS })).status).toBe(409);
    expect((await call(REQ, 'POST', '/api/me/manager-suggestion', { manager_email: REQ })).status).toBe(400);
    expect((await call(REQ, 'POST', '/api/me/manager-suggestion', { manager_email: NEWBOSS, note: 'New team' })).status).toBe(201);
    expect((await call(REQ, 'GET', '/api/admin/manager-suggestions')).status).toBe(403);
    const list = await call(OWNER, 'GET', '/api/admin/manager-suggestions');
    const s = list.pending.find((x: any) => x.email === REQ);
    expect(s).toMatchObject({ current_manager: BOSS, suggested_manager: NEWBOSS, note: 'New team' });
    expect((await call(REQ, 'POST', `/api/admin/manager-suggestions/${s.id}`, { decision: 'approve' })).status).toBe(403);
    // The owner was told (an action is needed).
    const inbox = await call(OWNER, 'GET', '/api/notifications');
    expect(JSON.stringify(inbox)).toMatch(/suggested/);
    await call(OWNER, 'POST', `/api/admin/manager-suggestions/${s.id}`, { decision: 'decline', note: 'Not yet' });
    expect((await call(OWNER, 'POST', `/api/admin/manager-suggestions/${s.id}`, { decision: 'approve' })).status).toBe(409);
    const me = await call(REQ, 'GET', '/api/me');
    expect(me.profile.manager_email.value).toBe(BOSS);
    expect(me.profile.manager_suggestion).toBe(null);
  });

  it('approving moves drafts to the new manager; withdrawing clears a pending one', async () => {
    const { request } = await call(REQ, 'POST', '/api/requests', { type_id: 'presentation' });
    expect(request.approver_email).toBe(BOSS);
    await call(REQ, 'POST', '/api/me/manager-suggestion', { manager_email: NEWBOSS });
    expect((await call(REQ, 'DELETE', '/api/me/manager-suggestion')).profile.manager_suggestion).toBe(null);
    await call(REQ, 'POST', '/api/me/manager-suggestion', { manager_email: NEWBOSS });
    const s = (await call(OWNER, 'GET', '/api/admin/manager-suggestions')).pending.find((x: any) => x.email === REQ);
    await call(OWNER, 'POST', `/api/admin/manager-suggestions/${s.id}`, { decision: 'approve' });
    const me = await call(REQ, 'GET', '/api/me');
    expect(me.profile.manager_email).toEqual({ value: NEWBOSS, source: 'approved' });
    expect((await call(REQ, 'GET', `/api/requests/${request.ref}`)).request.approver_email).toBe(NEWBOSS);
  });
});

describe('duplicate uploads', () => {
  it('finds the same file only where the person may look, and R2 checks the hash', async () => {
    const bytes = new Uint8Array([7, 7, 7, 1]);
    const sha = await hex(bytes);
    const { request } = await call(REQ, 'POST', '/api/requests', { type_id: 'graphic_design' });
    expect((await call(REQ, 'POST', '/api/files/check', { sha256: sha })).matches).toEqual([]);
    const up = await call(REQ, 'PUT', `/api/requests/${request.ref}/files?kind=reference&name=chart.png&sha256=${sha}`, undefined, bytes);
    expect(up.status).toBe(201);
    const mine = await call(REQ, 'POST', '/api/files/check', { sha256: sha });
    expect(mine.matches).toHaveLength(1);
    expect(mine.matches[0]).toMatchObject({ name: 'chart.png', ref: request.ref, mine: true, image: true });
    // Someone who can't see the request isn't told it exists.
    expect((await call(STRANGER, 'POST', '/api/files/check', { sha256: sha })).matches).toEqual([]);
    expect((await call(REQ, 'POST', '/api/files/check', { sha256: 'nope' })).status).toBe(400);
    // A hash that doesn't match the bytes fails the upload.
    const bad = await call(
      REQ,
      'PUT',
      `/api/requests/${request.ref}/files?kind=reference&name=x.png&sha256=${'0'.repeat(64)}`,
      undefined,
      bytes,
    );
    expect(bad.status).toBe(400);
  });
});
