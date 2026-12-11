// The redesigned intake and tracking: the intent search, the brief's steps, the tracker and next actions, the
// "Describe it in your own words" suggestions, and time-to-submit (all config- or rule-driven, shared by browser and Worker).
import { exports } from 'cloudflare:workers';
import { describe, expect, it, beforeAll } from 'vitest';
import {
  BASE_FIELDS,
  FEATURED,
  FLOW_STEPS,
  TYPES,
  TYPE_BY_ID,
  estimateSeconds,
  stepOf,
  suggestTypes,
  typesFor,
} from '../public/js/shared/catalog.js';
import { TRACKER, nextAction, trackerOf } from '../public/js/shared/workflow.js';
import { grounded, localSuggestions, vet } from '../src/api/assist';
import { briefTiming } from '../src/api/reports';
import { usualDays } from '../src/api/requests';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const SAM = 'sam.requester@overyondr.com',
  MGR = 'morgan.manager@overyondr.com',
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

describe('intent search', () => {
  it('understands everyday phrases, not just exact keywords', () => {
    expect(suggestTypes('flyer for back to school night')[0].id).toBe('collateral');
    expect(suggestTypes('sales deck for a district')[0].id).toBe('presentation');
    expect(suggestTypes('a booth at a conference')[0].id).toBe('trade_show');
    expect(suggestTypes('poster for the cafeteria')[0].id).toBe('print_signage');
    expect(suggestTypes('LinkedIn ads').map((t: any) => t.id)).toContain('paid_ads');
    expect(suggestTypes('the a for')).toEqual([]);
    expect(suggestTypes('flyer', TYPES, 3).length).toBeLessThanOrEqual(3);
  });
  it('features real types and can filter by department and vertical later', () => {
    for (const id of FEATURED) expect(TYPE_BY_ID[id], id).toBeTruthy();
    expect(typesFor({}).length).toBe(TYPES.length);
    const tagged = [
      { ...TYPE_BY_ID.presentation, departments: ['Sales'] },
      { ...TYPE_BY_ID.video, verticals: ['Schools (K-12)'] },
      TYPE_BY_ID.other,
    ];
    expect(typesFor({ department: 'Sales' }, tagged).map((t: any) => t.id)).toEqual(['presentation', 'video', 'other']);
    expect(typesFor({ department: 'People' }, tagged).map((t: any) => t.id)).toEqual(['video', 'other']);
    expect(typesFor({ vertical: 'Hospitality' }, tagged).map((t: any) => t.id)).toEqual(['presentation', 'other']);
  });
});

describe('brief steps', () => {
  it('puts every question in a known step, and estimates time from what is shown', () => {
    const ids = FLOW_STEPS.map((s: any) => s.id);
    for (const f of BASE_FIELDS) expect(ids, f.id).toContain(stepOf(f));
    for (const t of TYPES) for (const f of t.fields) expect(ids, `${t.id}.${f.id}`).toContain(stepOf(f));
    expect(estimateSeconds([{ type: 'textarea' }, { type: 'cards' }, { type: 'textarea', assist: true }] as any)).toBe(51);
  });
});

describe('tracker and next action', () => {
  const me = { email: SAM, role: 'requester' };
  const r = (o: any) => ({ requester_email: SAM, approver_email: MGR, ...o });
  it('maps every status onto five plain steps', () => {
    expect(TRACKER.map((s: any) => s.label)).toEqual(['Submitted', 'Approved', 'In progress', 'Ready for your review', 'Done']);
    expect(trackerOf(r({ status: 'pending_approval' }), () => 'Morgan').note).toBe('Waiting for Morgan to approve');
    expect(trackerOf(r({ status: 'needs_info', prior_status: 'in_progress' })).index).toBe(2);
    expect(trackerOf(r({ status: 'needs_info', prior_status: 'in_progress' })).tone).toBe('warn');
    expect(trackerOf(r({ status: 'in_review' })).index).toBe(3);
    expect(trackerOf(r({ status: 'completed' })).index).toBe(4);
    expect(trackerOf(r({ status: 'cancelled' })).index).toBe(-1);
  });
  it('names the one thing the person needs to do', () => {
    expect(nextAction(me, r({ status: 'in_progress', my_questions: 1 }))?.label).toBe('Answer 1 question');
    expect(nextAction(me, r({ status: 'needs_info', my_questions: 2 }))?.label).toBe('Answer 2 questions');
    expect(nextAction(me, r({ status: 'in_review' }))?.kind).toBe('review');
    expect(nextAction(me, r({ status: 'rejected' }))?.kind).toBe('revise');
    expect(nextAction(me, r({ status: 'approved' }))).toBeNull();
    expect(nextAction({ email: MGR, role: 'requester' }, r({ status: 'pending_approval' }))?.kind).toBe('approve');
  });
});

