// Requests: list, home summary, create (draft), read, edit, and every workflow action.

import {
  TYPE_BY_ID,
  validateBrief,
  cleanBrief,
  briefScore,
  visibleFields,
  formatAnswer,
  businessDaysBetween,
} from '../../public/js/shared/catalog.js';
import {
  ACTIONS,
  STATUSES,
  availableActions,
  can,
  canEditBrief,
  skipsApproval,
  waitingOn,
  relation,
  quietDays,
  canFileRequest,
  canViewProject,
  DEFAULT_PROCESS,
  FOLLOW_UP_STATUSES,
  statusSql,
  storedStatus,
  RELEASE_GATED,
  releaseBlocks,
  routeApprover,
  secondApprover,
  verticalPeople,
} from '../../public/js/shared/workflow.js';
import { closesLabel, finalReviewConfig, FINAL_REVIEW_DEFAULTS, windowFor } from '../../public/js/shared/final-review.js';
import { mediaReleaseNeeded } from '../../public/js/shared/catalog.js';
import { refreshRelease, releaseCount, releaseInfo, type ReleaseRow } from '../lib/releases';
import { allowedDomain } from '../lib/access';
import { body, fail, isEmail, json, now, parse, str, today, ymd } from '../lib/http';
import { notify, type Note } from '../lib/notify';
import {
  effective,
  isOverdue,
  isWatcher,
  load,
  loadVisible,
  logEvent,
  mentionable,
  participants,
  processConfig,
  refOf,
  touchFirstResponse,
  typeSettings,
  withStatus,
  type Req,
} from '../lib/requests';
import { quietly, retry } from '../lib/resilience';
import { queueTasksProject, syncRequest, syncTasksState, tasksPanel } from '../lib/tasks';
import { makePlan, planFor, previewPlan } from '../lib/plan';
import { FLOWS } from '../../public/js/shared/flows.js';
import { isProjectMember, loadProject } from './projects';
import { profileOf, snapshotOf } from '../lib/profile';
import { approverProblem, audit, ensureUser, isActivePerson, isLead, isMarketing, leads, namesFor, owners, type Me } from '../lib/users';

/**
 * Who approves this person's request with this brief (workflow.js routeApprover: Approver by vertical, else their
 * manager; the vertical's own approver → their manager, or an owner). Pure apart from reading the settings passed in.
 */
function approverRoute(env: Env, me: Me, profile: Awaited<ReturnType<typeof profileOf>>, brief: unknown, process: Record<string, any>) {
  return routeApprover({
    requester: me.email,
    manager: profile.manager_email.value || null,
    brief,
    profileVertical: profile.vertical.value || null,
    process,
    fallback: owners(env).find((o) => o !== me.email) || null,
    noApproval: me.no_approval,
  });
}

const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
/** "Sat, Jan 23, 2027" for a YYYY-MM-DD date. */
const longDate = (ymd: string) =>
  new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
// The latest update from anyone but the requester (an action or a visible comment), the latest follow-up, and the project.
export const TRACKING_COLUMNS = `project_id,
  (SELECT ref FROM projects p WHERE p.id = requests.project_id) AS project_ref,
  (SELECT name FROM projects p WHERE p.id = requests.project_id) AS project_name,
  (SELECT MAX(t) FROM (
     SELECT MAX(e.created_at) AS t FROM events e WHERE e.request_id = requests.id AND e.actor_email <> requests.requester_email
     UNION ALL
     SELECT MAX(c.created_at) FROM comments c WHERE c.request_id = requests.id AND c.author_email <> requests.requester_email AND c.kind <> 'internal'
  )) AS last_update_at,
  (SELECT MAX(c.created_at) FROM comments c WHERE c.request_id = requests.id AND c.followup = 1) AS last_followup_at`;
export const LIST_COLUMNS = `id, ref, type_id, category_id, title, status, prior_status, priority, requester_email, approver_email,
  assignee_email, awaiting_email, department, due_date, estimated_date, brief_score, revision_count, rating, created_at, updated_at, submitted_at,
  approved_at, started_at, first_delivery_at, completed_at, closed_at, final_review, final_review_at, final_review_by,
  final_review_closes_at, final_decided_at, veto_reason, release_state, release_required, second_approver_email, first_approver_email,
  first_approved_by, first_approved_at, ${TRACKING_COLUMNS}`;

// Open questions addressed to the person asking (bound as the first parameter): their next action on a request.
export const MY_QUESTIONS = `(SELECT COUNT(*) FROM comments c WHERE c.request_id = requests.id AND c.kind = 'question'
  AND c.resolved_at IS NULL AND c.to_email = ?1) AS my_questions`;

/**
 * A request as lists and cards need it. `staleDays`: the process setting (how quiet is too quiet); `tz`: the final review
 * time zone (for when its window closes). Stored rows get the status people see (workflow.js virtualStatus).
 */
export function summary(row: Req | any, staleDays = DEFAULT_PROCESS.stale_days, tz = FINAL_REVIEW_DEFAULTS.timezone) {
  const r = 'stored_status' in row ? row : withStatus(row);
  const followupOpen = !!r.last_followup_at && r.last_followup_at > (r.last_update_at || '') && FOLLOW_UP_STATUSES.includes(r.status);
  return {
    ...r,
    type_name: TYPE_BY_ID[r.type_id]?.name || r.type_id,
    status_label: STATUSES[r.status as keyof typeof STATUSES]?.label || r.status,
    waiting_on: waitingOn(r),
    overdue: isOverdue(r),
    quiet_days: quietDays(r, staleDays, today(), businessDaysBetween),
    followup_open: followupOpen,
    final_review_closes_label: r.status === 'final_review' ? closesLabel(r.final_review_closes_at, tz) : '',
  };
}

