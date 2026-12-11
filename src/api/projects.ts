// Projects (several requests that belong together, e.g. "Back-to-school 2027") and "Your work": the right-hand tracker
// of everything a person has going on, grouped by project, with what waits on them pinned at the top.
//
// Who sees what (workflow.js, enforced here): a requester sees their own projects; the marketing team, leads and
// admins see every project. Inside a project, each request is still shown only to people who may see it (canView).

import { AUDIENCES } from '../../public/js/shared/catalog.js';
import {
  canEditProject,
  canManageMembers,
  canView,
  canViewProject,
  nextAction,
  statusSql,
  STATUSES,
} from '../../public/js/shared/workflow.js';
import { body, fail, isEmail, json, now, parse, str, ymd } from '../lib/http';
import { allowedDomain } from '../lib/access';
import { notify } from '../lib/notify';
import { isOverdue, processConfig } from '../lib/requests';
import { ensureUser, isLead, isMarketing, namesFor, type Me } from '../lib/users';
import { LIST_COLUMNS, MY_QUESTIONS, summary } from './requests';

export const projectRef = (id: number) => `PJ-${100 + id}`;

/** A project by its ref (PJ-101), or 404. */
export async function loadProject(env: Env, ref: string): Promise<any> {
  const p = await env.DB.prepare('SELECT * FROM projects WHERE ref = ?').bind(String(ref).toUpperCase()).first<any>();
  if (!p) fail(404, 'We couldn’t find that project.');
  return p;
}
/** Was this person invited to the project? (Its owner isn't a member row; canViewProject covers the owner.) */
export async function isProjectMember(env: Env, project: any, email: string): Promise<boolean> {
  if (!project) return false;
  return !!(await env.DB.prepare('SELECT 1 AS ok FROM project_members WHERE project_id = ? AND email = ?').bind(project.id, email).first());
}
const visibleProject = async (env: Env, me: Me, ref: string) => {
  const p = await loadProject(env, ref);
  const member = await isProjectMember(env, p, me.email);
  if (!canViewProject(me, p, member)) fail(404, 'We couldn’t find that project.');
  return Object.assign(p, { _member: member });
};

function projectOut(p: any, me: Me) {
  return {
    id: p.id,
    ref: p.ref,
    name: p.name,
    description: p.description || '',
    owner_email: p.owner_email,
    event_date: p.event_date,
    audience: parse<string[]>(p.audience, []),
    department: p.department,
    created_at: p.created_at,
    updated_at: p.updated_at,
    archived_at: p.archived_at,
    can_edit: canEditProject(me, p),
  };
}

/** Validate the editable fields of a project from a request body. */
function fields(b: any, partial: boolean) {
  const out: Record<string, unknown> = {};
  if (!partial || 'name' in b) {
    const name = str(b.name, 80);
    if (name.length < 2) fail(400, 'Give the project a name.', { errors: { name: 'Give the project a name.' } });
    out.name = name;
  }
  if ('description' in b) out.description = str(b.description, 1000) || null;
  if ('event_date' in b) {
    const d = b.event_date ? ymd(b.event_date) : null;
    if (b.event_date && !d) fail(400, 'Enter the date as YYYY-MM-DD.');
    out.event_date = d;
  }
  if ('audience' in b) {
    const a = Array.isArray(b.audience) ? b.audience.filter((x: unknown) => AUDIENCES.includes(x as string)) : [];
    out.audience = JSON.stringify([...new Set(a)]);
  }
  return out;
}

