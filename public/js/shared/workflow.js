// The request lifecycle: statuses, the stages people see, and who may do what. Shared by the browser (which buttons
// to show) and the Worker (which enforces every rule; the browser only hides what you can't do).
//
//   draft ─submit→ pending_approval ─approve→ approved ─start→ in_progress ─deliver→ in_review ─accept→ completed
//                        │  └reject→ rejected ─resubmit┘            │  ↑                  └request_changes┘
//                        └─ any blocking question → needs_info → (answered) → back where it was
//   on_hold ⇄ approved / in_progress; cancel from any open status; reopen a completed request.
//
// Second approval (README "Second approval"): for a requester in a vertical with a second approver set in Process, the
// first approve keeps it pending_approval and hands it to the second approver (requests.first_approved_at is set).
//
// Final review (the daily veto; shared/final-review.js, README "Final review"): when final reviewers are set in Process,
// the manager's approve goes to final_review instead of approved. At the end of the window it becomes approved (or a
// final reviewer approves it now); a veto sends it to vetoed, which the requester revises and resubmits like rejected.
//
//   pending_approval ─approve→ final_review ─(window closes | approve_now)→ approved
//                                   └veto→ vetoed ─resubmit→ pending_approval
//
// Who approves (routeApprover below; README "Approver by vertical"): the requester's manager, except for a request in a
// vertical with an approver named in Process → Approver by vertical, which that person approves.

import { AUDIENCES_BY_VERTICAL, VERTICALS } from './catalog.js';

export const STATUSES = {
  draft: { label: 'Draft', tone: 'muted', open: true },
  pending_approval: { label: 'Awaiting approval', tone: 'wait', open: true },
  needs_info: { label: 'Question for requester', tone: 'warn', open: true },
  rejected: { label: 'Not approved', tone: 'bad', open: true },
  final_review: { label: 'Approved · in final review', tone: 'wait', open: true },
  vetoed: { label: 'Vetoed', tone: 'bad', open: true },
  approved: { label: 'In marketing queue', tone: 'info', open: true },
  in_progress: { label: 'In production', tone: 'go', open: true },
  in_review: { label: 'In review', tone: 'review', open: true },
  on_hold: { label: 'On hold', tone: 'muted', open: true },
  completed: { label: 'Delivered', tone: 'done', open: false },
  cancelled: { label: 'Cancelled', tone: 'muted', open: false },
};
export const OPEN_STATUSES = Object.keys(STATUSES).filter((s) => STATUSES[s].open && s !== 'draft');

// final_review and vetoed are views of two stored statuses: the requests table's CHECK constraint (migration 0001)
// allows only the original ten, and SQLite can't change a CHECK without rebuilding the table (which would cascade-delete
// every comment, file and event). So they are stored as an existing status plus requests.final_review (migration 0012):
//   final_review = status 'pending_approval' + final_review 'review'
//   vetoed       = status 'rejected'         + final_review 'vetoed'
// The Worker reads every row through virtualStatus() and writes through storedStatus(); SQL filters use STATUS_SQL.
export const VIRTUAL_STATUSES = { final_review: ['pending_approval', 'review'], vetoed: ['rejected', 'vetoed'] };
/** The status people see for a stored row ({ status, final_review }). Pure. */
export function virtualStatus(row) {
  if (row.status === 'pending_approval' && row.final_review === 'review') return 'final_review';
  if (row.status === 'rejected' && row.final_review === 'vetoed') return 'vetoed';
  return row.status;
}
/** What to store for a status people see: the table's status, and requests.final_review when it is one of the views. */
export function storedStatus(status) {
  const v = /** @type {any} */ (VIRTUAL_STATUSES)[status];
  return v ? { status: v[0], final_review: v[1] } : { status };
}
/** A SQL condition for one status people see (no parameters; the values are fixed). */
export function statusSql(status) {
  if (status === 'final_review') return "(status = 'pending_approval' AND final_review = 'review')";
  if (status === 'vetoed') return "(status = 'rejected' AND final_review = 'vetoed')";
  if (status === 'pending_approval') return "(status = 'pending_approval' AND COALESCE(final_review, '') <> 'review')";
  if (status === 'rejected') return "(status = 'rejected' AND COALESCE(final_review, '') <> 'vetoed')";
  return `status = '${String(status).replace(/[^a-z_]/g, '')}'`;
}

// The progress bar every party sees.
export const STAGES = [
  { id: 'brief', label: 'Brief' },
  { id: 'approval', label: 'Manager approval' },
  { id: 'queue', label: 'Marketing queue' },
  { id: 'production', label: 'In production' },
  { id: 'review', label: 'Your review' },
  { id: 'done', label: 'Delivered' },
];
const STAGE_OF = {
  draft: 'brief',
  pending_approval: 'approval',
  rejected: 'approval',
  final_review: 'approval',
  vetoed: 'approval',
  approved: 'queue',
  in_progress: 'production',
  on_hold: 'production',
  in_review: 'review',
  completed: 'done',
  cancelled: 'brief',
};
export function stageOf(req) {
  const s = req.status === 'needs_info' || req.status === 'on_hold' ? req.prior_status || 'pending_approval' : req.status;
  return STAGE_OF[s] || 'brief';
}

