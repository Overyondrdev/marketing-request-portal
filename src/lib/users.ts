// People and roles.
//   requester  everyone at Yondr: request work, answer questions, review and accept deliverables
//   marketing  + see every request, pick up and produce work, ask questions, deliver, internal notes
//   lead       + approve on anyone's behalf, assign and reassign, routing per request type, reports
//   admin      + people and roles, request-type settings
// Approval is not a role: anyone marked as an approver (managers), and marketing leads and admins, can be chosen to
// approve a request (allowedApprover). Owners (OWNER_EMAILS secret) are always admins and approvers, and can't be
// changed or deactivated from the portal. A deactivated person keeps only their own requests (read-only): no role,
// no approver flag, no actions.

import { atLeast } from '../../public/js/shared/workflow.js';
import { emailChoices, parseMutes } from '../../public/js/shared/alerts.js';
import { now } from './http';
import { quietly, retry } from './resilience';

export type Role = 'requester' | 'marketing' | 'lead' | 'admin';
export interface Me {
  email: string;
  name: string | null;
  role: Role;
  owner: boolean;
  is_approver: boolean;
  // "No approval needed" (People & routing; users.no_approval): their requests skip approval (workflow.js skipsApproval).
  no_approval: boolean;
  // "Their requests are approved by" (People & routing; users.approver_email, migration 0021): wins over the manager.
  approver_email: string | null;
  // "Approvals go straight to work (no final review)" (People & routing; users.skip_final_review).
  skip_final_review: boolean;
  active: boolean;
  department: string | null;
  manager_email: string | null;
  manager_approved_at?: string | null;
  title: string | null;
  vertical: string | null;
  vertical_source?: string | null;
  department_source?: string | null;
  region: string | null;
  territory?: string | null;
  profile_confirmed_at: string | null;
  email_updates: boolean;
  // Settings → Email and alerts (README "Emails"; public/js/shared/alerts.js).
  email_prefs: EmailPrefs;
  tour_done_at: string | null;
  first_visit: boolean;
  // Named in Process → Final reviewers (set per request in src/index.ts; workflow.js relation()).
  final_reviewer?: boolean;
}

export interface EmailPrefs {
  // Settings → Email settings (public/js/shared/alerts.js emailChoices; handbook 06 "Email settings: each person chooses").
  asks_mode: 'now' | 'twice'; // asked to act: never off
  mentions_mode: 'now' | 'hourly' | 'daily' | 'weekly' | 'off';
  other_mode: 'off' | 'daily' | 'weekly'; // everything else
  roundup_hour: number; // 8-18, Eastern
  roundup_day: number; // 0-6 (Sunday = 0), for weekly roundups
  roundup_workdays: boolean; // roundups only on working days
  mutes: string[]; // bell groups turned off
  // Read-only summaries for older pages: mentions emailed at all, asks always, everything else in a roundup.
  mentions: boolean;
  asks: true;
  summary: boolean;
}

/** A users row → the person's email and alert choices (older choices mapped over; the rule's defaults otherwise). */
export function emailPrefs(row: any): EmailPrefs {
  const c = emailChoices(row) as Omit<EmailPrefs, 'mutes' | 'mentions' | 'asks' | 'summary'>;
  return { ...c, mutes: parseMutes(row?.alert_mutes), mentions: c.mentions_mode !== 'off', asks: true, summary: c.other_mode !== 'off' };
}

