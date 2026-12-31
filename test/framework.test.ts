// The marketing task framework (owner, 28 Dec 2026): flows.js (the steps a brief needs), schedule.js (who does each step
// and when, from the workload) and src/lib/plan.ts (the plan made at approval, sent to Yondr Tasks).
import { env, exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { FLOWS, applies, stepsFor, timelineRange, standardDays, alertsFor, ownerFor } from '../public/js/shared/flows.js';
import { addWorkingDays, loadFrom, plan, workingDaysBetween } from '../public/js/shared/schedule.js';
import { isWorkingDay } from '../public/js/shared/holidays.js';
import { TYPES } from '../public/js/shared/catalog.js';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const E = env as unknown as Env & { TASKS: Fetcher };
const SAM = 'sam.framework@overyondr.com',
  MGR = 'morgan.framework@overyondr.com',
  OWNER = 'alex.owner@overyondr.com',
  PAT = 'pat.product@overyondr.com',
  BEA = 'bea.brand@overyondr.com',
  BO = 'bo.brand@overyondr.com',
  LEAD = 'lee.brandlead@overyondr.com';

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
const due = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);

describe('flows', () => {
  it('every request type has a flow with an owner, and every step a known team and usual days', () => {
    for (const t of TYPES) {
      const f = (FLOWS as any)[t.id];
      expect(f, t.id).toBeTruthy();
      expect(['P', 'G', 'B', 'L']).toContain(f.owner);
      for (const s of f.steps) {
        expect(['P', 'G', 'B', 'Q', 'X', 'L', 'O'], `${t.id}.${s.id}`).toContain(s.team);
        expect(typeof s.days).toBe('number');
      }
      const r = timelineRange(t.id);
      expect(r.min).toBeLessThanOrEqual(r.max);
    }
  });
  it('every “only if” names a question that type really asks', () => {
    for (const t of TYPES) {
      const ids = new Set((t.fields || []).map((f: any) => f.id));
      for (const s of (FLOWS as any)[t.id].steps) if (s.when) expect(ids.has(s.when.f), `${t.id}.${s.id} → ${s.when.f}`).toBe(true);
    }
  });
  it('the brief decides the optional steps; nothing is printed through the portal; Growth has no part in trade show kits', () => {
    const printed = stepsFor('collateral', { usage: ['Printed'], content_ready: 'ready' }).map((s: any) => s.id);
    expect(printed).not.toContain('copy');
    for (const t of TYPES)
      for (const st of (FLOWS as any)[t.id].steps)
        expect(/print portal|order prints|vendor produces the large|vendors produce/i.test(st.title), `${t.id}.${st.id}`).toBe(false);
    // Marketing is accountable for large pieces: the requester sends the files to the printer, Brand approves the proof.
    expect(stepsFor('print_signage', { items: ['Banners'] }).map((s: any) => `${s.team}:${s.id}`)).toEqual([
      'B:confirm',
      'B:design',
      'Q:proof',
      'B:final',
      'Q:printing',
      'B:print_proof',
    ]);
    expect(stepsFor('print_signage', { items: ['Posters'] }).map((s: any) => s.id)).toEqual(['confirm', 'design', 'proof', 'final']);
    expect(
      stepsFor('trade_show', {})
        .slice(-2)
        .map((s: any) => `${s.team}:${s.id}`),
    ).toEqual(['Q:printing', 'B:print_proof']);
    // Merchandise: marketing places the order.
    expect(stepsFor('swag', {}).find((s: any) => s.id === 'order')?.team).toBe('B');
    const show = stepsFor('trade_show', { kit_items: ['Handouts or one-pagers'] });
    expect(show.map((s: any) => s.id)).toContain('handouts');
    expect(show.some((s: any) => s.team === 'G')).toBe(false);
    expect(stepsFor('trade_show', { kit_items: ['Table throw'] }).map((s: any) => s.id)).not.toContain('handouts');
    expect(applies({ when: { f: 'form_needed', is: true } }, { form_needed: true })).toBe(true);
    expect(standardDays(stepsFor('internal_comms', {}))).toBe(2);
  });
  it('ownership: events Brand, sponsorships Product; social posts Product, campaigns Growth; landing pages Growth', () => {
    expect(ownerFor('event_support', { event_kind: 'hosted' })).toBe('B');
    expect(ownerFor('event_support', { event_kind: 'sponsor' })).toBe('P');
    expect(ownerFor('social_media', { social_kind: 'post' })).toBe('P');
    expect(ownerFor('social_media', { social_kind: 'campaign' })).toBe('G');
    expect(ownerFor('web_page', {})).toBe('G');
    // Each discipline keeps its own steps: Growth promotes and follows up, Brand brands, Product writes any talk.
    const sponsor = stepsFor('event_support', { event_kind: 'sponsor' });
    expect(sponsor.map((s: any) => `${s.team}:${s.id}`)).toEqual([
      'P:confirm',
      'P:sponsorship',
      'B:brand',
      'G:promote',
      'Q:host',
      'G:followup',
    ]);
    expect(stepsFor('event_support', { event_kind: 'hosted' }).find((s: any) => s.id === 'plan')?.team).toBe('B');
    expect(stepsFor('social_media', { social_kind: 'post' }).find((s: any) => s.id === 'write')?.team).toBe('P');
    expect(stepsFor('social_media', { social_kind: 'campaign' }).find((s: any) => s.id === 'write')?.team).toBe('G');
    expect(stepsFor('social_media', { social_kind: 'post' }).find((s: any) => s.id === 'schedule')?.team).toBe('G');
    // No step is left to the "owning team" once a brief decides it.
    expect(stepsFor('social_media', { social_kind: 'post' }).some((s: any) => s.team === 'O')).toBe(false);
    const lp = TYPES.find((t: any) => t.id === 'web_page')!;
    expect(lp.name).toBe('Landing page');
    expect(lp.fields.filter((f: any) => !f.retired).map((f: any) => f.id)).not.toContain('web_kind');
  });
  it('print quantities and shipping are no longer asked; print specs that shape the design still are', () => {
    const asked = (id: string) =>
      TYPES.find((t: any) => t.id === id)!
        .fields.filter((f: any) => !f.retired)
        .map((f: any) => f.id);
    expect(asked('collateral')).not.toContain('print_qty');
    expect(asked('collateral')).toContain('print_size');
    expect(asked('print_signage')).toEqual(['items', 'items_other', 'quantities', 'printer']);
    expect(asked('trade_show')).toEqual(expect.arrayContaining(['booth_size', 'exhibitor_manual', 'kit_items']));
    for (const f of ['handout_qty', 'swag_qty', 'ship_to', 'ship_by', 'return_shipping', 'staff'])
      expect(asked('trade_show')).not.toContain(f);
  });
  it('alerts: marketing steps tell their person, then the owner, then the team lead; requester steps the requester', () => {
    const a = alertsFor({ team: 'B', id: 'design' }, 'P');
    expect(a.turn).toMatch(/Brand Marketing person/);
    expect(a.late).toMatch(/owner \(Product\)/);
    expect(a.escalate).toMatch(/Brand Marketing lead/);
    expect(alertsFor({ team: 'Q', id: 'review' }, 'P').turn).toMatch(/requester/);
  });
});