export const ROLES = ['requester', 'marketing', 'lead', 'admin'];
export const ROLE_LABELS = { requester: 'Requester', marketing: 'Marketing team', lead: 'Marketing lead', admin: 'Admin' };
const RANK = { requester: 0, marketing: 1, lead: 2, admin: 3 };
export const atLeast = (role, needed) => (RANK[role] ?? -1) >= RANK[needed];

/**
 * How a person relates to a request. A deactivated person (`active: false`) keeps only their own requests: their
 * role, approver flag and any approver or assignee relation stop counting (their open items stay, for a lead to
 * reassign).
 * @param {{ email: string, role: string, active?: boolean }} me
 * @param {any} req
 */
export function relation(me, req) {
  const on = me.active !== false;
  return {
    requester: req.requester_email === me.email,
    approver: on && req.approver_email === me.email,
    assignee: on && req.assignee_email === me.email,
    marketing: on && atLeast(me.role, 'marketing'),
    lead: on && atLeast(me.role, 'lead'),
    // Final review: the people named in Process → Final reviewers (the Worker sets me.final_reviewer), and owners.
    final_reviewer: on && !!me.final_reviewer,
    owner: on && !!me.owner,
  };
}

// Process choices the owner can change without a code change (People & routing → Process; stored in D1 `settings`).
// Each default is how the portal worked before the setting existed, so nothing changes until someone flips it.
export const PROCESS_SETTINGS = {
  leads_skip_approval: {
    label: 'Marketing leads and admins skip approval on their own requests',
    help:
      'On: a request from a marketing lead or admin goes straight to the marketing queue, and an admin may approve their own request. ' +
      'Off: their requests need approval from someone else, like everyone’s.',
    default: true,
  },
  complete_without_acceptance: {
    label: 'The assignee or a lead can mark work delivered without the requester accepting',
    help:
      'On: “Mark delivered” closes a request from In production or In review, for work delivered outside the portal or a requester who doesn’t respond. ' +
      'Off: only the requester closes it by accepting the work (a lead can still cancel it).',
    default: true,
  },
  stale_days: {
    label: 'Working days without an update before a request counts as quiet',
    help:
      'After this many working days with no update from marketing or the approver, the requester sees “No update for n days” with “Ask for an update”, ' +
      'and the assignee (or the approver, or the leads if nobody is assigned) gets one gentle reminder.',
    type: 'number',
    min: 2,
    max: 30,
    default: 5,
  },
  // Final review (the daily veto; shared/final-review.js). Off until someone is named: then a manager's approval waits
  // for the window before the work goes to marketing.
  final_reviewers: {
    group: 'Final review (daily veto)',
    label: 'Final reviewers (daily veto)',
    help:
      'The people named here get one email at the end of each working day that has requests their managers approved, and can veto any of them before the window closes. ' +
      'What isn’t vetoed goes to marketing when the window closes. Nobody named: approved requests go straight to marketing, as before.',
    type: 'people',
    max: 10,
    default: [],
  },
  final_review_timezone: {
    group: 'Final review (daily veto)',
    label: 'Time zone for the daily email and the veto window',
    help: 'The send time and the close time below are in this time zone, with daylight saving time.',
    type: 'timezone',
    default: 'America/New_York',
  },
  final_review_send_hour: {
    group: 'Final review (daily veto)',
    label: 'The daily email goes out at',
    help: 'On working days (Monday to Friday) with requests waiting. A request approved after this time is in the next working day’s email.',
    type: 'hour',
    min: 0,
    max: 23,
    default: 17,
  },
  final_review_close_hour: {
    group: 'Final review (daily veto)',
    label: 'The veto window closes the next working day at',
    help: 'Until then a final reviewer can veto or approve it now. After it, the request is approved and goes to marketing.',
    type: 'hour',
    min: 0,
    max: 23,
    default: 9,
  },
  // Approver by vertical (owner, 12 Dec 2026): a request in a vertical with someone named here goes to them for approval
  // instead of the requester's manager (routeApprover below). Verticals left empty keep manager approval.
  vertical_approvers: {
    group: 'Approver by vertical',
    label: 'Approver by vertical',
    help:
      'A request in a vertical with someone named here goes to them for approval instead of the requester’s manager. ' +
      'Which vertical a request belongs to: the audiences picked in its brief, when they all point to one vertical; otherwise the requester’s own vertical (worked out from the staff directory; Inside Team is none of these, so the manager approves). ' +
      'If the requester is that vertical’s approver, their manager approves it (or an owner, if they have no manager). ' +
      'Leave a vertical empty and its requests go to the requester’s manager, as before. Final review still follows the approval.',
    type: 'vertical_people',
    default: {},
  },
  // Second approval (owner, 14 Dec 2026): after the first approver (manager or vertical approver) approves a request from
  // someone in a vertical named here, that person approves it too, before final review (secondApprover below).
  second_approvers: {
    group: 'Approver by vertical',
    label: 'Second approver by vertical',
    help:
      'A request from someone in a vertical with a person named here needs their approval too, after the first approval (the manager’s or the vertical approver’s) and before final review. ' +
      'Which vertical: the requester’s own (their team), whatever the brief’s audiences. ' +
      'No second step when the second approver is the requester or already the first approver. Leave a vertical empty for one approval, as before.',
    type: 'vertical_people',
    emptyText: 'One approval, as before.',
    emptySummary: 'nobody',
    default: {},
  },
  // Marketing teams (owner, 28 Dec 2026; the marketing task framework in shared/flows.js): who does each team's steps.
  // An approved request goes to the owning team, each step to the person in its team with the most free time; the lead
  // hears when a step is 3 working days late or the team can't make the requested date. Nobody named for a team: its
  // steps go to the request's owner, and work without an owner waits in the queue as before.
  team_members_P: {
    group: 'Marketing teams',
    label: 'Product Marketing team',
    help: 'Positioning, sales enablement, customer proof, research, social post and sponsorship steps go to the people who report to the team lead and anyone added here, whoever has the most free time. The lead oversees and steps in when they choose.',
    type: 'people',
    max: 20,
    emptyText: 'Nobody added: the people who report to the lead do these steps.',
    addLabel: 'Add someone to Product Marketing',
    default: [],
  },
  team_members_G: {
    group: 'Marketing teams',
    label: 'Growth Marketing team',
    help: 'Ads, email, landing page, social campaign and webinar steps go to the people who report to the team lead and anyone added here, whoever has the most free time. The lead oversees and steps in when they choose.',
    type: 'people',
    max: 20,
    emptyText: 'Nobody added: the people who report to the lead do these steps.',
    addLabel: 'Add someone to Growth Marketing',
    default: [],
  },
  team_members_B: {
    group: 'Marketing teams',
    label: 'Brand Marketing team',
    help: 'Design, copy, video and photo, event, merchandise, trade show kit, PR and internal comms steps go to the people who report to the team lead and anyone added here, whoever has the most free time. The lead oversees and steps in when they choose.',
    type: 'people',
    max: 20,
    emptyText: 'Nobody added: the people who report to the lead do these steps.',
    addLabel: 'Add someone to Brand Marketing',
    default: [],
  },
  team_leads: {
    group: 'Marketing teams',
    label: 'Team leads',
    help: 'Each team’s steps go to the people who report to its lead (the reporting lines in People) and anyone added above; the lead oversees, is on every project of the team in Yondr Tasks to take or hand off a step, and does the steps only when the team has nobody else. The lead is told when one of the team’s steps is 3 working days late, and when the team can’t make a requested date.',
    type: 'vertical_people',
    keys: ['Product Marketing', 'Growth Marketing', 'Brand Marketing'],
    slot: 'Lead',
    emptyText: 'Nobody yet: the marketing leads are told.',
    emptySummary: 'nobody',
    default: {},
  },
  team_daily_hours: {
    group: 'Marketing teams',
    label: 'Hours of focused work a marketer is counted for each day',
    help: 'Timelines book each step into this much free time a day per person, after the work they already have. The rest of the day is meetings and reviews.',
    type: 'number',
    min: 2,
    max: 8,
    default: 6,
  },
};