// ------------------------------------------------------------------ list
export async function list(env: Env, me: Me, url: URL) {
  const p = url.searchParams;
  const scope = p.get('scope') || 'mine';
  const where: string[] = [];
  const args: unknown[] = [];
  const add = (sql: string, ...v: unknown[]) => {
    where.push(sql);
    args.push(...v);
  };

  // Deactivated people keep only their own requests and ones they follow.
  if (!me.active && ['approvals', 'assigned', 'final_review'].includes(scope)) return json({ items: [], names: {} });
  switch (scope) {
    case 'mine':
      add('requester_email = ?', me.email);
      break;
    case 'approvals':
      add('approver_email = ?', me.email);
      if (!p.get('status')) add(statusSql('pending_approval'));
      break;
    case 'final_review':
      // Final reviewers (and owners): what managers approved and is waiting for the window, or (with ?status=) what has
      // been through final review.
      if (!me.final_reviewer && !me.owner) fail(403, 'Only final reviewers can see the final review queue.');
      add('final_review_at IS NOT NULL');
      if (!p.get('status')) add(statusSql('final_review'));
      break;
    case 'assigned':
      add('assignee_email = ?', me.email);
      break;
    case 'watching':
      // Following: what they follow, plus other people's requests in projects they belong to (as owner or member).
      add(
        `(id IN (SELECT request_id FROM watchers WHERE email = ?) OR (requester_email <> ? AND status <> 'draft' AND project_id IN (
          SELECT id FROM projects WHERE owner_email = ? UNION SELECT project_id FROM project_members WHERE email = ?)))`,
        me.email,
        me.email,
        me.email,
        me.email,
      );
      break;
    case 'involved':
      if (!me.active) {
        add('(requester_email = ? OR id IN (SELECT request_id FROM watchers WHERE email = ?))', me.email, me.email);
        break;
      }
      add(
        '(requester_email = ? OR approver_email = ? OR assignee_email = ? OR id IN (SELECT request_id FROM watchers WHERE email = ?))',
        me.email,
        me.email,
        me.email,
        me.email,
      );
      break;
    case 'all':
      if (!isMarketing(me)) fail(403, 'Only the marketing team can see every request.');
      add("status <> 'draft'");
      break;
    default:
      fail(400, 'Unknown list.');
  }
  if (scope !== 'mine' && scope !== 'all') add("status <> 'draft'");

  const statuses = (p.get('status') || '').split(',').filter((s) => s in STATUSES);
  if (statuses.length) add(`(${statuses.map((s) => statusSql(s)).join(' OR ')})`);
  if (p.get('open') === '1') add("status NOT IN ('completed', 'cancelled')");
  const types = (p.get('type') || '').split(',').filter((t) => t in TYPE_BY_ID);
  if (types.length) add(`type_id IN (${types.map(() => '?').join(',')})`, ...types);
  if (p.get('category')) add('category_id = ?', p.get('category'));
  if (p.get('priority')) add('priority = ?', p.get('priority'));
  const assignee = p.get('assignee');
  if (assignee === 'none') add('assignee_email IS NULL');
  else if (assignee) add('assignee_email = ?', assignee.toLowerCase());
  if (p.get('requester')) add('requester_email = ?', p.get('requester')!.toLowerCase());
  if (p.get('department')) add('department = ?', p.get('department'));
  const proj = p.get('project');
  if (proj === 'none') add('project_id IS NULL');
  else if (proj) add('project_id = (SELECT id FROM projects WHERE ref = ?)', proj.toUpperCase());
  if (p.get('overdue') === '1')
    add("due_date < ? AND status IN ('pending_approval','needs_info','approved','in_progress','on_hold')", today());
  const from = ymd(p.get('from')),
    to = ymd(p.get('to'));
  if (from) add('COALESCE(submitted_at, created_at) >= ?', from);
  if (to) add('COALESCE(submitted_at, created_at) < ?', to + 'T99');
  const q = str(p.get('q'), 100);
  if (q) {
    const like = `%${q.replace(/[%_]/g, '')}%`;
    add('(title LIKE ? OR ref LIKE ? OR requester_email LIKE ? OR brief LIKE ?)', like, like, like, like);
  }

  const sorts: Record<string, string> = {
    updated: 'updated_at DESC',
    due: 'CASE WHEN due_date IS NULL THEN 1 ELSE 0 END, due_date ASC, id DESC',
    created: 'id DESC',
    priority: "CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, due_date ASC",
  };
  const order = sorts[p.get('sort') || 'updated'] || sorts.updated;
  const limit = Math.min(Math.max(Number(p.get('limit')) || 200, 1), 1000);
  const { results } = await env.DB.prepare(
    `SELECT ${LIST_COLUMNS},
       (SELECT COUNT(*) FROM comments c WHERE c.request_id = requests.id AND c.kind IN ('comment','question')) AS comment_count,
       (SELECT COUNT(*) FROM comments c WHERE c.request_id = requests.id AND c.kind = 'question' AND c.resolved_at IS NULL) AS open_questions,
       ${MY_QUESTIONS},
       (SELECT COUNT(*) FROM watchers w WHERE w.request_id = requests.id AND w.email = ?1) AS i_follow
     FROM requests ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT ${limit}`,
  )
    .bind(me.email, ...args)
    .all<any>();
  const process = await processConfig(env);
  const items = results.map((r) => summary(r, process.stale_days, process.final_review_timezone));
  const names = await namesFor(
    env,
    items.flatMap((r) => [r.requester_email, r.approver_email, r.assignee_email]),
  );
  return json({ items, names });
}

// ------------------------------------------------------------------ home: what needs me, what's mine
export async function home(env: Env, me: Me) {
  const t = today();
  const stmts = [
    // Waiting on me (as requester, approver, assignee, or a question addressed to me).
    env.DB.prepare(
      `SELECT ${LIST_COLUMNS}, ${MY_QUESTIONS} FROM requests WHERE
        (requester_email = ?1 AND status IN ('in_review','rejected'))
        OR (approver_email = ?1 AND ${statusSql('pending_approval')})
        OR (?2 = 1 AND requester_email <> ?1 AND ${statusSql('final_review')})
        OR (status = 'needs_info' AND COALESCE(awaiting_email, requester_email) = ?1)
        OR (assignee_email = ?1 AND status IN ('approved','in_progress'))
        OR id IN (SELECT request_id FROM comments WHERE to_email = ?1 AND kind = 'question' AND resolved_at IS NULL)
       ORDER BY CASE WHEN due_date IS NULL THEN 1 ELSE 0 END, due_date LIMIT 100`,
    ).bind(me.email, me.final_reviewer ? 1 : 0),
    env.DB.prepare(
      `SELECT ${LIST_COLUMNS}, ${MY_QUESTIONS} FROM requests WHERE requester_email = ?1 AND (status NOT IN ('completed','cancelled') OR closed_at > ?2)
       ORDER BY updated_at DESC LIMIT 100`,
    ).bind(me.email, new Date(Date.now() - 14 * 864e5).toISOString()),
    env.DB.prepare(
      `SELECT ${LIST_COLUMNS}, ${MY_QUESTIONS} FROM requests WHERE status NOT IN ('draft','completed','cancelled')
        AND id IN (SELECT request_id FROM watchers WHERE email = ?1) ORDER BY updated_at DESC LIMIT 50`,
    ).bind(me.email),
    // How long each type usually takes, from real delivered requests (submitted → delivered, last 12 months).
    env.DB.prepare(
      `SELECT type_id, submitted_at, completed_at FROM requests WHERE status = 'completed' AND submitted_at IS NOT NULL
        AND completed_at > ? ORDER BY completed_at DESC LIMIT 1000`,
    ).bind(new Date(Date.now() - 365 * 864e5).toISOString()),
  ];
  if (isMarketing(me)) {
    stmts.push(
      env.DB.prepare(
        `SELECT
          SUM(status = 'approved' AND assignee_email IS NULL) AS unassigned,
          SUM(status IN ('approved','in_progress','on_hold','needs_info')) AS active,
          SUM(status = 'in_review') AS in_review,
          SUM(${statusSql('pending_approval')}) AS pending_approval,
          SUM(${statusSql('final_review')}) AS final_review,
          SUM(due_date < ?1 AND status IN ('pending_approval','needs_info','approved','in_progress','on_hold')) AS overdue,
          SUM(due_date BETWEEN ?1 AND ?2 AND status IN ('approved','in_progress','on_hold','needs_info')) AS due_this_week,
          SUM(completed_at >= ?3) AS completed_30d
         FROM requests`,
      ).bind(t, new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10), new Date(Date.now() - 30 * 864e5).toISOString()),
    );
  }
  const res = await env.DB.batch(stmts);
  const process = await processConfig(env);
  const sum = (r: any) => summary(r, process.stale_days, process.final_review_timezone);
  const waiting = res[0].results.filter((r: any) => me.active || r.requester_email === me.email).map(sum);
  const mine = res[1].results.map(sum);
  const watching = res[2].results.map(sum);
  const names = await namesFor(
    env,
    [...waiting, ...mine, ...watching].flatMap((r) => [r.requester_email, r.approver_email, r.assignee_email]),
  );
  return json({
    waiting,
    mine,
    watching,
    names,
    usual: usualDays(res[3].results as any[]),
    team: isMarketing(me) ? res[4].results[0] : null,
  });
}

/**
 * Typical working days from submission to delivery per type: the median, only for types with at least 3 delivered
 * requests (there is no fixed turnaround per type; the assignee estimates each request).
 */
export function usualDays(rows: { type_id: string; submitted_at: string; completed_at: string }[]) {
  const by: Record<string, number[]> = {};
  for (const r of rows) {
    const d = businessDaysBetween(r.submitted_at.slice(0, 10), r.completed_at.slice(0, 10));
    if (d >= 0) (by[r.type_id] ||= []).push(d);
  }
  const out: Record<string, { days: number; n: number }> = {};
  for (const [t, xs] of Object.entries(by)) {
    if (xs.length < 3) continue;
    xs.sort((a, b) => a - b);
    const m = xs.length % 2 ? xs[(xs.length - 1) / 2] : (xs[xs.length / 2 - 1] + xs[xs.length / 2]) / 2;
    out[t] = { days: Math.max(1, Math.round(m)), n: xs.length };
  }
  return out;
}

