// The Yondr home's hub (overyondrdev.com, handbook 02 "Hub API"): what this portal tells the Dev Portal about one person.
//
//   GET /api/hub/summary          { portal, role, unread, counts, needs_you: [item] (≤ 10), mine: [item] (≤ 10) }
//   GET /api/hub/search?q=        { results: [{ type, id, title, subtitle, url }] (≤ 8) }
//   item = { id, kind, title, url, stage, label, at, due?, from?, action? }
//
// Reachable ONLY through the named entrypoint `Hub` (src/index.ts exports it): Cloudflare routes the public hostname
// to the default export, so a Worker needs a service binding with { entrypoint: "Hub" } to call this at all; the
// public /api/hub/* answers 404. The Dev Portal forwards the person's own yondr_session and nothing else, so this
// answers as that person and only with what they may open here (the same rules as Home and the request page).
// Read only: no writes, no notifications marked read.
import { canView, STATUSES } from '../../public/js/shared/workflow.js';
import { home } from '../api/requests';
import { identify } from './access';
import { json } from './http';
import { isLead, isMarketing, signIn, type Me } from './users';
import { finalReviewSettings } from './requests';

/** The URL without trailing slashes (a loop, not a regex: no slow backtracking on odd input). */
const noSlash = (u: unknown): string => {
  let s = String(u);
  while (s.endsWith('/')) s = s.slice(0, -1);
  return s;
};
const MAX = 10;
const app = (env: Env) => noSlash(env.APP_URL || 'https://requests.overyondrdev.com');
const requestUrl = (env: Env, ref: string) => `${app(env)}/requests/${encodeURIComponent(ref)}`;

/** Where a request sits on the home's flow (Request → Approval → Tasks → Review → Library). Pure. */
export function stageOf(status: string): string {
  if (status === 'pending_approval' || status === 'final_review') return 'approval';
  if (status === 'in_progress' || status === 'on_hold') return 'tasks';
  if (status === 'in_review') return 'review';
  if (status === 'completed') return 'library';
  return 'request';
}

/** What a waiting request asks of this person, from Home's "waiting on me" row. Pure. */
export function needOf(
  me: { email: string; final_reviewer?: boolean },
  r: any,
): { kind: string; stage: string; action: string; label: string } {
  if (r.my_questions > 0) return { kind: 'question', stage: 'request', action: 'Answer', label: 'A question for you' };
  if (r.status === 'final_review' && me.final_reviewer && r.requester_email !== me.email)
    return { kind: 'final_review', stage: 'approval', action: 'Review', label: 'Final review' };
  if (r.status === 'pending_approval' && r.approver_email === me.email)
    return { kind: 'approval', stage: 'approval', action: 'Approve', label: 'Needs your approval' };
  if (r.status === 'in_review' && r.requester_email === me.email)
    return { kind: 'round', stage: 'review', action: 'Review', label: 'Ready for your review' };
  if (r.status === 'needs_info') return { kind: 'question', stage: 'request', action: 'Answer', label: 'A question for you' };
  if (r.status === 'rejected' && r.requester_email === me.email)
    return { kind: 'returned', stage: 'request', action: 'Open', label: 'Sent back to you' };
  return {
    kind: 'assigned',
    stage: stageOf(r.status),
    action: 'Open',
    label: STATUSES[r.status as keyof typeof STATUSES]?.label || r.status,
  };
}

async function person(request: Request, env: Env): Promise<Me | null> {
  const who = await identify(request, env);
  if ('error' in who) return null;
  const me = await signIn(env, who.email);
  me.final_reviewer = me.active && (await finalReviewSettings(env)).reviewers.includes(me.email);
  return me;
}