const isTz = (tz) => {
  try {
    return typeof tz === 'string' && !!tz && !!new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0);
  } catch {
    return false;
  }
};
/** A https:// address, or '' (the print portal). */
export function cleanUrl(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    return u.protocol === 'https:' ? u.href : '';
  } catch {
    return '';
  }
}
/** A people setting's stored value (a JSON list, a list, or comma-separated) as a clean list of lower-case emails. */
export function peopleList(v, max = 10) {
  let list = v;
  if (typeof v === 'string') {
    try {
      list = JSON.parse(v);
    } catch {
      list = v.split(',');
    }
  }
  if (!Array.isArray(list)) return [];
  const out = list
    .map((e) =>
      String(e || '')
        .trim()
        .toLowerCase(),
    )
    .filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
  return [...new Set(out)].slice(0, max);
}

/** A vertical_people setting's stored value (a JSON object) as { Vertical: email } for Yondr's verticals only. */
export function verticalPeople(v, keys = VERTICALS) {
  let o = v;
  if (typeof v === 'string') {
    try {
      o = JSON.parse(v);
    } catch {
      o = null;
    }
  }
  /** @type {Record<string, string>} */
  const out = {};
  if (!o || typeof o !== 'object' || Array.isArray(o)) return out;
  // In VERTICALS order, so the same choices always read (and compare) the same.
  for (const vertical of keys) {
    const k = Object.keys(o).find((x) => x.toLowerCase() === vertical.toLowerCase());
    const email = k ? peopleList([o[k]], 1)[0] : '';
    if (email) out[vertical] = email;
  }
  return out;
}

/** Stored process settings (key → boolean or '1'/'0'; numbers as text) merged over the defaults. */
export function processSettings(stored = {}) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const [k, d] of Object.entries(PROCESS_SETTINGS)) {
    const def = /** @type {any} */ (d);
    const v = /** @type {any} */ (stored)[k];
    if (def.type === 'number' || def.type === 'hour') {
      const n = Math.round(Number(v));
      out[k] = v === undefined || v === null || !Number.isFinite(n) ? def.default : Math.min(def.max, Math.max(def.min, n));
    } else if (def.type === 'people') out[k] = v === undefined || v === null ? [] : peopleList(v, def.max);
    else if (def.type === 'vertical_people') out[k] = verticalPeople(v, def.keys);
    else if (def.type === 'url') out[k] = cleanUrl(v);
    else if (def.type === 'timezone') out[k] = isTz(v) ? v : def.default;
    else out[k] = v === undefined || v === null ? def.default : v === true || v === 1 || v === '1' || v === 'true';
  }
  return out;
}
export const DEFAULT_PROCESS = processSettings();

