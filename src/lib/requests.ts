// Shared request helpers: loading, permission checks, participants, the event log and per-type settings.

import { TYPE_BY_ID } from '../../public/js/shared/catalog.js';
import { canView, OPEN_STATUSES, processSettings, virtualStatus } from '../../public/js/shared/workflow.js';
import { finalReviewConfig } from '../../public/js/shared/final-review.js';
import { fail, now, today } from './http';
import { nameFromEmail, type Me } from './users';
import { quietly, retry } from './resilience';

export interface Req {
  id: number;
  ref: string;
  type_id: string;
  category_id: string;
  title: string;
  status: string;
  prior_status: string | null;
  priority: string;
  is_rush: number;
  rush_reason: string | null;
  estimated_date: string | null;
  first_estimate_date: string | null;
  estimate_note: string | null;
  estimated_at: string | null;
  requester_email: string;
  approver_email: string | null;
  assignee_email: string | null;
  awaiting_email: string | null;
  department: string | null;
  due_date: string | null;
  brief: string;
  brief_score: number;
  links: string;
  revision_count: number;
  rating: number | null;
  rating_comment: string | null;
  created_at: string;
  updated_at: string;
  submitted_at: string | null;
  decided_at: string | null;
  approved_at: string | null;
  assigned_at: string | null;
  started_at: string | null;
  first_response_at: string | null;
  first_delivery_at: string | null;
  completed_at: string | null;
  closed_at: string | null;
  project_id?: number | null;
  // Final review (migration 0012; workflow.js virtualStatus): `status` is what people see, `stored_status` the column.
  stored_status?: string;
  final_review?: string | null;
  final_review_at?: string | null;
  final_review_by?: string | null;
  final_review_day?: string | null;
  final_review_closes_at?: string | null;
  final_decided_by?: string | null;
  final_decided_at?: string | null;
  veto_reason?: string | null;
}

export interface TypeSetting {
  type_id: string;
  enabled: number;
  default_assignee: string | null;
  lead_days: number | null;
  requires_approval: number | null;
}

export const refOf = (id: number) => `MR-${1000 + id}`;

/** Load a request by its ref (MR-1001) or numeric id, or 404. */
export async function load(env: Env, refOrId: string | number): Promise<Req> {
  const q =
    typeof refOrId === 'number' || /^\d+$/.test(String(refOrId))
      ? env.DB.prepare('SELECT * FROM requests WHERE id = ?').bind(Number(refOrId))
      : env.DB.prepare('SELECT * FROM requests WHERE ref = ?').bind(String(refOrId).toUpperCase());
  const r = await q.first<Req>();
  if (!r) fail(404, 'We couldn’t find that request.');
  return withStatus(r);
}

/** A stored row as people see it: final_review and vetoed are views of two stored statuses (workflow.js). */
export function withStatus<T extends { status: string; final_review?: string | null }>(row: T): T & { stored_status: string } {
  return { ...row, stored_status: row.status, status: virtualStatus(row) };
}

export async function isWatcher(env: Env, id: number, email: string) {
  return !!(await env.DB.prepare('SELECT 1 FROM watchers WHERE request_id = ? AND email = ?').bind(id, email).first());
}

/** Load a request the person may see, or 404 (not 403, so refs can't be probed). */
export async function loadVisible(env: Env, me: Me, ref: string): Promise<Req> {
  const r = await load(env, ref);
  if (!canView(me, r, await isWatcher(env, r.id, me.email), await isCollaborator(env, r, me.email)))
    fail(404, 'We couldn’t find that request.');
  return r;
}

/** Is the request in a project this person owns or was invited to (and so may see and comment on it)? */
export async function isCollaborator(env: Env, r: Pick<Req, 'project_id'>, email: string): Promise<boolean> {
  if (!r.project_id) return false;
  const row = await env.DB.prepare(
    `SELECT 1 AS ok FROM projects p WHERE p.id = ?1 AND (p.owner_email = ?2
       OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.email = ?2))`,
  )
    .bind(r.project_id, email)
    .first();
  return !!row;
}

/** Everyone involved: requester, approver, assignee and watchers. */
export async function participants(env: Env, r: Req): Promise<string[]> {
  // Used to address notifications after a change is saved: retried, and without watchers if D1 still fails.
  const results = await quietly(
    'watchers',
    () =>
      retry(() => env.DB.prepare('SELECT email FROM watchers WHERE request_id = ?').bind(r.id).all<{ email: string }>(), {
        label: 'watchers',
      }).then((x) => x.results),
    [] as { email: string }[],
  );
  return [
    ...new Set([r.requester_email, r.approver_email, r.assignee_email, ...results.map((w) => w.email)].filter((e): e is string => !!e)),
  ];
}

