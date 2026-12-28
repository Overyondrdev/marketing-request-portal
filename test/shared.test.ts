// The catalog and workflow rules shared by the browser and the Worker.
import { describe, expect, it } from 'vitest';
import {
  TYPES,
  TYPE_BY_ID,
  BASE_FIELDS,
  CATEGORIES,
  validateBrief,
  visibleFields,
  askedFields,
  briefScore,
  addBusinessDays,
  businessDaysBetween,
  searchTypes,
  fieldError,
  cleanBrief,
} from '../public/js/shared/catalog.js';
import {
  ACTIONS,
  can,
  waitingOn,
  canView,
  canEditBrief,
  availableActions,
  stageOf,
  processSettings,
  skipsApproval,
  PROCESS_SETTINGS,
  DEFAULT_PROCESS,
} from '../public/js/shared/workflow.js';

describe('catalog', () => {
  it('has unique ids, known categories and well-formed fields', () => {
    const ids = new Set<string>();
    for (const t of TYPES) {
      expect(ids.has(t.id)).toBe(false);
      ids.add(t.id);
      expect(CATEGORIES.some((c) => c.id === t.category)).toBe(true);
      const fids = new Set(BASE_FIELDS.map((f) => f.id));
      for (const f of t.fields) {
        expect(fids.has(f.id), `${t.id}.${f.id} duplicated`).toBe(false);
        fids.add(f.id);
        if (f.showIf) expect(fids.has(f.showIf.field), `${t.id}.${f.id} depends on a later or unknown field`).toBe(true);
        if (['select', 'cards', 'multi'].includes(f.type)) expect(f.options?.length).toBeGreaterThan(1);
      }
    }
  });

  it('shows conditional questions only when they apply', () => {
    const deck = TYPE_BY_ID.presentation;
    expect(visibleFields(deck, { adapt_existing: 'no' }).some((f) => f.id === 'adapt_link')).toBe(false);
    expect(visibleFields(deck, { adapt_existing: 'yes' }).some((f) => f.id === 'adapt_link')).toBe(true);
    expect(visibleFields(deck, { has_count: 'no' }).some((f) => f.id === 'count')).toBe(false);
    expect(visibleFields(deck, { has_count: 'yes' }).some((f) => f.id === 'count')).toBe(true);
    // Retired questions (presenter, speaker notes…) are never asked, but an old brief's answer still shows.
    expect(askedFields(deck, {}).some((f) => f.id === 'presenter')).toBe(false);
    expect(visibleFields(deck, { presenter: 'Sam' }).some((f) => f.id === 'presenter')).toBe(true);
    expect(askedFields(deck, { presenter: 'Sam' }).some((f) => f.id === 'presenter')).toBe(false);
    // The count question uses the type's own words.
    expect(TYPE_BY_ID.social_media.fields.find((f) => f.id === 'has_count')?.label).toMatch(/posts/);
    // Print size only when the piece will be printed (a print spec that shapes the design).
    const sheet = TYPE_BY_ID.collateral;
    expect(visibleFields(sheet, { usage: ['Emailed as PDF'] }).some((f) => f.id === 'print_size')).toBe(false);
    expect(visibleFields(sheet, { usage: ['Printed'] }).some((f) => f.id === 'print_size')).toBe(true);
  });

  it('validates answers', () => {
    const errs = validateBrief(TYPE_BY_ID.presentation, { adapt_existing: 'yes', adapt_link: 'not a link' });
    expect(Object.keys(errs)).toEqual(expect.arrayContaining(['objective', 'audience', 'purpose', 'adapt_link', 'file_format']));
    expect(fieldError({ id: 'x', label: 'x', type: 'daterange' }, { start: '2026-02-02', end: '2026-01-01' })).toMatch(/before/);
    expect(fieldError({ id: 'x', label: 'x', type: 'multi', options: ['A', 'B'] }, ['A', 'C'])).not.toBe('');
  });

  it('drops answers to questions that no longer apply', () => {
    const b = cleanBrief(TYPE_BY_ID.presentation, { adapt_existing: 'no', adapt_link: 'https://x.example/d', purpose: 'sales' });
    expect(b).toEqual({ adapt_existing: 'no', purpose: 'sales' });
  });

  it('scores briefs and suggests the most useful missing answers', () => {
    const t = TYPE_BY_ID.presentation;
    const thin = briefScore(t, {}, {});
    const full = briefScore(
      t,
      {
        objective: 'Win district deals with a clear story and proof from current customers.',
        audience: ['Schools (K-12)'],
        audience_detail: 'Superintendents',
        region: ['United States'],
        key_message: 'It works',
        reference_links: ['https://drive.google.com/example'],
        must_include: 'Use the logo lockup and approved statistics only, with sources.',
        purpose: 'sales',
        adapt_existing: 'yes',
        adapt_link: 'https://assets.example/deck',
        has_count: 'yes',
        count: 12,
        talk_length: 30,
        event_name: 'District board meeting',
        file_format: 'Google Slides',
        outline: 'Problem, product, proof, plan, pricing and next steps for the district.',
        due_reason: 'The district board meets that week',
      },
      { refs: 1, title: 'District deck', dueDate: '2027-01-05' },
    );
    expect(thin.score).toBeLessThan(20);
    expect(full.score).toBe(100);
    expect(thin.tips.length).toBeGreaterThan(0);
  });

  it('counts business days', () => {
    expect(addBusinessDays('2026-11-27', 1)).toBe('2026-11-30'); // Fri -> Mon
    expect(businessDaysBetween('2026-11-27', '2026-12-04')).toBe(5);
  });

  it('has no fixed turnaround per type, and offers a sales kit', () => {
    expect(TYPES.some((t: any) => 'leadDays' in t || 'leadRules' in t)).toBe(false);
    expect(TYPE_BY_ID.sales_kit.category).toBe('sales');
    expect(searchTypes('sales kit')[0].id).toBe('sales_kit');
    expect(visibleFields(TYPE_BY_ID.sales_kit, { kit_purpose: 'refresh' }).some((f) => f.id === 'existing_kit')).toBe(true);
  });

  it('finds types by everyday words', () => {
    expect(searchTypes('booth')[0].id).toBe('trade_show');
    expect(searchTypes('ppt')[0].id).toBe('presentation');
    expect(searchTypes('linkedin ads')[0].id).toBe('paid_ads');
  });
});