/**
 * Does a request of a type that needs approval skip it because of who submits it? Marketing leads and admins (while
 * Process → leads_skip_approval is on), and anyone an admin marked "No approval needed" in People & routing
 * (users.no_approval, migration 0016). A deactivated person never skips.
 */
export function skipsApproval(me, process = DEFAULT_PROCESS) {
  if (me.active === false) return false;
  return !!me.no_approval || (atLeast(me.role, 'lead') && !!process.leads_skip_approval);
}

/**
 * The vertical a request belongs to (Approver by vertical): the audiences picked in its brief when they all point to one
 * vertical (AUDIENCES_BY_VERTICAL; audiences of no vertical, like Investors, don't count); otherwise the requester's own
 * vertical on their profile. Pure.
 * @param {any} brief
 * @param {string | null | undefined} profileVertical
 * @returns {{ vertical: string | null, source: 'brief' | 'profile' | null }}
 */
export function requestVertical(brief, profileVertical) {
  const audiences = Array.isArray(brief?.audience) ? brief.audience : [];
  /** @type {string[] | null} */
  let candidates = null;
  for (const a of audiences) {
    const of = VERTICALS.filter((v) => /** @type {any} */ (AUDIENCES_BY_VERTICAL[v] || []).includes(a));
    if (!of.length) continue;
    candidates = candidates ? candidates.filter((v) => of.includes(v)) : of;
  }
  if (candidates && candidates.length === 1) return { vertical: candidates[0], source: 'brief' };
  const own = VERTICALS.find((v) => v.toLowerCase() === String(profileVertical || '').toLowerCase()) || null;
  return { vertical: own, source: own ? 'profile' : null };
}

/**
 * Who approves a request (owner, 12 Dec 2026). For a vertical with an approver named in Process → Approver by vertical,
 * that person; unless the requester is that approver, when their manager approves (or `fallback`, an owner, if they have
 * none). Every other vertical: the requester's manager, as before. Pure; the Worker still checks the approver may approve.
 * Someone marked "No approval needed" (`noApproval`, users.no_approval) has no approver at all: rule 'not_needed'.
 * @param {{ requester: string, manager?: string | null, brief?: any, profileVertical?: string | null, process?: any, fallback?: string | null, noApproval?: boolean, personApprover?: string | null }} c
 * @returns {{ approver: string | null, rule: 'not_needed' | 'vertical' | 'manager' | 'fallback' | 'none', vertical: string | null, source: string | null }}
 */
export function routeApprover(c) {
  const { vertical, source } = requestVertical(c.brief, c.profileVertical);
  if (c.noApproval) return { approver: null, rule: 'not_needed', vertical, source };
  // A person-level approver (People → "Their requests are approved by"; owner, 30 Dec 2026) wins over everything else.
  if (c.personApprover && c.personApprover !== c.requester) return { approver: c.personApprover, rule: 'person', vertical, source };
  const named = vertical ? verticalPeople(c.process?.vertical_approvers)[vertical] || null : null;
  const manager = c.manager && c.manager !== c.requester ? c.manager : null;
  if (named && named !== c.requester) return { approver: named, rule: 'vertical', vertical, source };
  if (manager) return { approver: manager, rule: 'manager', vertical, source };
  // The vertical's own approver asking, with no manager: an owner approves.
  if (named && c.fallback && c.fallback !== c.requester) return { approver: c.fallback, rule: 'fallback', vertical, source };
  return { approver: null, rule: 'none', vertical, source };
}

/**
 * Who gives the second approval (Process → Second approver by vertical; owner, 14 Dec 2026): the person named for the
 * requester's own vertical (their team), unless they are the requester or already the first approver. Pure.
 * @param {{ requester: string, approver?: string | null, profileVertical?: string | null, process?: any }} c
 * @returns {string | null}
 */
export function secondApprover(c) {
  const vertical = VERTICALS.find((v) => v.toLowerCase() === String(c.profileVertical || '').toLowerCase());
  const named = vertical ? verticalPeople(c.process?.second_approvers)[vertical] || null : null;
  if (!named || named === c.requester || named === c.approver) return null;
  return named;
}

// Statuses where the request is with someone else (the approver or marketing), so the requester can ask for an update.
export const FOLLOW_UP_STATUSES = ['pending_approval', 'approved', 'in_progress', 'on_hold'];
// Statuses where a long silence counts as "quiet" (no update for stale_days working days).
export const STALE_STATUSES = ['pending_approval', 'approved', 'in_progress'];