// ------------------------------------------------------------------ create a draft
export async function create(env: Env, me: Me, request: Request) {
  const b = await body(request);
  let typeId = str(b.type_id, 60);
  let brief: Record<string, unknown> = {};
  let title = str(b.title, 160);
  let from: Req | null = null;
  if (b.duplicate_of) {
    from = await loadVisible(env, me, str(b.duplicate_of, 20));
    typeId = from.type_id;
    brief = parse(from.brief, {});
    title = title || `${from.title} (copy)`;
  }
  const type = TYPE_BY_ID[typeId];
  if (!type) fail(400, 'Choose what you need first.');
  // Part of a project: one the requester owns or was invited to (or any, for marketing). A new draft from a project starts with its shared
  // context (goal, audience, why the date), all editable.
  let project: any = null;
  if (b.project) {
    project = await loadProject(env, str(b.project, 20));
    const member = await isProjectMember(env, project, me.email);
    if (!canViewProject(me, project, member)) fail(404, 'We couldn’t find that project.');
    if (!canFileRequest(me, { status: 'draft', requester_email: me.email }, project, member))
      fail(403, 'You can add requests only to projects you belong to.');
    if (!from) {
      const aud = parse<string[]>(project.audience, []);
      if (aud.length) brief.audience = aud;
      if (project.description) brief.objective = project.description;
      if (project.event_date) brief.due_reason = `${project.name}, ${longDate(project.event_date)}`;
    }
  }
  const settings = effective(typeId, (await typeSettings(env))[typeId]);
  if (!settings.enabled) fail(400, 'That kind of request isn’t available right now. Choose another or “Something else”.');
  const ts = now();
  // The requester's manager (the directory's, or their profile's) is the approver, if they may approve; or the vertical's
  // approver (Process → Approver by vertical). Submitting decides again from the finished brief.
  const route = approverRoute(env, me, await profileOf(env, me), brief, await processConfig(env));
  const approver = route.approver && route.approver !== me.email && !(await approverProblem(env, route.approver)) ? route.approver : null;
  const row = await env.DB.prepare(
    `INSERT INTO requests (type_id, category_id, title, requester_email, approver_email, department, brief, created_at, updated_at,
       brief_started_at, project_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  )
    .bind(
      typeId,
      type.category,
      title,
      me.email,
      approver,
      me.department,
      JSON.stringify(brief),
      ts,
      ts,
      ts,
      project?.id ?? from?.project_id ?? null,
    )
    .first<{ id: number }>();
  const id = row!.id;
  await env.DB.prepare('UPDATE requests SET ref = ? WHERE id = ?').bind(refOf(id), id).run();
  await logEvent(env, { id }, me.email, from ? 'duplicated' : 'created', null, 'draft', from ? { from: from.ref } : {});
  return readBack(env, me, refOf(id), 201);
}

// ------------------------------------------------------------------ read one
/** The request as it now stands, after a change: a read, so a passing D1 hiccup is retried instead of an error. */
export const readBack = (env: Env, me: Me, ref: string, status = 200) => retry(() => get(env, me, ref, status), { label: 'read back' });

export async function get(env: Env, me: Me, ref: string, status = 200) {
  const r = await loadVisible(env, me, ref);
  const mk = isMarketing(me);
  const [comments, files, events, watchers, tracking] = await env.DB.batch([
    env.DB.prepare(`SELECT * FROM comments WHERE request_id = ? ${mk ? '' : "AND kind <> 'internal'"} ORDER BY id`).bind(r.id),
    env.DB.prepare(
      'SELECT id, kind, name, content_type, size, version, uploaded_by, created_at, purpose, purpose_note, library_asset_id, library_url, library_restricted FROM files WHERE request_id = ? AND deleted_at IS NULL ORDER BY created_at',
    ).bind(r.id),
    env.DB.prepare('SELECT * FROM events WHERE request_id = ? ORDER BY id').bind(r.id),
    env.DB.prepare('SELECT email, added_by, created_at FROM watchers WHERE request_id = ? ORDER BY created_at').bind(r.id),
    env.DB.prepare(`SELECT ${TRACKING_COLUMNS} FROM requests WHERE id = ?`).bind(r.id),
  ]);
  const settings = effective(r.type_id, (await typeSettings(env))[r.type_id]);
  const process = await processConfig(env);
  // An approver chosen before approvers were enforced (or since deactivated or unmarked) can't approve: leads see
  // a warning and change the approver.
  const approverOk = !r.approver_email || !(await approverProblem(env, r.approver_email));
  const people = [
    r.requester_email,
    r.approver_email,
    r.assignee_email,
    r.awaiting_email,
    r.final_review_by,
    r.final_decided_by,
    (r as any).second_approver_email,
    (r as any).first_approved_by,
    ...(comments.results as any[]).flatMap((c) => [c.author_email, c.to_email]),
    ...(events.results as any[]).map((e) => e.actor_email),
    ...(watchers.results as any[]).map((w) => w.email),
    ...(files.results as any[]).map((f) => f.uploaded_by),
  ];
  const names = await namesFor(env, people);
  const watching = (watchers.results as any[]).some((w) => w.email === me.email);
  return json(
    {
      request: {
        ...summary({ ...r, ...((tracking.results as any[])[0] || {}) }, process.stale_days, process.final_review_timezone),
        brief: parse(r.brief, {}),
        links: parse(r.links, []),
        approver_ok: approverOk,
      },
      // The media release (README "Media releases"): the signed files only for people who may see them.
      release: await releaseInfo(env, me, r as ReleaseRow),
      comments: comments.results,
      files: files.results,
      events: (events.results as any[]).map((e) => ({ ...e, detail: parse(e.detail, {}) })),
      watchers: watchers.results,
      names,
      // Who can be @mentioned in the conversation (README "Emails"); team = the marketing team (internal notes).
      mentionable:
        r.status === 'draft'
          ? []
          : await quietly('mentionable', () => mentionable(env, r).then((l) => l.filter((p) => p.email !== me.email)), [] as unknown[]),
      settings,
      // The marketing task framework: the planned steps (who and when) and the print portal for reps' own printing.
      plan: r.status === 'draft' ? [] : await quietly('plan', () => planFor(env, r.id), [] as unknown[]),
      planned_end: (r as any).planned_end || null,
      print_portal_url: process.print_portal_url || '',
      // Final review (the daily veto): whether it is on, and its time zone (for the approve dialog and the page).
      final_review: { on: finalReviewConfig(process).on, timezone: finalReviewConfig(process).timezone },
      me: {
        actions: availableActions(me, r, process),
        can_edit: canEditBrief(me, r),
        can_manage: mk && r.status !== 'draft',
        watching,
        relation: relation(me, r),
      },
    },
    status,
  );
}

// ------------------------------------------------------------------ edit
export async function patch(env: Env, me: Me, ref: string, request: Request) {
  const r = await loadVisible(env, me, ref);
  const b = await body(request);
  const rel = relation(me, r);
  const mk = isMarketing(me) && r.status !== 'draft';
  const editBrief = canEditBrief(me, r);
  // Filing a request into a project (or out of one) is allowed whenever canFileRequest says so, brief or not.
  const onlyProject = Object.keys(b).length > 0 && Object.keys(b).every((k) => k === 'project');
  if (!editBrief && !mk && !onlyProject) fail(403, 'This request can’t be edited now. Add a comment instead.');
  const type = TYPE_BY_ID[r.type_id];
  const sets: string[] = [];
  const args: unknown[] = [];
  const changed: string[] = [];
  const set = (col: string, v: unknown) => {
    sets.push(`${col} = ?`);
    args.push(v);
    changed.push(col);
  };

  // Brief timing (Reports → time to submit): the requester's own draft only; never logged as an edit.
  if (r.status === 'draft' && rel.requester) {
    const secs = Math.round(Number(b.active_seconds));
    if (Number.isFinite(secs) && secs > 0) {
      sets.push('brief_active_seconds = MIN(COALESCE(brief_active_seconds, 0) + ?, 86400)');
      args.push(Math.min(secs, 600));
    }
    if (b.assisted === 'ai' || b.assisted === 'local') {
      sets.push('brief_assisted = ?');
      args.push(b.assisted === 'ai' ? 1 : 2);
    }
  }
  if ('title' in b) set('title', str(b.title, 160));
  if ('project' in b) {
    const project = b.project ? await loadProject(env, str(b.project, 20)) : null;
    const member = project ? await isProjectMember(env, project, me.email) : false;
    if (project && !canViewProject(me, project, member)) fail(404, 'We couldn’t find that project.');
    if (!canFileRequest(me, r, project, member)) fail(403, 'You can put your own open requests in projects you belong to.');
    if ((project?.id ?? null) !== (r as any).project_id) {
      sets.push('project_id = ?');
      args.push(project?.id ?? null);
      changed.push('project');
    }
  }
  if ('brief' in b && editBrief) {
    if (!b.brief || typeof b.brief !== 'object') fail(400, 'The brief should be an object.');
    const brief = r.status === 'draft' ? b.brief : cleanBrief(type, b.brief);
    const text = JSON.stringify(brief);
    if (text.length > 60_000) fail(413, 'The brief is too long. Attach a document instead.');
    set('brief', text);
  }
  if ('due_date' in b) {
    const d = b.due_date === null ? null : ymd(b.due_date);
    if (b.due_date !== null && !d) fail(400, 'Enter the due date as YYYY-MM-DD.');
    set('due_date', d);
  }
  if ('priority' in b) {
    if (!PRIORITIES.includes(b.priority)) fail(400, 'Unknown priority.');
    set('priority', b.priority);
  }
  if ('department' in b) set('department', str(b.department, 80) || null);
  if ('approver_email' in b) {
    if (!(rel.requester && ['draft', 'pending_approval', 'rejected', 'vetoed'].includes(r.status)) && !isLead(me))
      fail(403, 'Only the requester (before approval) or a marketing lead can change the approver.');
    const a = b.approver_email ? String(b.approver_email).trim().toLowerCase() : null;
    if (a && (!isEmail(a) || !allowedDomain(env, a))) fail(400, 'Choose an approver with a Yondr email address.');
    if (a && a === r.requester_email) fail(400, 'Someone else needs to approve your request. Choose your manager.');
    if (a && a !== r.approver_email) {
      const problem = await approverProblem(env, a);
      if (problem) fail(400, problem, { errors: { approver_email: problem } });
    }
    if (a !== r.approver_email) set('approver_email', a);
  }
  if ('links' in b && mk) {
    const links = Array.isArray(b.links) ? b.links : [];
    const clean = links
      .slice(0, 20)
      .map((l: any) => ({ label: str(l?.label, 80), url: str(l?.url, 1000) }))
      .filter((l: any) => /^https?:\/\//i.test(l.url));
    set('links', JSON.stringify(clean));
  }
  if (!sets.length) return readBack(env, me, r.ref);
  // Requesters edit the brief; marketing can also change title, due date, priority and links on open requests.
  if (!editBrief && changed.some((c) => !['title', 'due_date', 'priority', 'links', 'project'].includes(c)))
    fail(403, 'You can change the title, due date, priority and links of this request.');
  sets.push('updated_at = ?');
  args.push(now());
  await env.DB.prepare(`UPDATE requests SET ${sets.join(', ')} WHERE id = ?`)
    .bind(...args, r.id)
    .run();

  // The brief decides whether a media release is needed (catalog MEDIA_RELEASE_RULES).
  if (changed.includes('brief')) await refreshRelease(env, r.id);
  if (r.status !== 'draft') {
    const keyChanges = changed.filter((c) => c !== 'brief' || r.status !== 'draft');
    if (keyChanges.length)
      await logEvent(env, r, me.email, 'edited', r.status, r.status, {
        fields: keyChanges,
        ...('due_date' in b ? { due_date: { from: r.due_date, to: b.due_date } } : {}),
        ...('priority' in b ? { priority: { from: r.priority, to: b.priority } } : {}),
      });
    await touchFirstResponse(env, me, r);
  }
  // A new approver on a request that is waiting for approval: they have something to do now.
  const newApprover = changed.includes('approver_email') ? (args[changed.indexOf('approver_email')] as string | null) : null;
  if (newApprover && newApprover !== me.email && (r.status === 'pending_approval' || r.prior_status === 'pending_approval'))
    await notify(env, undefined, [newApprover], {
      kind: 'approval_requested',
      actor: me.email,
      request: { id: r.id, ref: r.ref, title: r.title, type_name: type?.name },
      actionNeeded: true,
      subject: `Approval needed: ${r.title} (${r.ref})`,
      text: `${me.name || me.email.split('@')[0]} asked you to approve this marketing request.`,
      cta: 'Review and approve',
    });
  return readBack(env, me, r.ref);
}

// ------------------------------------------------------------------ delete a draft
export async function removeDraft(env: Env, me: Me, ref: string, request: Request) {
  const r = await loadVisible(env, me, ref);
  // Deleting a draft is a double opt-in from the Drafts list: the page sends ?confirm=delete only after the person
  // confirmed twice. Nothing else deletes a draft.
  if (new URL(request.url).searchParams.get('confirm') !== 'delete')
    fail(400, 'Delete drafts from My requests → Drafts, and confirm there.');
  if (r.status !== 'draft' || r.requester_email !== me.email)
    fail(400, 'Only your own drafts can be deleted. Cancel a submitted request instead.');
  const { results } = await env.DB.prepare("SELECT r2_key FROM files WHERE request_id = ? AND r2_key <> ''")
    .bind(r.id)
    .all<{ r2_key: string }>();
  if (results.length) await env.FILES.delete(results.map((f) => f.r2_key)); // library references have no copy here
  const { results: rel } = await env.DB.prepare('SELECT r2_key FROM media_releases WHERE request_id = ? AND deleted_at IS NULL')
    .bind(r.id)
    .all<{ r2_key: string }>();
  if (rel.length) await env.FILES.delete(rel.map((f) => f.r2_key)); // signed releases are personal data: they go too
  await env.DB.prepare('DELETE FROM requests WHERE id = ?').bind(r.id).run();
  return json({ ok: true });
}

// ------------------------------------------------------------------ workflow actions
export async function act(env: Env, ctx: ExecutionContext, me: Me, ref: string, action: string, request: Request) {
  const r = await loadVisible(env, me, ref);
  const def = (ACTIONS as Record<string, any>)[action];
  if (!def) fail(404, 'Unknown action.');
  const process = await processConfig(env);
  // Media releases: say plainly why work can't start or be delivered yet (can() refuses it below as well).
  if (RELEASE_GATED.includes(action) && def.from.includes(r.status) && releaseBlocks(r))
    fail(
      409,
      action === 'start'
        ? 'Work can’t start until the media release is verified. Check the release on this request first.'
        : 'This can’t be delivered until the media release is verified. Check the release on this request first.',
      { code: 'release_not_verified' },
    );
  if (!can(me, r, action, process)) {
    fail(
      r.status === 'pending_approval' && (action === 'approve' || action === 'reject') && r.requester_email === me.email ? 403 : 409,
      r.status in STATUSES && !def.from.includes(r.status)
        ? `This request is “${STATUSES[r.status as keyof typeof STATUSES].label}”, so it can’t be ${def.label.toLowerCase()} now. Refresh to see the latest.`
        : 'You can’t do that on this request.',
    );
  }
  const b = await body(request);
  const note = str(b.note, 5000);
  if (def.needs?.includes('note') && !note) fail(400, 'Add a short note so everyone knows why.');

  const type = TYPE_BY_ID[r.type_id];
  const ts = now();
  const settings = effective(r.type_id, (await typeSettings(env))[r.type_id]);
  const updates: Record<string, unknown> = { updated_at: ts };
  let to: string = def.to === 'prior' ? r.prior_status || 'in_progress' : def.to || r.status;
  const detail: Record<string, unknown> = note ? { note } : {};
  const after: (() => Promise<unknown>)[] = [];
  const rq = { id: r.id, ref: r.ref, title: r.title, type_name: type?.name };
  const who = (e: string | null) => (e ? e.split('@')[0] : 'someone');
  const myName = me.name || who(me.email);

  switch (action) {
    case 'submit':
    case 'resubmit': {
      const brief = parse<Record<string, unknown>>(r.brief, {});
      if (!settings.enabled) fail(400, 'That kind of request isn’t available right now.');
      const errors = validateBrief(type, brief);
      if (str(r.title).length < 3) errors.title = 'Give the request a short name.';
      if (!r.due_date) errors.due_date = 'When do you need it?';
      else if (r.due_date < today()) errors.due_date = 'The due date is in the past.';
      const needsApproval = settings.requiresApproval && !skipsApproval(me, process);
      // Who asked, and from where, as it is now (src/lib/profile.ts); and their manager approves unless someone else
      // was chosen.
      const profile = await profileOf(env, me);
      Object.assign(updates, snapshotOf(profile));
      // Second approval (README "Second approval"): a resubmitted request starts again with its first approver, and the
      // second approver is worked out afresh below.
      const two = r as Req & { first_approver_email?: string | null; first_approved_at?: string | null };
      if (two.first_approver_email && two.approver_email !== two.first_approver_email) {
        r.approver_email = two.first_approver_email;
        updates.approver_email = two.first_approver_email;
      }
      Object.assign(updates, { second_approver_email: null, first_approver_email: null, first_approved_by: null, first_approved_at: null });
      const mgr = profile.manager_email.value;
      // Approver by vertical (owner, 12 Dec 2026): a request in a vertical with a named approver goes to them, whoever
      // was on the draft; the vertical's own approver's request goes to their manager (or an owner). Otherwise the
      // manager approves, as before, and an approver the vertical rule put on an earlier version gives way to them.
      const route = approverRoute(env, me, profile, brief, process);
      if (needsApproval && route.approver && (route.rule === 'vertical' || route.rule === 'fallback')) {
        if (r.approver_email !== route.approver) {
          r.approver_email = route.approver;
          updates.approver_email = route.approver;
        }
        detail.approver_rule = route.rule;
        detail.vertical = route.vertical;
      } else if (
        needsApproval &&
        route.approver &&
        r.approver_email &&
        r.approver_email !== route.approver &&
        Object.values(verticalPeople(process.vertical_approvers)).includes(r.approver_email) &&
        !(await approverProblem(env, route.approver))
      ) {
        r.approver_email = route.approver;
        updates.approver_email = route.approver;
      }
      if (needsApproval && !r.approver_email && mgr && mgr !== me.email && !(await approverProblem(env, mgr))) {
        r.approver_email = mgr;
        updates.approver_email = mgr;
      }
      if (needsApproval && !r.approver_email)
        errors.approver_email =
          'We don’t know who approves your requests yet. Add your manager to your profile, or choose who approves this.';
      else if (needsApproval && r.approver_email === me.email) errors.approver_email = 'Someone else needs to approve your request.';
      else if (needsApproval) {
        const problem = await approverProblem(env, r.approver_email!);
        if (problem) errors.approver_email = problem;
      }
      if (needsApproval && r.approver_email && !errors.approver_email) {
        const second = secondApprover({
          requester: me.email,
          approver: r.approver_email,
          profileVertical: profile.vertical.value,
          process,
        });
        if (second && !(await approverProblem(env, second))) {
          updates.second_approver_email = second;
          detail.second_approver = second;
        }
      }
      // Media release (owner, 11 Dec 2026): new photos or video need the signed releases, or "No identifiable people…".
      const rel = r as ReleaseRow;
      const releaseNeed = mediaReleaseNeeded(type, brief);
      if (releaseNeed.needed && !rel.release_none) {
        const files = await releaseCount(env, r.id);
        if (rel.release_review === 'changes')
          errors.media_release = 'The marketing team asked for a different media release. Upload the right one before you submit.';
        else if (!files)
          errors.media_release = 'Upload the signed media release, or choose “No identifiable people or private locations” and say why.';
        else if (!rel.release_confirmed_at) errors.media_release = 'Confirm the releases are signed by everyone who appears.';
      }
      if (Object.keys(errors).length) {
        return json({ error: 'A few answers are missing or need a look.', errors }, 422);
      }
      // From now on, work waits for a verified release (workflow.js releaseBlocks).
      const relNow = await refreshRelease(env, r.id, { required: true });
      if (relNow) Object.assign(r, { release_state: relNow.release_state, release_required: relNow.release_required });
      const refs = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM files WHERE request_id = ? AND kind = 'reference' AND deleted_at IS NULL",
      )
        .bind(r.id)
        .first<{ n: number }>();
      const score = briefScore(type, brief, { refs: refs?.n || 0, title: r.title, dueDate: r.due_date || '' }).score;
      Object.assign(updates, {
        brief: JSON.stringify(cleanBrief(type, brief)),
        brief_score: score,
        submitted_at: r.submitted_at && action === 'submit' ? r.submitted_at : ts,
        decided_at: null,
      });
      if (!(r as any).first_submitted_at) updates.first_submitted_at = ts;
      detail.brief_score = score;
      if (!needsApproval) {
        to = 'approved';
        Object.assign(updates, { approved_at: ts, decided_at: ts });
        detail.auto_approved = !settings.requiresApproval ? 'type' : me.no_approval ? 'no_approval' : 'lead';
        after.push(() => routeApproved(env, ctx, me, { ...r, ...updates } as Req, settings.defaultAssignee, rq));
        // Approved: it becomes a Yondr Tasks project (src/lib/tasks.ts), queued and retried if Tasks can't be reached.
        after.push(() => queueTasksProject(env, ctx, { ...r, ...updates }, me.email));
      } else {
        const lines = briefLines(type, brief);
        after.push(() =>
          notify(env, ctx, [r.approver_email], {
            kind: 'approval_requested',
            actor: me.email,
            request: rq,
            actionNeeded: true,
            subject: `Approval needed: ${r.title} (${r.ref})`,
            text: `${myName} needs your approval for a marketing request.`,
            cta: 'Review and approve',
            detail: [{ label: 'Requested by', value: myName }, { label: 'Needed by', value: r.due_date || '' }, ...lines.slice(0, 4)],
          }),
        );
      }
      break;
    }

    case 'approve': {
      if (r.approver_email !== me.email) detail.on_behalf_of = r.approver_email;
      // Second approval (README "Second approval"): the first approve hands the request to the second approver; it stays
      // Awaiting approval. The first approver keeps seeing it (as a watcher) and is named on the request.
      const two = r as Req & { second_approver_email?: string | null; first_approved_at?: string | null };
      if (two.second_approver_email && !two.first_approved_at && two.second_approver_email !== me.email) {
        const second = two.second_approver_email;
        to = 'pending_approval';
        Object.assign(updates, {
          first_approver_email: r.approver_email,
          first_approved_by: me.email,
          first_approved_at: ts,
          approver_email: second,
        });
        Object.assign(detail, { step: 1, second_approver: second });
        const watchers = [...new Set([r.approver_email, me.email].filter((e): e is string => !!e && e !== r.requester_email))];
        after.push(async () => {
          for (const e of watchers)
            await env.DB.prepare('INSERT OR IGNORE INTO watchers (request_id, email, added_by, created_at) VALUES (?, ?, ?, ?)')
              .bind(r.id, e, me.email, ts)
              .run();
        });
        const names = await namesFor(env, [second]);
        after.push(() =>
          notify(env, ctx, [second], {
            kind: 'approval_requested',
            actor: me.email,
            request: rq,
            actionNeeded: true,
            subject: `Second approval needed: ${r.title} (${r.ref})`,
            text: `${myName} approved a marketing request from ${who(r.requester_email)}. It needs your approval too before it goes ahead.`,
            cta: 'Review and approve',
            quote: note || undefined,
          }),
        );
        after.push(() =>
          notify(env, ctx, [r.requester_email], {
            kind: 'approved_first',
            actor: me.email,
            request: rq,
            subject: `First approval done: ${r.title} (${r.ref})`,
            text: `${myName} approved your request. It now needs ${names[second] || who(second)}’s approval too.`,
            quote: note || undefined,
          }),
        );
        break;
      }
      if (two.first_approved_at) detail.step = 2;
      // Final review (the daily veto): with final reviewers named, the manager's approval waits for the window. The
      // work goes to marketing (and Yondr Tasks) only when the window closes or a final reviewer approves it now.
      // A final reviewer who approves a request themselves has already reviewed it (owner, 14 Dec 2026): it skips final
      // review and is approved now, so it isn't in their own end-of-day email.
      const fr = finalReviewConfig(process);
      if (fr.on && fr.reviewers.includes(me.email)) detail.final_review_skipped = 'approver_is_final_reviewer';
      // An approver marked "Approvals go straight to work" in People & routing (owner, 14 Dec 2026): no final review.
      else if (fr.on && me.skip_final_review) detail.final_review_skipped = 'approver_skips_final_review';
      else if (fr.on) {
        const win = windowFor(new Date(ts), fr);
        to = 'final_review';
        Object.assign(updates, {
          decided_at: ts,
          final_review_at: ts,
          final_review_by: me.email,
          final_review_day: win.day,
          final_review_closes_at: win.closes_at,
          final_decided_by: null,
          final_decided_at: null,
          veto_reason: null,
        });
        detail.final_review_closes_at = win.closes_at;
        const closes = closesLabel(win.closes_at, fr.timezone);
        after.push(() =>
          notify(env, ctx, [r.requester_email], {
            kind: 'final_review',
            actor: me.email,
            request: rq,
            subject: `Approved by your manager: ${r.title} (${r.ref})`,
            text: `Approved by your manager. Final review closes ${closes}; then it goes to the marketing team.`,
            quote: note || undefined,
          }),
        );
        break;
      }
      Object.assign(updates, { approved_at: ts, decided_at: ts });
      after.push(() =>
        notify(env, ctx, [r.requester_email], {
          kind: 'approved',
          actor: me.email,
          request: rq,
          text: `${myName} approved your request. It’s now with the marketing team.`,
          quote: note || undefined,
        }),
      );
      after.push(() => routeApproved(env, ctx, me, { ...r, ...updates } as Req, settings.defaultAssignee, rq));
      // Approved: it becomes a Yondr Tasks project (src/lib/tasks.ts), queued and retried if Tasks can't be reached.
      after.push(() => queueTasksProject(env, ctx, { ...r, ...updates }, me.email));
      break;
    }

    case 'veto': {
      // Until the window closes (can() refuses after it). A reason is required (ACTIONS.veto.needs).
      Object.assign(updates, { decided_at: ts, final_decided_by: me.email, final_decided_at: ts, veto_reason: note });
      after.push(() =>
        notify(env, ctx, [r.requester_email], {
          kind: 'vetoed',
          actor: me.email,
          request: rq,
          actionNeeded: true,
          subject: `Vetoed in final review: ${r.title} (${r.ref})`,
          text: `${myName} vetoed this request in final review. Revise the brief and resubmit it (it goes back to your manager), or cancel it.`,
          quote: note,
          cta: 'Revise the request',
        }),
      );
      after.push(() =>
        notify(
          env,
          ctx,
          [r.approver_email, r.final_review_by].filter((e) => e !== r.requester_email),
          {
            kind: 'vetoed_info',
            actor: me.email,
            request: rq,
            subject: `Vetoed in final review: ${r.title} (${r.ref})`,
            text: `${myName} vetoed a request you approved. The requester can revise it and resubmit it to you.`,
            quote: note,
          },
        ),
      );
      after.push(() => audit(env, me.email, 'request_vetoed', r.ref, { reason: note.slice(0, 500) }));
      break;
    }

    case 'approve_now':
      Object.assign(updates, { approved_at: ts, final_review: 'approved_now', final_decided_by: me.email, final_decided_at: ts });
      after.push(() => audit(env, me.email, 'request_approved_now', r.ref, {}));
      for (const f of finalApprovalSteps(env, ctx, me.email, { ...r, ...updates } as Req, settings.defaultAssignee, rq, myName))
        after.push(f);
      break;

    case 'reject':
      Object.assign(updates, { decided_at: ts });
      after.push(() =>
        notify(env, ctx, [r.requester_email], {
          kind: 'rejected',
          actor: me.email,
          request: rq,
          actionNeeded: true,
          text: `${myName} didn’t approve this request yet. Revise and resubmit, or cancel it.`,
          quote: note,
          cta: 'Revise the request',
        }),
      );
      break;

    case 'assign': {
      const a = String(b.assignee || '')
        .trim()
        .toLowerCase();
      if (!isEmail(a) || !allowedDomain(env, a)) fail(400, 'Choose someone from the marketing team.');
      const target = await env.DB.prepare('SELECT role FROM users WHERE email = ?').bind(a).first<{ role: string }>();
      const ownerList = (env.OWNER_EMAILS || '')
        .toLowerCase()
        .split(',')
        .map((s) => s.trim());
      if (!ownerList.includes(a) && (!target || target.role === 'requester' || !(await isActivePerson(env, a))))
        fail(400, 'Only people on the marketing team can be assigned.');
      if (a !== me.email && !isLead(me)) fail(403, 'Only marketing leads can assign work to someone else. You can take it yourself.');
      if (a === r.assignee_email) return readBack(env, me, r.ref);
      Object.assign(updates, { assignee_email: a, assigned_at: ts });
      detail.assignee = a;
      // The Yondr Tasks project (if any) gets the new assignee too.
      after.push(() => syncRequest(env, ctx, r.id));
      if (r.assignee_email) detail.previous = r.assignee_email;
      if (a !== me.email)
        after.push(() =>
          notify(env, ctx, [a], {
            kind: 'assigned',
            actor: me.email,
            request: rq,
            actionNeeded: true,
            subject: `New work for you: ${r.title} (${r.ref})`,
            text: `${myName} assigned you a ${type?.name.toLowerCase() || 'marketing'} request. It’s due ${r.due_date || 'with no date set'}.`,
            detail: [
              { label: 'Requested by', value: r.requester_email },
              { label: 'Due', value: r.due_date || '' },
              { label: 'Priority', value: r.priority },
            ],
            cta: 'Open the brief',
          }),
        );
      after.push(() =>
        notify(env, ctx, [r.requester_email], {
          kind: 'assigned_info',
          actor: me.email,
          request: rq,
          text: `${a === me.email ? myName : who(a)} is now working on your request.`,
        }),
      );
      break;
    }

    case 'start':
    case 'estimate': {
      // Whoever picks the work up says when it will be ready; they can change it later, with a reason.
      const est = ymd(b.estimated_date);
      if (!est) fail(400, 'Choose the date you expect to deliver this by.');
      if (est < today()) fail(400, 'The estimate can’t be in the past.');
      if (action === 'estimate' && est === r.estimated_date) return readBack(env, me, r.ref);
      const reason = str(b.note, 1000);
      Object.assign(updates, {
        estimated_date: est,
        estimate_note: reason || null,
        estimated_at: ts,
        first_estimate_date: r.first_estimate_date || est,
      });
      detail.estimated_date = est;
      if (r.estimated_date) detail.previous = r.estimated_date;
      if (action === 'start') {
        Object.assign(updates, { started_at: r.started_at || ts });
        if (!r.assignee_email) {
          Object.assign(updates, { assignee_email: me.email, assigned_at: ts });
          after.push(() => syncRequest(env, ctx, r.id));
        }
      }
      const late = !!r.due_date && est > r.due_date;
      after.push(async () =>
        notify(env, ctx, action === 'start' ? [r.requester_email] : [r.requester_email, ...(await participants(env, r))], {
          kind: action === 'start' ? 'started' : 'estimate_changed',
          actor: me.email,
          request: rq,
          actionNeeded: late,
          text:
            action === 'start'
              ? `${myName} started work and expects to deliver by ${est}.${late ? ` That is after your due date (${r.due_date}).` : ''}`
              : `${myName} changed the estimated delivery date to ${est}${r.estimated_date ? ` (was ${r.estimated_date})` : ''}.${late ? ` That is after your due date (${r.due_date}).` : ''}`,
          quote: reason || undefined,
          detail: [
            { label: 'Estimated delivery', value: est },
            { label: 'You asked for', value: r.due_date || '' },
          ],
        }),
      );
      break;
    }

    case 'deliver': {
      const deliverables = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM files WHERE request_id = ? AND kind = 'deliverable' AND version = ? AND deleted_at IS NULL",
      )
        .bind(r.id, r.revision_count + 1)
        .first<{ n: number }>();
      const links = parse<any[]>(r.links, []);
      if (!deliverables?.n && !links.length)
        fail(400, 'Attach the work (files) or add a link, such as the ad library, before sending it for review.');
      Object.assign(updates, { first_delivery_at: r.first_delivery_at || ts });
      detail.round = r.revision_count + 1;
      detail.files = deliverables?.n || 0;
      const adLink = links.find((l) => /ads\.overyondrdev\.com/.test(l.url));
      // The requester is asked to review it (emailed); everyone else following the request only hears in the bell.
      after.push(async () => {
        await notify(env, ctx, [r.requester_email], {
          kind: 'delivered',
          actor: me.email,
          request: rq,
          actionNeeded: true,
          subject: `Ready for your review: ${r.title} (${r.ref})`,
          text: adLink
            ? `${myName} sent the ads for your review. Review them in the ad library, then accept or request changes here.`
            : `${myName} sent ${r.revision_count ? `round ${r.revision_count + 1} of ` : ''}the work for your review. Accept it, or ask for changes.`,
          quote: note,
          cta: 'Review the work',
        });
        await notify(
          env,
          ctx,
          (await participants(env, r)).filter((e) => e !== r.assignee_email && e !== r.requester_email),
          {
            kind: 'delivered_info',
            actor: me.email,
            request: rq,
            text: `${myName} sent ${r.revision_count ? `round ${r.revision_count + 1} of ` : ''}the work to ${who(r.requester_email)} for review.`,
          },
        );
      });
      break;
    }

    case 'request_changes':
      Object.assign(updates, { revision_count: r.revision_count + 1 });
      detail.round = r.revision_count + 1;
      after.push(() =>
        notify(env, ctx, [r.assignee_email || null, ...(r.assignee_email ? [] : [])], {
          kind: 'changes_requested',
          actor: me.email,
          request: rq,
          actionNeeded: true,
          subject: `Changes requested: ${r.title} (${r.ref})`,
          text: `${myName} asked for changes (round ${r.revision_count + 2}).`,
          quote: note,
          cta: 'See the changes',
        }),
      );
      if (!r.assignee_email)
        after.push(async () =>
          notify(env, ctx, await leads(env), {
            kind: 'changes_requested',
            actor: me.email,
            request: rq,
            actionNeeded: true,
            subject: `Changes requested, nobody assigned: ${r.title} (${r.ref})`,
            text: `${myName} asked for changes on an unassigned request.`,
            quote: note,
          }),
        );
      break;

    case 'accept':
    case 'complete': {
      Object.assign(updates, { completed_at: ts, closed_at: ts });
      const rating = Number(b.rating);
      if (action === 'accept' && rating >= 1 && rating <= 5) {
        Object.assign(updates, { rating: Math.round(rating), rating_comment: str(b.rating_comment, 2000) || null });
        detail.rating = Math.round(rating);
      }
      after.push(async () =>
        notify(
          env,
          ctx,
          action === 'accept' ? [r.assignee_email, ...(await participants(env, r))] : [r.requester_email, ...(await participants(env, r))],
          {
            kind: 'completed',
            actor: me.email,
            request: rq,
            text: action === 'accept' ? `${myName} accepted the work. Request closed.` : `${myName} marked this request delivered.`,
            quote: note || undefined,
            cta: action === 'complete' ? 'View and rate it' : undefined,
          },
        ),
      );
      break;
    }

    case 'hold':
      Object.assign(updates, { prior_status: r.status });
      after.push(() =>
        notify(env, ctx, [r.requester_email], {
          kind: 'on_hold',
          actor: me.email,
          request: rq,
          text: `${myName} put your request on hold.`,
          quote: note,
        }),
      );
      break;

    case 'resume':
      Object.assign(updates, { prior_status: null });
      after.push(() =>
        notify(env, ctx, [r.requester_email], {
          kind: 'resumed',
          actor: me.email,
          request: rq,
          text: `${myName} resumed work on your request.`,
        }),
      );
      break;

    case 'cancel':
      Object.assign(updates, { closed_at: ts, awaiting_email: null });
      after.push(async () =>
        notify(env, ctx, await participants(env, r), {
          kind: 'cancelled',
          actor: me.email,
          request: rq,
          text: `${myName} cancelled this request.`,
          quote: note,
        }),
      );
      break;

    case 'reopen':
      Object.assign(updates, { completed_at: null, closed_at: null, revision_count: r.revision_count + 1 });
      after.push(async () =>
        notify(env, ctx, await participants(env, r), {
          kind: 'reopened',
          actor: me.email,
          request: rq,
          actionNeeded: true,
          text: `${myName} reopened this request.`,
          quote: note,
        }),
      );
      break;

    case 'follow_up': {
      // Gentle: once a day per request (a follow-up within the last 20 hours blocks another).
      const recent = await env.DB.prepare(
        'SELECT created_at FROM comments WHERE request_id = ? AND followup = 1 AND created_at > ? ORDER BY id DESC LIMIT 1',
      )
        .bind(r.id, new Date(Date.now() - 20 * 3600e3).toISOString())
        .first<{ created_at: string }>();
      if (recent) fail(429, 'You asked for an update today. They’ve been told; you’ll hear back here.');
      const text = note || 'Could you share an update on where this is?';
      await env.DB.prepare(
        "INSERT INTO comments (request_id, author_email, kind, body, followup, created_at) VALUES (?, ?, 'comment', ?, 1, ?)",
      )
        .bind(r.id, me.email, text, ts)
        .run();
      const to = r.status === 'pending_approval' ? [r.approver_email] : r.assignee_email ? [r.assignee_email] : await leads(env);
      after.push(() =>
        notify(env, ctx, to, {
          kind: 'follow_up',
          actor: me.email,
          request: rq,
          actionNeeded: true,
          subject: `${myName} asked for an update: ${r.title} (${r.ref})`,
          text: `${myName} asked for an update on this request.`,
          quote: text,
          cta: 'Reply with an update',
        }),
      );
      break;
    }

    case 'rate': {
      const rating = Number(b.rating);
      if (!(rating >= 1 && rating <= 5)) fail(400, 'Choose 1 to 5 stars.');
      Object.assign(updates, { rating: Math.round(rating), rating_comment: str(b.rating_comment, 2000) || null });
      detail.rating = Math.round(rating);
      if (r.assignee_email)
        after.push(() =>
          notify(env, ctx, [r.assignee_email], {
            kind: 'rated',
            actor: me.email,
            request: rq,
            text: `${myName} rated your work ${Math.round(rating)}/5.`,
            quote: str(b.rating_comment, 2000) || undefined,
          }),
        );
      break;
    }
  }

  if (to !== r.status) {
    // final_review and vetoed are stored as an existing status plus requests.final_review (workflow.js storedStatus).
    const st = storedStatus(to);
    if (st.status !== r.stored_status) updates.status = st.status;
    if (st.final_review) updates.final_review = st.final_review;
    else if (r.final_review === 'review' || r.final_review === 'vetoed') updates.final_review ??= null;
  }
  const cols = Object.keys(updates);
  // Optimistic concurrency: only apply if the status (and the final review state) hasn't changed since we read it.
  const res = await env.DB.prepare(
    `UPDATE requests SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ? AND status = ? AND COALESCE(final_review, '') = ?`,
  )
    .bind(...cols.map((c) => updates[c]), r.id, r.stored_status || r.status, r.final_review || '')
    .run();
  if (!res.meta.changes) fail(409, 'Someone else just updated this request. Refresh to see the latest.');
  await logEvent(env, r, me.email, action, r.status, to, detail);
  if (note && !['submit', 'resubmit', 'follow_up'].includes(action))
    await env.DB.prepare("INSERT INTO comments (request_id, author_email, kind, body, created_at) VALUES (?, ?, 'system', ?, ?)")
      .bind(r.id, me.email, `${def.label}: ${note}`, ts)
      .run();
  await touchFirstResponse(env, me, r);
  // Delivered, cancelled or reopened: its Yondr Tasks project hears it (src/lib/tasks.ts pushTasksState; retried by the sweep).
  if (['accept', 'complete', 'cancel', 'reopen'].includes(action)) after.push(() => syncTasksState(env, r.id, me.email));
  // Notifications and routing follow the saved change: they never fail it (src/lib/resilience.ts).
  for (const f of after) await quietly(`after ${action}`, f);
  return readBack(env, me, r.ref);
}

/**
 * What follows the final approval of a request that was in final review (the window closed, or Approve now): tell the
 * requester, then everything a plain approval does (routing, Yondr Tasks). Each step is run quietly by the caller.
 */
export function finalApprovalSteps(
  env: Env,
  ctx: ExecutionContext | undefined,
  actor: string,
  r: Req,
  defaultAssignee: string | null,
  rq: Note['request'],
  actorName = '',
): (() => Promise<unknown>)[] {
  const by = { email: actor } as Me;
  return [
    () =>
      notify(env, ctx, [r.requester_email], {
        kind: 'approved',
        actor,
        request: rq,
        text:
          actor === 'system'
            ? 'Final review is done. Your request is approved and with the marketing team.'
            : `${actorName || 'The final reviewer'} approved your request in final review. It’s with the marketing team now.`,
      }),
    () => routeApproved(env, ctx as ExecutionContext, by, r, defaultAssignee, rq),
    // Approved: it becomes a Yondr Tasks project (src/lib/tasks.ts), queued and retried if Tasks can't be reached.
    // The Tasks project's approver is the manager who approved it, not the final reviewer or the hourly run.
    () => queueTasksProject(env, ctx as ExecutionContext, r, r.final_review_by || actor),
  ];
}

/** After approval: route to the type's default assignee, or to the queue for leads to triage. */
async function routeApproved(env: Env, ctx: ExecutionContext, me: Me, r: Req, defaultAssignee: string | null, rq: Note['request']) {
  const type = TYPE_BY_ID[r.type_id];
  const lines = [
    { label: 'Requested by', value: r.requester_email },
    { label: 'Due', value: r.due_date || '' },
    { label: 'Priority', value: r.priority },
  ];
  // A default owner who has since been deactivated doesn't get work: it goes to the queue for a lead instead.
  if (defaultAssignee && !(await isActivePerson(env, defaultAssignee))) defaultAssignee = null;
  // The marketing task framework (src/lib/plan.ts): plan the request's steps from the team's workload. With no default
  // owner and nobody assigned yet, the owning team's person with the most free time owns it. Never fails the approval.
  const planned = await quietly('plan', () => makePlan(env, r, defaultAssignee || r.assignee_email || null), null);
  if (planned?.owner && !defaultAssignee && !r.assignee_email && (await isActivePerson(env, planned.owner)))
    defaultAssignee = planned.owner;
  if (planned?.tight) {
    const flowOwner = ((FLOWS as any)[r.type_id] || (FLOWS as any).other).owner;
    const lead = (planned.leads as any)[flowOwner];
    const to = [...new Set([defaultAssignee || r.assignee_email, lead].filter(Boolean) as string[])];
    await quietly('plan tight', () =>
      notify(env, ctx, to.length ? to : [], {
        kind: 'plan_tight',
        actor: 'system',
        request: rq,
        actionNeeded: true,
        subject: `Can’t make ${r.due_date}: ${r.title} (${r.ref})`,
        text: `With the team’s current work, the earliest this ${type?.name.toLowerCase() || 'request'} can be ready is ${planned.end}, after the requested ${r.due_date}. Agree a date with the requester, or move other work.`,
        detail: lines,
        cta: 'Open the request',
      }),
    );
    if (!to.length)
      await quietly('plan tight leads', async () =>
        notify(env, ctx, await leads(env), {
          kind: 'plan_tight',
          actor: 'system',
          request: rq,
          actionNeeded: true,
          text: `The team can’t make the requested date (${r.due_date}); the earliest is ${planned.end}.`,
          detail: lines,
          cta: 'Open the request',
        }),
      );
  }
  if (defaultAssignee && !r.assignee_email) {
    await env.DB.prepare('UPDATE requests SET assignee_email = ?, assigned_at = ? WHERE id = ? AND assignee_email IS NULL')
      .bind(defaultAssignee, now(), r.id)
      .run();
    await logEvent(env, r, 'system', 'assign', 'approved', 'approved', { assignee: defaultAssignee, auto: true });
    await syncRequest(env, ctx, r.id);
    await notify(env, ctx, [defaultAssignee], {
      kind: 'assigned',
      actor: me.email,
      request: rq,
      actionNeeded: true,
      slack: true,
      subject: `New approved work: ${r.title} (${r.ref})`,
      text: `An approved ${type?.name.toLowerCase() || 'marketing'} request is ready for you to create.`,
      detail: lines,
      cta: 'Open the brief',
    });
  } else if (!r.assignee_email) {
    await notify(env, ctx, await leads(env), {
      kind: 'queued',
      actor: me.email,
      request: rq,
      actionNeeded: true,
      slack: true,
      subject: `New approved request to assign: ${r.title} (${r.ref})`,
      text: `An approved ${type?.name.toLowerCase() || 'marketing'} request is in the queue and needs an owner.`,
      detail: lines,
      cta: 'Assign it',
    });
  } else {
    await notify(env, ctx, [r.assignee_email], {
      kind: 'assigned',
      actor: me.email,
      request: rq,
      actionNeeded: true,
      text: `An approved request assigned to you is ready to start.`,
      detail: lines,
      cta: 'Open the brief',
    });
  }
}

function briefLines(type: any, brief: Record<string, unknown>) {
  return visibleFields(type, brief)
    .filter((f: any) => f.required)
    .map((f: any) => ({ label: f.label.replace(/\?$/, ''), value: formatAnswer(f, brief[f.id]) }))
    .filter((l: any) => l.value);
}

// ------------------------------------------------------------------ watchers
export async function watch(env: Env, me: Me, ref: string, request: Request) {
  const r = await loadVisible(env, me, ref);
  const b = request.method === 'DELETE' ? {} : await body(request);
  const email = String(b.email || me.email)
    .trim()
    .toLowerCase();
  if (email !== me.email && !(r.requester_email === me.email || isMarketing(me)))
    fail(403, 'Only the requester and the marketing team can add other people.');
  if (!isEmail(email) || !allowedDomain(env, email)) fail(400, 'Add a Yondr email address.');
  if (request.method === 'DELETE') {
    const target = new URL(request.url).searchParams.get('email')?.toLowerCase() || me.email;
    if (target !== me.email && !(r.requester_email === me.email || isMarketing(me))) fail(403, 'You can only stop watching yourself.');
    await env.DB.prepare('DELETE FROM watchers WHERE request_id = ? AND email = ?').bind(r.id, target).run();
  } else {
    await ensureUser(env, email, me.email);
    await env.DB.prepare('INSERT OR IGNORE INTO watchers (request_id, email, added_by, created_at) VALUES (?, ?, ?, ?)')
      .bind(r.id, email, me.email, now())
      .run();
    if (email !== me.email && r.status !== 'draft')
      await notify(env, undefined, [email], {
        kind: 'watching',
        actor: me.email,
        request: { id: r.id, ref: r.ref, title: r.title },
        text: `${me.name || me.email} added you to follow this marketing request.`,
      });
  }
  return readBack(env, me, r.ref);
}

// ------------------------------------------------------------------ Yondr Tasks
/** GET /api/requests/:ref/tasks: the request's Tasks project, with progress as THIS viewer sees it there. */
export async function tasks(env: Env, ctx: ExecutionContext, me: Me, ref: string, request: Request) {
  const r = await loadVisible(env, me, ref);
  return json(await tasksPanel(env, ctx, request, r));
}

export { isWatcher, load };