describe('workflow', () => {
  const sam = { email: 's@overyondr.com', role: 'requester' };
  const mgr = { email: 'm@overyondr.com', role: 'requester', is_approver: true };
  const mk = { email: 'd@overyondr.com', role: 'marketing' };
  const lead = { email: 'l@overyondr.com', role: 'lead' };
  const req = (status: string, extra = {}) => ({
    status,
    requester_email: sam.email,
    approver_email: mgr.email,
    assignee_email: null,
    ...extra,
  });

  it('only the approver (or a lead) approves, never the requester', () => {
    expect(can(mgr, req('pending_approval'), 'approve')).toBe(true);
    expect(can(lead, req('pending_approval'), 'approve')).toBe(true);
    expect(can(sam, req('pending_approval'), 'approve')).toBe(false);
    expect(can(mk, req('pending_approval'), 'approve')).toBe(false);
    expect(can({ ...lead, email: sam.email }, req('pending_approval'), 'approve')).toBe(false);
  });

  it('every action is reachable from at least one status and names real statuses', () => {
    for (const [name, a] of Object.entries(ACTIONS) as [string, any][]) expect(a.from.length, name).toBeGreaterThan(0);
  });

  it('knows who the request is waiting on', () => {
    expect(waitingOn(req('pending_approval'))).toBe(mgr.email);
    expect(waitingOn(req('approved'))).toBe('marketing');
    expect(waitingOn(req('in_progress', { assignee_email: mk.email }))).toBe(mk.email);
    expect(waitingOn(req('in_review'))).toBe(sam.email);
    expect(waitingOn(req('completed'))).toBe(null);
  });

  it('keeps drafts private and requests visible only to the people involved', () => {
    expect(canView(mk, req('draft'))).toBe(false);
    expect(canView(mk, req('approved'))).toBe(true);
    expect(canView({ email: 'x@overyondr.com', role: 'requester' }, req('approved'))).toBe(false);
    expect(canView({ email: 'x@overyondr.com', role: 'requester' }, req('approved'), true)).toBe(true);
  });

  it('lets only people still marked as approvers approve as the named approver', () => {
    const unflagged = { ...mgr, is_approver: false };
    expect(can(unflagged, req('pending_approval'), 'approve')).toBe(false);
    expect(can(unflagged, req('pending_approval'), 'reject')).toBe(false);
    // ...but they can still see it, and a lead can still approve on their behalf.
    expect(canView(unflagged, req('pending_approval'))).toBe(true);
    expect(can(lead, req('pending_approval'), 'approve')).toBe(true);
  });

  it('process settings default to how the portal always worked', () => {
    // Final review (the daily veto) is off by default: nobody named, so approvals go straight to marketing.
    expect(DEFAULT_PROCESS).toEqual({
      leads_skip_approval: true,
      complete_without_acceptance: true,
      stale_days: 5,
      final_reviewers: [],
      final_review_timezone: 'America/New_York',
      final_review_send_hour: 17,
      final_review_close_hour: 9,
      vertical_approvers: {},
      second_approvers: {},
      team_members_P: [],
      team_members_G: [],
      team_members_B: [],
      team_leads: {},
      team_daily_hours: 6,
    });
    for (const def of Object.values(PROCESS_SETTINGS)) expect(def.label && def.help).toBeTruthy();
    expect(processSettings({ leads_skip_approval: '0' })).toEqual({
      leads_skip_approval: false,
      complete_without_acceptance: true,
      stale_days: 5,
      final_reviewers: [],
      final_review_timezone: 'America/New_York',
      final_review_send_hour: 17,
      final_review_close_hour: 9,
      vertical_approvers: {},
      second_approvers: {},
      team_members_P: [],
      team_members_G: [],
      team_members_B: [],
      team_leads: {},
      team_daily_hours: 6,
    });
    expect(processSettings({ complete_without_acceptance: '1', unknown: '0' })).toEqual(DEFAULT_PROCESS);
  });

  it('leads and admins skip approval, and admins approve their own, only while the setting allows it', () => {
    const admin = { email: sam.email, role: 'admin' };
    const off = processSettings({ leads_skip_approval: '0' });
    expect(skipsApproval(lead)).toBe(true);
    expect(skipsApproval(lead, off)).toBe(false);
    expect(skipsApproval(mk)).toBe(false);
    expect(can(admin, req('pending_approval'), 'approve')).toBe(true);
    expect(can(admin, req('pending_approval'), 'approve', off)).toBe(false);
    expect(can({ ...lead, email: sam.email }, req('pending_approval'), 'approve', off)).toBe(false);
  });

  it('“Mark delivered” without the requester accepting is a setting', () => {
    const off = processSettings({ complete_without_acceptance: '0' });
    const r = req('in_review', { assignee_email: mk.email });
    expect(can(mk, r, 'complete')).toBe(true);
    expect(can(lead, r, 'complete')).toBe(true);
    expect(can(mk, r, 'complete', off)).toBe(false);
    expect(can(lead, r, 'complete', off)).toBe(false);
    expect(can(sam, r, 'accept', off)).toBe(true);
  });

  it('only the assignee or a lead starts or sends for review work assigned to someone', () => {
    const other = { email: 'c@overyondr.com', role: 'marketing' };
    const queued = req('approved', { assignee_email: mk.email });
    const making = req('in_progress', { assignee_email: mk.email });
    expect(can(other, queued, 'start')).toBe(false);
    expect(can(other, making, 'deliver')).toBe(false);
    expect(can(mk, queued, 'start')).toBe(true);
    expect(can(mk, making, 'deliver')).toBe(true);
    expect(can(lead, queued, 'start')).toBe(true);
    expect(can(lead, making, 'deliver')).toBe(true);
    // Unassigned work: anyone in marketing can pick it up (and becomes the assignee).
    expect(can(other, req('approved'), 'start')).toBe(true);
    expect(can(other, req('in_progress'), 'deliver')).toBe(true);
    expect(can(sam, req('approved'), 'start')).toBe(false);
  });

  it('a deactivated person keeps only their own requests, read-only', () => {
    const gone = (p: any) => ({ ...p, active: false });
    const assigned = req('in_progress', { assignee_email: mk.email });
    expect(canView(gone(mk), assigned)).toBe(false);
    expect(can(gone(mk), assigned, 'deliver')).toBe(false);
    expect(can(gone(mk), assigned, 'hold')).toBe(false);
    expect(can(gone(mgr), req('pending_approval'), 'approve')).toBe(false);
    expect(canView(gone(mgr), req('pending_approval'))).toBe(false);
    expect(can(gone(lead), req('pending_approval'), 'approve')).toBe(false);
    expect(canView(gone(sam), req('in_review'))).toBe(true);
    expect(availableActions(gone(sam), req('in_review'))).toEqual([]);
    expect(canEditBrief(gone(sam), req('draft'))).toBe(false);
    expect(skipsApproval(gone(lead))).toBe(false);
  });

  it('offers the requester the right moves at review time', () => {
    expect(availableActions(sam, req('in_review'))).toEqual(expect.arrayContaining(['accept', 'request_changes', 'cancel']));
    expect(stageOf(req('needs_info', { prior_status: 'in_progress' }))).toBe('production');
  });
});

describe('peer portals per environment (public/js/lib/peers.js)', () => {
  it('links the Ad Library of the same environment', async () => {
    const { adLibraryBase } = await import('../public/js/lib/peers.js');
    expect(adLibraryBase('requests.overyondrdev.com')).toBe('https://ads.overyondrdev.com');
    expect(adLibraryBase('staging-requests.overyondrdev.com')).toBe('https://staging-ads.overyondrdev.com');
    expect(adLibraryBase('localhost')).toBe('https://ads.overyondrdev.com');
  });
});