// Actions on a request. `from`: statuses it applies to; `who`: which relations may take it; `to`: the new status
// (null = unchanged; 'prior' = return to prior_status). `needs`: inputs the action requires.
export const ACTIONS = {
  submit: { label: 'Submit request', from: ['draft'], who: ['requester'], to: 'pending_approval' },
  resubmit: { label: 'Resubmit for approval', from: ['rejected', 'vetoed'], who: ['requester'], to: 'pending_approval' },
  // With final reviewers set, the Worker sends an approval to final_review instead (src/api/requests.ts act()).
  approve: { label: 'Approve', from: ['pending_approval'], who: ['approver', 'lead'], to: 'approved' },
  reject: { label: 'Decline', from: ['pending_approval'], who: ['approver', 'lead'], to: 'rejected', needs: ['note'] },
  assign: {
    label: 'Assign',
    from: ['approved', 'in_progress', 'in_review', 'on_hold', 'needs_info'],
    who: ['lead', 'marketing'],
    to: null,
    needs: ['assignee'],
  },
  // Starting work means estimating when it will be ready; the estimate can be updated any time after.
  // Unassigned work can be started by anyone in marketing (they become the assignee); assigned work only by its
  // assignee or a lead (see can()).
  start: { label: 'Start work', from: ['approved'], who: ['marketing'], to: 'in_progress', needs: ['estimate'] },
  estimate: {
    label: 'Update estimate',
    from: ['approved', 'in_progress', 'on_hold', 'needs_info', 'in_review'],
    who: ['assignee', 'lead'],
    to: null,
    needs: ['estimate'],
  },
  deliver: { label: 'Send for review', from: ['in_progress'], who: ['assignee', 'marketing'], to: 'in_review', needs: ['note'] },
  request_changes: { label: 'Request changes', from: ['in_review'], who: ['requester', 'approver'], to: 'in_progress', needs: ['note'] },
  accept: { label: 'Accept and close', from: ['in_review'], who: ['requester'], to: 'completed' },
  complete: { label: 'Mark delivered', from: ['in_review', 'in_progress'], who: ['assignee', 'lead'], to: 'completed' },
  hold: { label: 'Put on hold', from: ['approved', 'in_progress'], who: ['assignee', 'lead'], to: 'on_hold', needs: ['note'] },
  resume: { label: 'Resume', from: ['on_hold'], who: ['assignee', 'lead'], to: 'prior' },
  // Final review: a final reviewer (or an owner) vetoes, with a reason, or approves it now, until the window closes.
  veto: { label: 'Veto', from: ['final_review'], who: ['final_reviewer', 'owner'], to: 'vetoed', needs: ['note'] },
  approve_now: { label: 'Approve now', from: ['final_review'], who: ['final_reviewer', 'owner'], to: 'approved' },
  cancel: {
    label: 'Cancel request',
    from: [
      'draft',
      'pending_approval',
      'needs_info',
      'rejected',
      'final_review',
      'vetoed',
      'approved',
      'in_progress',
      'in_review',
      'on_hold',
    ],
    who: ['requester', 'lead'],
    to: 'cancelled',
    needs: ['note'],
  },
  reopen: { label: 'Reopen', from: ['completed'], who: ['requester', 'assignee', 'lead'], to: 'in_progress', needs: ['note'] },
  rate: { label: 'Rate this request', from: ['completed'], who: ['requester'], to: null },
  // "Ask for an update": a flagged follow-up in the conversation for whoever has the request (once a day per request).
  follow_up: { label: 'Ask for an update', from: FOLLOW_UP_STATUSES, who: ['requester'], to: null },
};

/**
 * Can this person take this action on this request now?
 * @param {any} me  { email, role, is_approver?, active? }
 * @param {any} req
 * @param {string} action
 * @param {Record<string, boolean>} [process]  processSettings(); defaults to today's process
 */
export function can(me, req, action, process = DEFAULT_PROCESS) {
  const a = /** @type {any} */ (ACTIONS)[action];
  if (!a || !a.from.includes(req.status)) return false;
  // Deactivated people can't act on requests (their own included); a lead reassigns or closes their open items.
  if (me.active === false) return false;
  const rel = relation(me, req);
  if (action === 'approve' || action === 'reject') {
    // Nobody approves their own request; admins only while leads and admins skip approval anyway.
    if (rel.requester && !(atLeast(me.role, 'admin') && process.leads_skip_approval)) return false;
    // The named approver must still be allowed to approve (approver flag); leads approve on anyone's behalf.
    return rel.lead || (rel.approver && !!me.is_approver);
  }
  if (action === 'veto' || action === 'approve_now') {
    // Nobody final-reviews their own request (it is approved when the window closes, like anyone's).
    if (rel.requester || !(rel.final_reviewer || rel.owner)) return false;
    // A veto only while the window is open; after it, the request is approved (the hourly run finishes it).
    return !(action === 'veto' && req.final_review_closes_at && Date.now() >= Date.parse(req.final_review_closes_at));
  }
  // Media releases (owner, 11 Dec 2026): nothing is filmed, photographed or delivered until the signed releases are
  // verified. Enforced here, so the Worker refuses it whatever the page shows.
  if (RELEASE_GATED.includes(action) && releaseBlocks(req)) return false;
  // Work that belongs to someone: only they or a lead start it or send it for review.
  if ((action === 'start' || action === 'deliver') && req.assignee_email) return rel.assignee || rel.lead;
  if (action === 'complete' && !process.complete_without_acceptance) return false;
  return a.who.some((/** @type {string} */ w) => /** @type {any} */ (rel)[w]);
}