describe('holidays', () => {
  it('US federal holidays (observed) and Christmas to New Year are closed', () => {
    expect(isWorkingDay('2026-12-24')).toBe(true);
    for (const d of [
      '2026-12-25',
      '2026-12-28',
      '2026-12-31',
      '2027-01-01',
      '2027-01-18',
      '2027-02-15',
      '2027-05-31',
      '2027-06-18',
      '2027-07-05',
      '2027-09-06',
      '2027-10-11',
      '2027-11-11',
      '2027-11-25',
      '2027-12-24',
    ])
      expect(isWorkingDay(d), d).toBe(false);
    expect(addWorkingDays('2026-12-23', 1)).toBe('2026-12-24');
    expect(addWorkingDays('2026-12-24', 1)).toBe('2027-01-04');
    // Approved on a closed day: work starts on the first working day after it.
    const p = plan({
      steps: [{ id: 'a', team: 'B', title: 'A', days: 1, hours: 1 }],
      start: '2026-12-28',
      teams: { B: [BEA] },
      ownerTeam: 'B',
    });
    expect(p.steps[0].start).toBe('2027-01-04');
  });
});

describe('schedule', () => {
  it('working days skip weekends', () => {
    expect(addWorkingDays('2027-03-05', 1)).toBe('2027-03-08'); // Fri → Mon
    expect(workingDaysBetween('2027-03-05', '2027-03-12')).toBe(6);
  });
  it('a step fits its hours into free time: a busy team moves the date, the freer person gets the work', () => {
    const steps = stepsFor('graphic_design', { graphic_kind: 'illustration' });
    const teams = { P: [], G: [], B: [BEA, BO] };
    const free = plan({ steps, start: '2027-03-01', teams, ownerTeam: 'B' });
    expect(free.owner).toBe(BEA); // a tie: alphabetical
    const load = loadFrom([
      { assignee_email: BEA, start_date: '2027-03-02', due_date: '2027-03-12', hours: 54 },
      { assignee_email: BO, start_date: '2027-03-02', due_date: '2027-03-05', hours: 20 },
    ]);
    const busy = plan({ steps, start: '2027-03-01', teams, ownerTeam: 'B', load });
    expect(busy.owner).toBe(BO);
    expect(busy.end! > free.end!).toBe(true);
    // The input load is not changed by planning.
    expect(load.get(BEA)!.size).toBe(9);
  });
});