describe('describe it in your own words', () => {
  const type = TYPE_BY_ID.collateral;
  const fields = [...BASE_FIELDS, ...type.fields];
  const text =
    'Parents at back-to-school night keep asking how the phone-free day works. I need a printed flyer, about 300 copies, explaining the pouch routine. See https://drive.example.com/folder for our old one.';
  it('only keeps answers made of the person’s own words', () => {
    expect(grounded('Explain the pouch routine to parents', text)).toBe(true);
    expect(grounded('Increase enrolment by 40 percent across the region', text)).toBe(false);
    const kept = vet(
      fields,
      {
        objective: 'Explain how the phone-free day and pouch routine work to parents at back-to-school night.',
        key_message: 'Yondr reduces bullying by 60 percent',
        audience: ['Parents & families', 'Investors'],
        piece: 'flyer',
        usage: ['Printed'],
        print_qty: 300,
        print_size: 'A4',
        reference_links: ['https://drive.example.com/folder', 'https://invented.example.com'],
        nonsense: 'x',
      },
      text,
    );
    const by = Object.fromEntries(kept.map((s) => [s.field, s.value]));
    expect(by.objective).toMatch(/pouch routine/);
    expect(by.key_message).toBeUndefined(); // an invented claim
    expect(by.audience).toEqual(['Parents & families']); // investors weren't mentioned
    expect(by.piece).toBe('flyer');
    expect(by.print_qty).toBe(300);
    expect(by.print_size).toBeUndefined(); // not in the text
    expect(by.reference_links).toEqual(['https://drive.example.com/folder']);
    expect(by.nonsense).toBeUndefined();
  });
  it('suggests something useful without AI', () => {
    const by = Object.fromEntries(localSuggestions(fields, text).map((s) => [s.field, s.value]));
    expect(by.objective).toBe(text);
    expect(by.audience).toEqual(['Parents & families']);
    expect(by.piece).toBe('flyer');
    expect(by.usage).toEqual(['Printed']);
    expect(by.reference_links).toEqual(['https://drive.example.com/folder']);
  });
  it('answers through the API, falling back when Workers AI isn’t reachable', async () => {
    expect((await call(SAM, 'GET', '/api/assist')).status).toBe(200);
    const r = await call(SAM, 'POST', '/api/assist/brief', { type_id: 'collateral', text });
    expect(r.status).toBe(200);
    expect(r.suggestions.find((s: any) => s.field === 'audience').value).toEqual(['Parents & families']);
    expect((await call(SAM, 'POST', '/api/assist/brief', { type_id: 'nope', text })).status).toBe(400);
    expect((await call(SAM, 'POST', '/api/assist/brief', { type_id: 'collateral', text: 'hi' })).status).toBe(400);
  });
});

describe('time to submit', () => {
  beforeAll(async () => {
    for (const e of [SAM, MGR, OWNER]) await call(e, 'GET', '/api/me');
    await call(OWNER, 'PUT', `/api/admin/people/${MGR}`, { is_approver: true });
  });
  it('records when a brief starts, how long it was worked on, and its first submission', async () => {
    const { request } = await call(SAM, 'POST', '/api/requests', { type_id: 'collateral', title: 'Timed flyer' });
    await call(SAM, 'PATCH', `/api/requests/${request.ref}`, { active_seconds: 70, assisted: 'local' });
    await call(SAM, 'PATCH', `/api/requests/${request.ref}`, {
      active_seconds: 5000, // capped at 600 per save
      due_date: due(20),
      approver_email: MGR,
      brief: {
        objective: 'Explain the phone-free day to parents.',
        audience: ['Parents & families'],
        piece: 'flyer',
        usage: ['Emailed as PDF'],
        content_ready: 'none',
      },
    });
    // Someone else can't add time to a draft that isn't theirs (they can't see it at all).
    expect((await call(MGR, 'PATCH', `/api/requests/${request.ref}`, { active_seconds: 100 })).status).toBe(404);
    const s = await call(SAM, 'POST', `/api/requests/${request.ref}/actions/submit`, {});
    expect(s.request.status).toBe('pending_approval');
    const report = await call(OWNER, 'GET', '/api/reports');
    expect(report.kpis.briefs_timed).toBeGreaterThanOrEqual(1);
    expect(report.kpis.median_brief_active_minutes).toBeGreaterThan(0);
    expect(report.kpis.briefs_assisted).toBeGreaterThanOrEqual(1);
  });
  it('summarises timing and usual turnaround from real data only', () => {
    const t = '2026-12-01T10:00:00Z';
    const k = briefTiming([
      { brief_started_at: t, first_submitted_at: '2026-12-01T10:04:00Z', brief_active_seconds: 200 },
      { brief_started_at: t, first_submitted_at: '2026-12-02T10:00:00Z', brief_active_seconds: 400, brief_assisted: 1 },
      { brief_started_at: null, first_submitted_at: t, brief_active_seconds: null },
    ]);
    expect(k.briefs_timed).toBe(2);
    expect(k.brief_under_5_min_pct).toBe(50);
    expect(k.median_brief_active_minutes).toBe(5);
    const rows = (n: number, type: string) =>
      Array.from({ length: n }, () => ({ type_id: type, submitted_at: '2026-11-02T10:00:00Z', completed_at: '2026-11-09T10:00:00Z' }));
    expect(usualDays([...rows(3, 'video'), ...rows(2, 'swag')])).toEqual({ video: { days: 5, n: 3 } });
  });
});

describe('html template', () => {
  it('writes booleans as attribute values ("false" keeps aria-pressed meaningful) and drops false elsewhere', async () => {
    const { html } = await import('../public/js/lib/ui.js');
    expect(String(html`<b aria-pressed="${false}" aria-expanded="${true}">${false}</b>`)).toBe(
      '<b aria-pressed="false" aria-expanded="true"></b>',
    );
  });
});