export async function hubSummary(env: Env, me: Me) {
  const data: any = await (await home(env, me)).json();
  const needs = (data.waiting as any[]).map((r) => {
    const n = needOf(me, r);
    return {
      id: r.ref,
      kind: n.kind,
      title: r.title,
      url: requestUrl(env, r.ref),
      stage: n.stage,
      label: n.label,
      action: n.action,
      at: r.updated_at,
      due: r.due_date || null,
      from: n.kind === 'approval' || n.kind === 'final_review' ? r.requester_email : null,
    };
  });
  // Release checks (marketing leads and admins): signed media releases uploaded and waiting to be checked.
  let releases: any[] = [];
  if (isLead(me) && me.active) {
    releases = (
      await env.DB.prepare(
        `SELECT ref, title, updated_at, due_date FROM requests WHERE release_state = 'uploaded' AND status NOT IN ('draft','completed','cancelled')
          ORDER BY updated_at LIMIT 20`,
      ).all<any>()
    ).results;
    const seen = new Set(needs.map((n) => n.id));
    for (const r of releases)
      if (!seen.has(r.ref))
        needs.push({
          id: r.ref,
          kind: 'release_check',
          title: r.title,
          url: requestUrl(env, r.ref),
          stage: 'approval',
          label: 'Media release to check',
          action: 'Check',
          at: r.updated_at,
          due: r.due_date || null,
          from: null,
        });
  }
  const mine = (data.mine as any[])
    .filter((r) => r.status !== 'cancelled')
    .slice(0, MAX)
    .map((r) => ({
      id: r.ref,
      kind: 'request',
      title: r.title,
      url: requestUrl(env, r.ref),
      stage: stageOf(r.status),
      label: r.status === 'in_review' ? 'Ready for your review' : r.status_label,
      at: r.updated_at,
      due: r.due_date || null,
    }));
  const unread = await env.DB.prepare('SELECT COUNT(*) AS n FROM notifications WHERE email = ? AND read_at IS NULL')
    .bind(me.email)
    .first<{ n: number }>();
  const count = (k: string) => needs.filter((n) => n.kind === k).length;
  return {
    portal: 'requests',
    role: me.active ? me.role : 'requester',
    unread: unread?.n || 0,
    counts: {
      needs_you: needs.length,
      mine: data.mine.length,
      approvals: count('approval'),
      final_review: count('final_review'),
      rounds: count('round'),
      release_checks: count('release_check'),
      questions: count('question'),
      ...(isMarketing(me) && data.team ? { team_active: data.team.active || 0, team_unassigned: data.team.unassigned || 0 } : {}),
    },
    needs_you: needs.slice(0, MAX),
    mine,
  };
}

/** Requests this person may open whose reference or title matches. ≤ 8, newest first. */
export async function hubSearch(env: Env, me: Me, q: string) {
  const text = String(q || '')
    .trim()
    .slice(0, 100);
  if (text.length < 2) return { results: [] };
  const like = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const { results } = await env.DB.prepare(
    `SELECT r.*,
        EXISTS (SELECT 1 FROM watchers w WHERE w.request_id = r.id AND w.email = ?1) AS is_watcher,
        (r.project_id IS NOT NULL AND r.project_id IN (SELECT id FROM projects WHERE owner_email = ?1 UNION SELECT project_id FROM project_members WHERE email = ?1)) AS is_collab
       FROM requests r
      WHERE (r.ref LIKE ?2 ESCAPE '\\' OR r.title LIKE ?2 ESCAPE '\\') AND r.status <> 'cancelled'
        AND (r.requester_email = ?1 OR r.approver_email = ?1 OR r.assignee_email = ?1 OR ?3 = 1 OR (?4 = 1 AND r.final_review_at IS NOT NULL)
          OR EXISTS (SELECT 1 FROM watchers w WHERE w.request_id = r.id AND w.email = ?1)
          OR r.project_id IN (SELECT id FROM projects WHERE owner_email = ?1 UNION SELECT project_id FROM project_members WHERE email = ?1))
      ORDER BY r.updated_at DESC LIMIT 40`,
  )
    .bind(me.email, like, isMarketing(me) && me.active ? 1 : 0, me.final_reviewer ? 1 : 0)
    .all<any>();
  const pending = (r: any) => (r.status === 'pending_approval' && r.final_review === 'review' ? 'final_review' : r.status);
  return {
    results: results
      .map((r) => ({ ...r, status: pending(r) }))
      .filter((r) => canView(me, r, !!r.is_watcher, !!r.is_collab))
      .slice(0, 8)
      .map((r) => ({
        type: 'request',
        id: r.ref,
        title: r.title,
        url: requestUrl(env, r.ref),
        subtitle: `${r.ref} · ${r.status === 'in_review' ? 'Ready for your review' : STATUSES[r.status as keyof typeof STATUSES]?.label || r.status}`,
      })),
  };
}

/** The `Hub` entrypoint's fetch: sign-in from the forwarded cookie, GET only, two paths, everything else 404. */
export async function hubFetch(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const nocache = (r: Response) => (r.headers.set('cache-control', 'private, no-store'), r);
  if (request.method !== 'GET' || !['/api/hub/summary', '/api/hub/search'].includes(url.pathname)) return json({ error: 'Not found' }, 404);
  try {
    const me = await person(request, env);
    if (!me) return nocache(json({ error: 'Please sign in with your Yondr Google account.' }, 401));
    if (url.pathname === '/api/hub/summary') return nocache(json(await hubSummary(env, me)));
    return nocache(json(await hubSearch(env, me, url.searchParams.get('q') || '')));
  } catch (e) {
    console.error('hub failed', url.pathname, e);
    return nocache(json({ error: 'Something went wrong.' }, 500));
  }
}

export const HUB_PREFIX = '/api/hub/';