describe('approval', () => {
  beforeAll(async () => {
    for (const e of [SAM, MGR, OWNER, PAT, BEA, BO, LEAD]) await call(e, 'GET', '/api/me');
    for (const e of [PAT, BEA, BO, LEAD]) await call(OWNER, 'PUT', `/api/admin/people/${e}`, { role: 'marketing' });
    await call(OWNER, 'PUT', `/api/admin/people/${MGR}`, { is_approver: true });
    // The hierarchy: Bo reports to the Brand lead, so Bo is on Brand without being added; Bea is added by hand.
    await call(OWNER, 'PUT', `/api/admin/people/${BO}`, { manager_email: LEAD });
    const r = await call(OWNER, 'PUT', '/api/admin/process', {
      team_members_B: [BEA],
      team_leads: { 'Product Marketing': PAT, 'Brand Marketing': LEAD },
    });
    expect(r.status).toBe(200);
  });

  async function submitted(dueDays: number) {
    const { request } = await call(SAM, 'POST', '/api/requests', { type_id: 'collateral' });
    await call(SAM, 'PATCH', `/api/requests/${request.ref}`, {
      title: 'District one-pager',
      due_date: due(dueDays),
      approver_email: MGR,
      brief: {
        objective: 'A leave-behind for districts.',
        audience: ['Schools (K-12)'],
        piece: 'one_pager',
        usage: ['Printed'],
        print_qty: 200,
        content_ready: 'none',
      },
    });
    const s = await call(SAM, 'POST', `/api/requests/${request.ref}/actions/submit`, {});
    expect(s.request.status).toBe('pending_approval');
    return request.ref as string;
  }

  it('the brief shows the usual time and the earliest date', async () => {
    const r = await call(SAM, 'POST', '/api/timeline', { type_id: 'collateral', answers: { usage: ['Printed'], content_ready: 'none' } });
    expect(r.status).toBe(200);
    expect(r.usual_days).toBe(standardDays(stepsFor('collateral', { usage: ['Printed'], content_ready: 'none' })));
    expect(r.earliest).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(r.owner_team_name).toBe('Product Marketing');
  });

  it('approval: the owning team’s person owns it, each step has its person and dates, Tasks gets the steps with the leads', async () => {
    const ref = await submitted(40);
    const ap = await call(MGR, 'POST', `/api/requests/${ref}/actions/approve`, {});
    expect(ap.request.status).toBe('approved');
    const r = await call(SAM, 'GET', `/api/requests/${ref}`);
    expect(r.request.assignee_email).toBe(PAT);
    const ids = r.plan.map((s: any) => s.step_id);
    expect(ids).toEqual(['confirm', 'copy', 'design', 'review', 'final', 'library']);
    const design = r.plan.find((s: any) => s.step_id === 'design');
    expect([BEA, BO]).toContain(design.assignee_email); // the lead oversees: not assigned while the team has others
    expect(r.plan.find((s: any) => s.step_id === 'review').assignee_email).toBeNull();
    for (const st of r.plan) if (st.due_date) expect(isWorkingDay(st.due_date), st.due_date).toBe(true);
    const st = await E.TASKS.fetch(new Request('https://tasks.test/__test/state')).then((x) => x.json<any>());
    const link = await E.DB.prepare('SELECT t.link_id FROM tasks_links t JOIN requests r ON r.id = t.request_id WHERE r.ref = ?')
      .bind(ref)
      .first<any>();
    const sent = st.projects.find((p: any) => p.link === link.link_id).body;
    expect(sent.steps.length).toBe(6);
    expect(sent.steps.find((s: any) => s.key === 'design').escalate_to).toBe(LEAD);
    expect(sent.steps.find((s: any) => s.key === 'confirm').escalate_to).toBe(PAT);
    // Planned once.
    const again = await E.DB.prepare('SELECT COUNT(*) AS n FROM request_steps s JOIN requests r ON r.id = s.request_id WHERE r.ref = ?')
      .bind(ref)
      .first<any>();
    expect(again.n).toBe(6);
  });

  it('a requested date the team can’t make tells the owner and the team lead', async () => {
    const ref = await submitted(1);
    await call(MGR, 'POST', `/api/requests/${ref}/actions/approve`, {});
    const rows = await E.DB.prepare(
      "SELECT n.email FROM notifications n JOIN requests r ON r.id = n.request_id WHERE r.ref = ? AND n.kind = 'plan_tight'",
    )
      .bind(ref)
      .all<any>();
    expect(rows.results.map((x: any) => x.email)).toEqual([PAT]); // the owner is the Product lead: told once
  });
});