export function owners(env: Env): string[] {
  return (env.OWNER_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/** A readable name from an email when the person hasn't set one: jane.doe@… → Jane Doe. */
export function nameFromEmail(email: string): string {
  return email
    .split('@')[0]
    .split(/[._-]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
}

/**
 * Record the visit and return who this is. Creates the person's row on first sign-in. Every API request starts here,
 * so a passing D1 hiccup is retried (the upsert is idempotent: it only creates the row or moves last_seen_at), and if
 * the write still fails, the person's existing row is read instead (the visit just isn't recorded).
 */
export async function signIn(env: Env, email: string): Promise<Me> {
  const ts = now();
  const own = owners(env).includes(email);
  try {
    return toMe(env, await retry(() => upsertVisit(env, email, own, ts), { label: 'sign-in' }));
  } catch (e) {
    const row = await retry(() => env.DB.prepare('SELECT *, 0 AS first_visit FROM users WHERE email = ?').bind(email).first<any>(), {
      label: 'sign-in read',
    });
    if (!row) throw e;
    console.error('sign-in: visit not recorded; serving from the existing row', String((e as Error)?.message || e));
    return toMe(env, row);
  }
}

async function upsertVisit(env: Env, email: string, own: boolean, ts: string) {
  const row = await env.DB.prepare(
    `INSERT INTO users (email, name, role, is_approver, first_seen_at, last_seen_at, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?5, ?5)
     ON CONFLICT(email) DO UPDATE SET last_seen_at = excluded.last_seen_at,
       first_seen_at = COALESCE(users.first_seen_at, excluded.first_seen_at)
     RETURNING *, (first_seen_at = last_seen_at) AS first_visit`,
  )
    .bind(email, nameFromEmail(email), own ? 'admin' : 'requester', own ? 1 : 0, ts)
    .first<any>();
  if (!row) throw new Error('sign-in upsert returned no row');
  return row;
}

function toMe(env: Env, row: any): Me {
  const own = owners(env).includes(row.email);
  // Deactivated: the stored role and approver flag no longer count (deactivating also resets them; see savePerson).
  const active = own || row.active !== 0;
  return {
    email: row.email,
    name: row.name,
    role: own ? 'admin' : active ? row.role : 'requester',
    owner: own,
    is_approver: own || (active && !!row.is_approver),
    no_approval: active && !!row.no_approval,
    approver_email: active ? row.approver_email || null : null,
    skip_final_review: active && !!row.skip_final_review,
    active,
    department: row.department,
    manager_email: row.manager_email,
    manager_approved_at: row.manager_approved_at ?? null,
    title: row.title,
    vertical: row.vertical ?? null,
    vertical_source: row.vertical_source ?? null,
    department_source: row.department_source ?? null,
    region: row.region ?? null,
    territory: row.territory ?? null,
    profile_confirmed_at: row.profile_confirmed_at ?? null,
    email_updates: !!row.email_updates,
    email_prefs: emailPrefs(row),
    tour_done_at: row.tour_done_at,
    first_visit: !!row.first_visit,
  };
}

export const isMarketing = (me: { role: string }) => atLeast(me.role, 'marketing');
export const isLead = (me: { role: string }) => atLeast(me.role, 'lead');
export const isAdmin = (me: { role: string }) => atLeast(me.role, 'admin');

/** Marketing leads and admins (incl. owners): they triage unassigned work. */
export async function leads(env: Env): Promise<string[]> {
  // Used to address notifications after a change is saved: retried, and if D1 still fails, the owners alone are told.
  const results = await quietly(
    'leads',
    () =>
      retry(() => env.DB.prepare("SELECT email FROM users WHERE role IN ('lead', 'admin') AND active = 1").all<{ email: string }>(), {
        label: 'leads',
      }).then((r) => r.results),
    [] as { email: string }[],
  );
  return [...new Set([...owners(env), ...results.map((r) => r.email)])];
}

/** Names for a set of emails, for display. */
export async function namesFor(env: Env, emails: (string | null | undefined)[]): Promise<Record<string, string>> {
  const list = [...new Set(emails.filter((e): e is string => !!e))];
  const out: Record<string, string> = {};
  for (const e of list) out[e] = nameFromEmail(e);
  if (!list.length) return out;
  for (let i = 0; i < list.length; i += 90) {
    const chunk = list.slice(i, i + 90);
    const { results } = await env.DB.prepare(`SELECT email, name FROM users WHERE email IN (${chunk.map(() => '?').join(',')})`)
      .bind(...chunk)
      .all<{ email: string; name: string | null }>();
    for (const r of results) if (r.name) out[r.email] = r.name;
  }
  return out;
}

/** Make sure a person exists (e.g. an approver who hasn't signed in yet), so they can be notified and named. */
export async function ensureUser(env: Env, email: string, addedBy: string) {
  const ts = now();
  await env.DB.prepare(
    `INSERT INTO users (email, name, role, added_by, created_at, updated_at) VALUES (?1, ?2, 'requester', ?3, ?4, ?4)
     ON CONFLICT(email) DO NOTHING`,
  )
    .bind(email, nameFromEmail(email), addedBy, ts)
    .run();
}

/** The audit entry follows the change it records: a failure is logged and never fails the change. */
export async function audit(env: Env, actor: string, action: string, target: string | null, detail: unknown = {}) {
  await quietly('audit', () =>
    env.DB.prepare('INSERT INTO audit (actor_email, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(actor, action, target, JSON.stringify(detail).slice(0, 8000), now())
      .run(),
  );
}

/**
 * Why this person can't be chosen as a request's approver, or null if they can: they must be active and marked as an
 * approver, or a marketing lead or admin (who approve on anyone's behalf), or an owner.
 */
export async function approverProblem(env: Env, email: string): Promise<string | null> {
  if (owners(env).includes(email)) return null;
  const u = await env.DB.prepare('SELECT name, role, is_approver, active FROM users WHERE email = ?')
    .bind(email)
    .first<{ name: string | null; role: string; is_approver: number; active: number }>();
  const who = u?.name || nameFromEmail(email);
  if (u && u.active === 0) return `${who} no longer uses the portal. Choose someone else to approve this.`;
  if (u && (u.is_approver || atLeast(u.role, 'lead'))) return null;
  return `${who} isn’t set up to approve requests. Choose someone marked as an approver (usually your manager), or ask a marketing lead to mark them as one.`;
}

/** Is this person active (or an owner)? Unknown people count as inactive. */
export async function isActivePerson(env: Env, email: string): Promise<boolean> {
  if (owners(env).includes(email)) return true;
  const u = await env.DB.prepare('SELECT active FROM users WHERE email = ?').bind(email).first<{ active: number }>();
  return !!u && u.active !== 0;
}