/** Every action this person can take now, in display order. */
export function availableActions(me, req, process = DEFAULT_PROCESS) {
  return Object.keys(ACTIONS).filter((a) => can(me, req, a, process));
}

/** Who the request is waiting on right now: an email, 'marketing' (the queue), or null when closed. */
export function waitingOn(req) {
  // Work waits for the requester's (right) media release before it starts.
  if (
    ['approved', 'in_progress', 'on_hold'].includes(req.status) &&
    releaseBlocks(req) &&
    ['needed', 'changes'].includes(req.release_state)
  )
    return req.requester_email;
  switch (req.status) {
    case 'draft':
    case 'rejected':
    case 'vetoed':
    case 'in_review':
      return req.requester_email;
    case 'pending_approval':
      return req.approver_email;
    case 'needs_info':
      return req.awaiting_email || req.requester_email;
    case 'approved':
      return req.assignee_email || 'marketing';
    case 'in_progress':
    case 'on_hold':
      return req.assignee_email || 'marketing';
    default:
      return null;
  }
}

/** Can this person edit the brief? Requesters until work starts; marketing while it's open. */
export function canEditBrief(me, req) {
  if (me.active === false) return false;
  const rel = relation(me, req);
  if (rel.requester && ['draft', 'pending_approval', 'needs_info', 'rejected', 'vetoed'].includes(req.status)) return true;
  return rel.marketing && STATUSES[req.status]?.open && req.status !== 'draft';
}

/** Can this person see the request at all? */
/**
 * Can this person see the request at all? `isWatcher`: they follow it. `isCollaborator`: it is in a project they
 * belong to (invited by its owner): collaborators see, follow and comment on submitted requests, but only the
 * requester accepts or approves the work (no actions come from being a collaborator).
 */
export function canView(me, req, isWatcher = false, isCollaborator = false) {
  const rel = relation(me, req);
  if (req.status === 'draft') return rel.requester;
  // Final reviewers see what has been through final review (the queue, the email's links, what they vetoed).
  const reviewed = rel.final_reviewer && !!req.final_review_at;
  return rel.requester || rel.approver || rel.assignee || rel.marketing || reviewed || isWatcher || (isCollaborator && me.active !== false);
}

// ------------------------------------------------------------------ what requesters see
// The simple tracker on Home and on the request page: five plain steps, whatever the internal status.
export const TRACKER = [
  { id: 'submitted', label: 'Submitted' },
  { id: 'approved', label: 'Approved' },
  { id: 'in_progress', label: 'In progress' },
  { id: 'review', label: 'Ready for your review' },
  { id: 'done', label: 'Done' },
];
const TRACK_OF = {
  draft: -1,
  pending_approval: 0,
  rejected: 0,
  vetoed: 0,
  final_review: 1,
  approved: 1,
  in_progress: 2,
  on_hold: 2,
  in_review: 3,
  completed: 4,
};

/**
 * Where a request is on the tracker: `index` is the current step (-1 = not submitted yet), `note` a plain
 * sentence about what is happening now, `tone` 'warn' | 'bad' | 'muted' when something is off the happy path.
 * @param {any} req  needs status, prior_status; approver/assignee emails make the note specific
 * @param {(email: string) => string} [name]
 * @param {string} [meEmail]  the viewer: notes about them say "you"
 */
export function trackerOf(req, name = (e) => e, meEmail = '') {
  const isMe = (e) => !!e && e === meEmail;
  const base = req.status === 'needs_info' ? req.prior_status || 'pending_approval' : req.status;
  const index = req.status === 'cancelled' ? -1 : (TRACK_OF[base] ?? -1);
  const who = (e, fallback) => (e ? name(e) : fallback);
  /** @type {Record<string, [string, string?]>} */
  const notes = {
    draft: ['Draft: not sent yet'],
    pending_approval: [
      isMe(req.approver_email) ? 'Waiting for you to approve' : `Waiting for ${who(req.approver_email, 'approval')} to approve`,
    ],
    rejected: ['Not approved: revise the brief and resubmit', 'bad'],
    // req.final_review_closes_label: the close time in the setting's time zone (the Worker adds it).
    final_review: [
      `${isMe(req.requester_email) ? 'Approved by your manager' : `Approved by ${who(req.approver_email, 'the manager')}`}. Final review closes ${req.final_review_closes_label || 'soon'}.`,
    ],
    vetoed: ['Vetoed in final review: revise the brief and resubmit', 'bad'],
    needs_info: ['Marketing asked a question: work continues once it’s answered', 'warn'],
    approved: [
      releaseBlocks(req)
        ? req.release_state === 'uploaded'
          ? 'Approved: the media release is being checked before work starts'
          : 'Approved: waiting for the right media release before work starts'
        : isMe(req.assignee_email)
          ? 'Yours to start'
          : req.assignee_email
            ? `${name(req.assignee_email)} will start soon`
            : 'Approved: waiting for marketing to pick it up',
    ],
    in_progress: [isMe(req.assignee_email) ? 'You’re working on it' : `${who(req.assignee_email, 'Marketing')} is working on it`],
    on_hold: ['On hold for now', 'muted'],
    in_review: ['Have a look, then accept it or ask for changes'],
    completed: ['Delivered'],
    cancelled: ['Cancelled', 'muted'],
  };
  const [note, tone = ''] = notes[req.status] || [STATUSES[req.status]?.label || req.status];
  return { index, note, tone };
}