describe('a person-level approver', () => {
  const HEAD = 'harper.verticalhead@overyondr.com',
    BOSS = 'bill.boss@overyondr.com',
    MKT = 'alex.owner@overyondr.com';
  it('their requests go to the person named, not their manager; only admins set it; the approver can approve', async () => {
    for (const e of [HEAD, BOSS]) await call(e, 'GET', '/api/me');
    await call(OWNER, 'PUT', `/api/admin/people/${HEAD}`, { manager_email: BOSS });
    expect((await call(LEAD, 'PUT', `/api/admin/people/${HEAD}`, { approver_email: OWNER })).status).toBe(403);
    expect((await call(OWNER, 'PUT', `/api/admin/people/${HEAD}`, { approver_email: HEAD })).status).toBe(400);
    expect((await call(OWNER, 'PUT', `/api/admin/people/${HEAD}`, { approver_email: MKT })).status).toBe(200);
    const { request } = await call(HEAD, 'POST', '/api/requests', { type_id: 'collateral' });
    await call(HEAD, 'PATCH', `/api/requests/${request.ref}`, {
      title: 'Entertainment one-liner',
      due_date: due(30),
      brief: {
        objective: 'A leave-behind for venues.',
        audience: ['Schools (K-12)'],
        piece: 'one_pager',
        usage: ['Emailed as PDF'],
        content_ready: 'none',
      },
    });
    const s = await call(HEAD, 'POST', `/api/requests/${request.ref}/actions/submit`, {});
    expect(s.status, JSON.stringify(s)).toBe(200);
    expect(s.request.status).toBe('pending_approval');
    expect(s.request.approver_email).toBe(MKT);
    // Cleared: the usual routing (the manager) again.
    expect((await call(OWNER, 'PUT', `/api/admin/people/${HEAD}`, { approver_email: null })).status).toBe(200);
  });
});