// ------------------------------------------------------------------ create / edit
export async function createProject(env: Env, me: Me, request: Request) {
  if (!me.active) fail(403, 'Your account is inactive.');
  const f = fields(await body(request), false);
  const ts = now();
  const row = await env.DB.prepare(
    `INSERT INTO projects (name, description, owner_email, event_date, audience, department, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  )
    .bind(f.name, f.description ?? null, me.email, f.event_date ?? null, f.audience ?? '[]', me.department || null, me.email, ts, ts)
    .first<{ id: number }>();
  await env.DB.prepare('UPDATE projects SET ref = ? WHERE id = ?').bind(projectRef(row!.id), row!.id).run();
  const p = await loadProject(env, projectRef(row!.id));
  return json({ project: projectOut(p, me) }, 201);
}

export async function patchProject(env: Env, me: Me, ref: string, request: Request) {
  const p = await visibleProject(env, me, ref);
  if (!canEditProject(me, p)) fail(403, 'Only the project’s owner or a marketing lead can change it.');
  const b = await body(request);
  const f = fields(b, true);
  if ('archived' in b) f.archived_at = b.archived ? now() : null;
  const cols = Object.keys(f);
  if (cols.length)
    await env.DB.prepare(`UPDATE projects SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .bind(...cols.map((c) => f[c]), now(), p.id)
      .run();
  return getProject(env, me, ref);
}

// ------------------------------------------------------------------ list
/** GET /api/projects?scope=mine|all&owner=&department=&status=open|done|all&q= */
export async function listProjects(env: Env, me: Me, url: URL) {
  const q = url.searchParams;
  const all = q.get('scope') === 'all' && isMarketing(me);
  // ?1 is always the viewer (bound first, so numbered parameters line up).
  const where: string[] = ['?1 IS NOT NULL'];
  const args: unknown[] = [me.email];
  if (!all) where.push('(p.owner_email = ?1 OR p.id IN (SELECT project_id FROM project_members WHERE email = ?1))');
  if (all && q.get('owner')) (where.push(`p.owner_email = ?${args.length + 1}`), args.push(q.get('owner')!.toLowerCase()));
  if (all && q.get('department')) (where.push(`p.department = ?${args.length + 1}`), args.push(q.get('department')));
  const search = str(q.get('q'), 80);
  if (search) (where.push(`p.name LIKE ?${args.length + 1}`), args.push(`%${search.replace(/[%_]/g, '')}%`));
  if (q.get('status') !== 'all') where.push(q.get('status') === 'archived' ? 'p.archived_at IS NOT NULL' : 'p.archived_at IS NULL');
  const { results } = await env.DB.prepare(
    `SELECT p.*,
       (SELECT COUNT(*) FROM requests r WHERE r.project_id = p.id AND r.status NOT IN ('cancelled', 'draft')) AS total,
       (SELECT COUNT(*) FROM requests r WHERE r.project_id = p.id AND r.status = 'completed') AS done,
       (SELECT MIN(r.due_date) FROM requests r WHERE r.project_id = p.id AND r.status NOT IN ('draft','completed','cancelled')) AS next_due,
       (SELECT MAX(r.updated_at) FROM requests r WHERE r.project_id = p.id) AS last_activity
     FROM projects p WHERE ${where.join(' AND ')}
     ORDER BY COALESCE(p.event_date, '9999'), p.id DESC LIMIT 200`,
  )
    .bind(...args)
    .all<any>();
  let items = results.map((p) => ({
    ...projectOut(p, me),
    total: p.total,
    done: p.done,
    next_due: p.next_due,
    last_activity: p.last_activity,
  }));
  const status = q.get('status');
  if (status === 'done') items = items.filter((p) => p.total > 0 && p.done === p.total);
  else if (status === 'open') items = items.filter((p) => !(p.total > 0 && p.done === p.total));
  const names = await namesFor(
    env,
    items.map((p) => p.owner_email),
  );
  return json({ items, names, scope: all ? 'all' : 'mine' });
}

// ------------------------------------------------------------------ one project
export async function getProject(env: Env, me: Me, ref: string) {
  const p = await visibleProject(env, me, ref);
  const stale = (await processConfig(env)).stale_days;
  const { results } = await env.DB.prepare(`SELECT ${LIST_COLUMNS}, ${MY_QUESTIONS} FROM requests WHERE project_id = ?2 ORDER BY id`)
    .bind(me.email, p.id)
    .all<any>();
  // Only requests this person may see (drafts are their requester's alone).
  const watched = new Set(
    (
      await env.DB.prepare(
        'SELECT request_id FROM watchers WHERE email = ? AND request_id IN (SELECT id FROM requests WHERE project_id = ?)',
      )
        .bind(me.email, p.id)
        .all<{ request_id: number }>()
    ).results.map((w) => w.request_id),
  );
  // Members and the owner see every submitted request in the project (collaborators); drafts stay their requester's.
  const inside = p.owner_email === me.email || p._member;
  const requests = results.filter((r) => canView(me, r, watched.has(r.id), inside)).map((r) => summary(r, stale));
  const { results: members } = await env.DB.prepare(
    'SELECT email, added_by, created_at FROM project_members WHERE project_id = ? ORDER BY created_at',
  )
    .bind(p.id)
    .all<any>();
  const ids = requests.map((r) => r.id);
  // One timeline across the project's requests: every action, newest first (internal notes are comments, not here).
  const timeline = ids.length
    ? (
        await env.DB.prepare(
          `SELECT e.id, e.request_id, e.actor_email, e.action, e.from_status, e.to_status, e.detail, e.created_at, r.ref, r.title
           FROM events e JOIN requests r ON r.id = e.request_id WHERE e.request_id IN (${ids.map(() => '?').join(',')})
           ORDER BY e.id DESC LIMIT 80`,
        )
          .bind(...ids)
          .all<any>()
      ).results.map((e) => ({ ...e, detail: parse(e.detail, {}) }))
    : [];
  const counted = requests.filter((r) => r.status !== 'cancelled' && r.status !== 'draft');
  const names = await namesFor(env, [
    p.owner_email,
    ...members.map((m: any) => m.email),
    ...requests.flatMap((r) => [r.requester_email, r.approver_email, r.assignee_email]),
    ...timeline.map((e) => e.actor_email),
  ]);
  return json({
    project: projectOut(p, me),
    requests,
    progress: { done: counted.filter((r) => r.status === 'completed').length, total: counted.length },
    timeline,
    names,
    members,
    me: {
      can_edit: canEditProject(me, p),
      can_manage: canManageMembers(me, p),
      member: !!p._member,
      can_add: (p.owner_email === me.email || !!p._member) && !!me.active && !p.archived_at,
    },
  });
}

// ------------------------------------------------------------------ members (collaborators)
/** POST /api/projects/:ref/members { email }: the owner (or a lead) invites someone; they're told. */
export async function addMember(env: Env, ctx: ExecutionContext, me: Me, ref: string, request: Request) {
  const p = await visibleProject(env, me, ref);
  if (!canManageMembers(me, p)) fail(403, 'Only the project’s owner can invite people.');
  const email = str((await body(request)).email, 120).toLowerCase();
  if (!isEmail(email) || !allowedDomain(env, email)) fail(400, 'Invite someone with a Yondr email address.');
  if (email === p.owner_email) fail(400, 'They already own this project.');
  await ensureUser(env, email, me.email);
  const res = await env.DB.prepare('INSERT OR IGNORE INTO project_members (project_id, email, added_by, created_at) VALUES (?, ?, ?, ?)')
    .bind(p.id, email, me.email, now())
    .run();
  if (res.meta.changes)
    await notify(env, ctx, [email], {
      kind: 'project_invite',
      actor: me.email,
      request: { id: 0, ref: '', title: p.name },
      link: `/projects/${p.ref}`,
      text: `${me.name || me.email.split('@')[0]} invited you to the project “${p.name}”. You can see its requests, add your own and comment.`,
      subject: `You’re invited to the project “${p.name}”`,
      cta: 'Open the project',
    });
  return getProject(env, me, ref);
}

/** DELETE /api/projects/:ref/members?email=: the owner (or a lead) removes someone; a member may leave. */
export async function removeMember(env: Env, me: Me, ref: string, url: URL) {
  const p = await visibleProject(env, me, ref);
  const email = str(url.searchParams.get('email'), 120).toLowerCase();
  if (!(canManageMembers(me, p) || email === me.email)) fail(403, 'Only the project’s owner can remove people.');
  await env.DB.prepare('DELETE FROM project_members WHERE project_id = ? AND email = ?').bind(p.id, email).run();
  if (email === me.email && !canManageMembers(me, p)) return json({ ok: true, left: true });
  return getProject(env, me, ref);
}

// ------------------------------------------------------------------ your work (the right-hand tracker)
/**
 * Everything this person has going on: their own requests (open, or closed in the last 2 weeks), work assigned to
 * them, approvals and questions waiting on them; grouped by project. Marketing also gets follow-ups waiting on them
 * and their overdue work.
 */
export async function work(env: Env, me: Me) {
  const stale = (await processConfig(env)).stale_days;
  const since = new Date(Date.now() - 14 * 864e5).toISOString();
  const lead = isLead(me);
  const { results } = await env.DB.prepare(
    `SELECT ${LIST_COLUMNS}, ${MY_QUESTIONS} FROM requests WHERE
       (requester_email = ?1 AND status <> 'draft' AND (status NOT IN ('completed','cancelled') OR closed_at > ?2))
       OR (assignee_email = ?1 AND status IN ('approved','in_progress','on_hold','needs_info','in_review'))
       OR (approver_email = ?1 AND ${statusSql('pending_approval')})
       OR (status = 'needs_info' AND COALESCE(awaiting_email, requester_email) = ?1)
       OR id IN (SELECT request_id FROM comments WHERE to_email = ?1 AND kind = 'question' AND resolved_at IS NULL)
       ${lead ? `OR (assignee_email IS NULL AND status IN ('approved','in_progress','on_hold') AND id IN (SELECT request_id FROM comments WHERE followup = 1))` : ''}
     ORDER BY CASE WHEN due_date IS NULL THEN 1 ELSE 0 END, due_date, id DESC LIMIT 200`,
  )
    .bind(me.email, since)
    .all<any>();
  const rows = results.filter((r) => me.active || r.requester_email === me.email).map((r) => summary(r, stale));
  const needs = (r: any) => {
    const n = nextAction(me, r);
    return n && n.kind !== 'follow_up' && n.kind !== 'finish' ? n : null;
  };
  const waiting = rows.filter(needs);

  // Projects: the person's own (not archived), plus the projects their rows belong to.
  const pids = [...new Set(rows.map((r) => r.project_id).filter(Boolean))];
  const { results: projects } = await env.DB.prepare(
    `SELECT * FROM projects WHERE ((owner_email = ?1 OR id IN (SELECT project_id FROM project_members WHERE email = ?1)) AND archived_at IS NULL)
       ${pids.length ? `OR id IN (${pids.map(() => '?').join(',')})` : ''}
     ORDER BY COALESCE(event_date, '9999'), id DESC`,
  )
    .bind(me.email, ...pids)
    .all<any>();
  const memberOf = new Set(
    (
      await env.DB.prepare('SELECT project_id FROM project_members WHERE email = ?').bind(me.email).all<{ project_id: number }>()
    ).results.map((m) => m.project_id),
  );
  const visible = projects.filter((p) => canViewProject(me, p, memberOf.has(p.id)));
  // Other people's submitted requests in projects they collaborate on (owner or member), so the project shows them all.
  const shared = visible.filter((p) => p.owner_email === me.email || memberOf.has(p.id)).map((p) => p.id);
  if (shared.length) {
    const { results: more } = await env.DB.prepare(
      `SELECT ${LIST_COLUMNS}, ${MY_QUESTIONS} FROM requests WHERE status <> 'draft' AND requester_email <> ?1
         AND project_id IN (${shared.map((_, i) => `?${i + 3}`).join(',')}) AND (status NOT IN ('completed','cancelled') OR closed_at > ?2)`,
    )
      .bind(me.email, since, ...shared)
      .all<any>();
    for (const r of more) if (!rows.some((x) => x.id === r.id)) rows.push(summary(r, stale));
  }
  const open = (r: any) => STATUSES[r.status as keyof typeof STATUSES]?.open;
  const groups = visible.map((p) => {
    const reqs = rows.filter((r) => r.project_id === p.id);
    const dues = reqs
      .filter(open)
      .map((r) => r.due_date)
      .filter(Boolean)
      .sort();
    return {
      ...projectOut(p, me),
      member: memberOf.has(p.id),
      requests: reqs,
      waiting: reqs.filter(needs).length,
      next_due: dues[0] || null,
      done: reqs.filter((r) => r.status === 'completed').length,
    };
  });
  const inProject = new Set(visible.map((p) => p.id));
  const other = rows.filter((r) => !r.project_id || !inProject.has(r.project_id));
  const mk = isMarketing(me);
  const followups = mk ? rows.filter((r) => r.followup_open && (r.assignee_email === me.email || (!r.assignee_email && lead))) : [];
  const overdue = mk ? rows.filter((r) => r.assignee_email === me.email && isOverdue(r)) : [];
  const names = await namesFor(
    env,
    rows.flatMap((r) => [r.requester_email, r.approver_email, r.assignee_email]),
  );
  return json({ waiting, projects: groups, other, followups, overdue, stale_days: stale, names });
}