/**
 * The one thing this person needs to do on this request now, or null.
 * `my_questions`: open questions addressed to them (the list API and Home send it).
 * @returns {{ label: string, kind: 'answer'|'review'|'revise'|'approve'|'final_review'|'finish'|'start'|'rate'|'reply'|'follow_up'|'release'|'check_release' } | null}
 */
export function nextAction(me, req) {
  const rel = relation(me, req);
  const quiet = Number(req.quiet_days || 0) > 0 && rel.requester && FOLLOW_UP_STATUSES.includes(req.status);
  const q = Number(req.my_questions || 0);
  if (req.status === 'draft' && rel.requester) return { label: 'Finish and submit', kind: 'finish' };
  if (q > 0 || (req.status === 'needs_info' && (req.awaiting_email || req.requester_email) === me.email))
    return { label: `Answer ${q > 1 ? q + ' questions' : '1 question'}`, kind: 'answer' };
  if (req.status === 'in_review' && rel.requester) return { label: 'Review the work', kind: 'review' };
  if ((req.status === 'rejected' || req.status === 'vetoed') && rel.requester) return { label: 'Revise and resubmit', kind: 'revise' };
  if (req.status === 'final_review' && !rel.requester && rel.final_reviewer) return { label: 'Final review', kind: 'final_review' };
  if (req.status === 'pending_approval' && rel.approver && !rel.requester) return { label: 'Approve or decline', kind: 'approve' };
  // Media releases: the requester adds one when asked; the assignee (or a lead, while nobody is assigned) checks it.
  const openReq = STATUSES[req.status]?.open && req.status !== 'draft';
  if (openReq && rel.requester && req.release_state === 'changes') return { label: 'Add a different media release', kind: 'release' };
  if (openReq && rel.requester && req.release_state === 'needed') return { label: 'Add the media release', kind: 'release' };
  if (
    openReq &&
    !rel.requester &&
    req.release_state === 'uploaded' &&
    req.status !== 'pending_approval' &&
    (rel.assignee || (!req.assignee_email && rel.lead))
  )
    return { label: 'Check the media release', kind: 'check_release' };
  // Someone asked for an update: a reply comes before starting (the approver approves first, above).
  if (req.followup_open && (rel.assignee || (!req.assignee_email && rel.lead) || (req.status === 'pending_approval' && rel.approver)))
    return { label: 'Reply to follow-up', kind: 'reply' };
  if (req.status === 'approved' && rel.assignee && !releaseBlocks(req)) return { label: 'Start work', kind: 'start' };
  if (quiet && !req.followup_open) return { label: 'Ask for an update', kind: 'follow_up' };
  return null;
}

/**
 * Working days since the last update from someone other than the requester, when that is at least `staleDays` and
 * the request is with the approver or marketing; otherwise 0. `last_update_at`: the latest event or visible comment by
 * anyone but the requester (the API sends it), falling back to when it was submitted.
 * @param {any} req
 * @param {number} staleDays
 * @param {string} todayYmd
 * @param {(a: string, b: string) => number} businessDaysBetween
 */
export function quietDays(req, staleDays, todayYmd, businessDaysBetween) {
  if (!STALE_STATUSES.includes(req.status)) return 0;
  const since = (req.last_update_at || req.submitted_at || '').slice(0, 10);
  if (!since) return 0;
  const n = businessDaysBetween(since, todayYmd);
  return n >= staleDays ? n : 0;
}

// ------------------------------------------------------------------ projects
// A project belongs to its creator (owner) and the people they invite (members). Members see every submitted request
// in it, add requests to it and comment; they can't act on someone else's request. The marketing team, leads and
// admins see every project. Everyone else gets a 404.
/** Who sees a project: its owner, its members, and the marketing team (leads and admins included). */
export function canViewProject(me, project, isMember = false) {
  if (!project) return false;
  if (project.owner_email === me.email) return true;
  return me.active !== false && (isMember || atLeast(me.role, 'marketing'));
}
/** Who changes a project (name, date, description, archive): its owner while active, and leads. */
export function canEditProject(me, project) {
  if (!project || me.active === false) return false;
  return project.owner_email === me.email || atLeast(me.role, 'lead');
}
/** Who invites and removes members: the owner and leads. A member may remove themselves (leave). */
export function canManageMembers(me, project) {
  return canEditProject(me, project);
}
/**
 * Who puts a request in a project (or takes it out): the request's requester, into their own projects, while they
 * can edit the brief; marketing, into any project, while the request is open.
 */
export function canFileRequest(me, req, project, isMember = false) {
  if (me.active === false) return false;
  const rel = relation(me, req);
  if (rel.marketing) return !!STATUSES[req.status]?.open;
  return rel.requester && !!STATUSES[req.status]?.open && (!project || project.owner_email === me.email || isMember);
}