/**
 * Who may be @mentioned on a request (README "Emails"): people who can already see it — everyone involved, the
 * project's owner and members, and the marketing team. Internal notes: the marketing team only. Names for the composer.
 */
export async function mentionable(env: Env, r: Req, internal = false): Promise<{ email: string; name: string; team: boolean }[]> {
  const team = await env.DB.prepare("SELECT email, name FROM users WHERE active = 1 AND role IN ('marketing','lead','admin')").all<{
    email: string;
    name: string | null;
  }>();
  const teamSet = new Set(team.results.map((u) => u.email));
  let emails = [...teamSet];
  if (!internal) {
    const project = r.project_id
      ? (
          await env.DB.prepare(
            'SELECT owner_email AS email FROM projects WHERE id = ?1 UNION SELECT email FROM project_members WHERE project_id = ?1',
          )
            .bind(r.project_id)
            .all<{ email: string }>()
        ).results.map((x) => x.email)
      : [];
    emails = [...(await participants(env, r)), ...project, ...emails];
  }
  const list = [...new Set(emails.filter(Boolean))];
  const names: Record<string, string> = {};
  const gone = new Set<string>();
  for (let i = 0; i < list.length; i += 90) {
    const chunk = list.slice(i, i + 90);
    const { results } = await env.DB.prepare(`SELECT email, name, active FROM users WHERE email IN (${chunk.map(() => '?').join(',')})`)
      .bind(...chunk)
      .all<{ email: string; name: string | null; active: number }>();
    for (const u of results) {
      if (!u.active) gone.add(u.email);
      if (u.name) names[u.email] = u.name;
    }
  }
  return list.filter((e) => !gone.has(e)).map((email) => ({ email, name: names[email] || nameFromEmail(email), team: teamSet.has(email) }));
}

export async function logEvent(
  env: Env,
  r: Pick<Req, 'id'>,
  actor: string,
  action: string,
  from: string | null,
  to: string | null,
  detail: Record<string, unknown> = {},
) {
  // The timeline entry follows the change it records: a failure is logged and never fails the change.
  await quietly('timeline event', () =>
    env.DB.prepare(
      'INSERT INTO events (request_id, actor_email, action, from_status, to_status, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(r.id, actor, action, from, to, JSON.stringify(detail).slice(0, 8000), now())
      .run(),
  );
}

export async function typeSettings(env: Env): Promise<Record<string, TypeSetting>> {
  const { results } = await env.DB.prepare('SELECT * FROM type_settings').all<TypeSetting>();
  return Object.fromEntries(results.map((s) => [s.type_id, s]));
}

/** A type's effective settings: the catalog's defaults, overridden by what admins set. */
export function effective(typeId: string, s?: TypeSetting) {
  const t = TYPE_BY_ID[typeId];
  return {
    enabled: s ? !!s.enabled : true,
    requiresApproval: s && s.requires_approval !== null ? !!s.requires_approval : !!t?.requiresApproval,
    defaultAssignee: s?.default_assignee || null,
  };
}

/** The process settings (PROCESS_SETTINGS in workflow.js): what admins stored in D1 `settings`, over the defaults. */
export async function processConfig(env: Env): Promise<Record<string, any>> {
  const { results } = await env.DB.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  return processSettings(Object.fromEntries(results.map((s) => [s.key, s.value])));
}

/** The final review settings (shared/final-review.js finalReviewConfig): reviewers, time zone, send and close hours. */
export async function finalReviewSettings(env: Env) {
  return finalReviewConfig(await processConfig(env));
}

/** Overdue: still with marketing (or waiting on approval or an answer) after the due date. */
export function isOverdue(r: Pick<Req, 'status' | 'due_date'>) {
  return (
    !!r.due_date &&
    r.due_date < today() &&
    ['pending_approval', 'final_review', 'needs_info', 'approved', 'in_progress', 'on_hold'].includes(r.status)
  );
}

export const isOpen = (status: string) => OPEN_STATUSES.includes(status);

/** Mark marketing's first response after approval (for the response-time report). */
export async function touchFirstResponse(env: Env, me: Me, r: Req) {
  if (r.first_response_at || !r.approved_at) return;
  if (!['marketing', 'lead', 'admin'].includes(me.role) || me.email === r.requester_email) return;
  // Report bookkeeping: never fails the change that triggered it.
  await quietly('first response', () =>
    env.DB.prepare('UPDATE requests SET first_response_at = ? WHERE id = ? AND first_response_at IS NULL').bind(now(), r.id).run(),
  );
}