/**
 * Where a request stands, as one short tag for lists (My requests, Following, Your work), and an optional flag.
 * @returns {{ tag: string, tone: string, flag?: string }}
 */
export function stageTag(me, req) {
  const rel = relation(me, req);
  const mine =
    Number(req.my_questions || 0) > 0 || (req.status === 'needs_info' && (req.awaiting_email || req.requester_email) === me.email);
  const flag = req.overdue ? 'Overdue' : req.quiet_days ? `No update for ${req.quiet_days} days` : undefined;
  if (mine) return { tag: 'Question for you', tone: 'warn', flag };
  /** @type {Record<string, [string, string]>} */
  const by = {
    draft: ['Draft', 'muted'],
    pending_approval: ['Awaiting approval', 'wait'],
    rejected: ['Not approved', 'bad'],
    final_review: ['In final review', 'wait'],
    vetoed: ['Vetoed', 'bad'],
    needs_info: ['Question for the requester', 'warn'],
    approved: ['Queued', 'info'],
    in_progress: ['In progress', 'go'],
    on_hold: ['On hold', 'muted'],
    in_review: [rel.requester ? 'Ready for your review' : 'In review', 'review'],
    completed: ['Delivered', 'done'],
    cancelled: ['Cancelled', 'muted'],
  };
  const [tag, tone] = by[req.status] || [req.status, 'muted'];
  return { tag, tone, flag };
}
/** Which of the three groups a request belongs in: 'drafts' | 'progress' | 'delivered'. */
export const groupOf = (req) =>
  req.status === 'draft' ? 'drafts' : ['completed', 'cancelled'].includes(req.status) ? 'delivered' : 'progress';

// ------------------------------------------------------------------ media releases
// Work that makes new photos or video (MEDIA_RELEASE_RULES in catalog.js) needs signed media releases. The requester
// uploads them (or says no identifiable people or private locations appear); a marketing lead or admin, or the
// assignee, checks them. Work can't start, be sent for review or be marked delivered until they are verified, and the
// Yondr Tasks project waits too (src/lib/tasks.ts). README "Media releases".
//   requests.release_state: null (not needed) | needed | uploaded (awaiting check) | verified | changes (needs a
//     different release) | none (no identifiable people; flagged, no check needed)
//   requests.release_required: 1 when submitted under these rules (blocking), 0 not needed, NULL = submitted before
//     (in flight: a gentle prompt, never blocking).
export const RELEASE_STATES = {
  needed: { label: 'Media release: needed', short: 'Release needed', tone: 'warn' },
  uploaded: { label: 'Media release: uploaded – awaiting check', short: 'Release awaiting check', tone: 'wait' },
  verified: { label: 'Media release: verified', short: 'Release verified', tone: 'done' },
  changes: { label: 'Media release: needs a different release', short: 'Different release needed', tone: 'bad' },
  none: { label: 'Media release: no identifiable people', short: 'No identifiable people', tone: 'muted' },
};
// Actions that wait for a verified release.
export const RELEASE_GATED = ['start', 'deliver', 'complete'];

/**
 * The release state from its parts. Pure.
 * @param {{ needed: boolean, none?: boolean, files?: number, confirmed?: boolean, review?: string | null }} p
 * @returns {null | 'needed' | 'uploaded' | 'verified' | 'changes' | 'none'}
 */
export function releaseStateOf({ needed, none = false, files = 0, confirmed = false, review = null }) {
  if (!needed) return null;
  if (review === 'changes') return 'changes';
  if (none) return 'none';
  if (files > 0 && confirmed) return review === 'verified' ? 'verified' : 'uploaded';
  return 'needed';
}

/** Does this request wait for its media release before work starts or is delivered? Older requests never do. */
export function releaseBlocks(req) {
  return Number(req.release_required) === 1 && ['needed', 'uploaded', 'changes'].includes(req.release_state);
}
/** In flight from before the rule: a release would be good, but nothing waits for it. */
export function releaseLegacy(req) {
  return req.release_required == null && req.status !== 'draft' && ['needed', 'uploaded', 'changes'].includes(req.release_state);
}

/**
 * Who sees the signed releases (they hold personal data): the requester, the approver, the assignee, and marketing
 * leads and admins. Never the rest of the marketing team, followers or project collaborators.
 */
export function canSeeReleases(me, req) {
  const rel = relation(me, req);
  return rel.requester || rel.approver || rel.assignee || rel.lead;
}
/** Who adds releases (or says none are needed): the requester while the request is open; the assignee and leads too. */
export function canEditReleases(me, req) {
  if (me.active === false || !STATUSES[req.status]?.open) return false;
  const rel = relation(me, req);
  return rel.requester || (req.status !== 'draft' && (rel.assignee || rel.lead));
}
/** Who checks them ("Release verified" / "Needs a different release"): a marketing lead or admin, or the assignee; never on their own request. */
export function canCheckReleases(me, req) {
  if (me.active === false || req.status === 'draft' || !STATUSES[req.status]?.open) return false;
  const rel = relation(me, req);
  return !rel.requester && (rel.lead || (rel.assignee && atLeast(me.role, 'marketing')));
}
