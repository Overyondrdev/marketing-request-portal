// Yondr Tasks (tasks.overyondrdev.com): an approved request becomes a Tasks project, and the request page shows its
// progress (README "Yondr Tasks"; Tasks' docs/SPEC.md "Integrations").
//
// Two kinds of call over the TASKS service binding (production → yondr-tasks, staging → yondr-tasks-staging), both to
// Tasks' named entrypoint `RequestsLink`, which is reachable ONLY through a service binding (never from the internet):
//
//   1. Creating the project, and keeping its people in step (POST /link/requests): Worker to Worker, no person's session.
//      Why not the approver's own session: the approver is usually the requester's manager, who is not on the marketing
//      team's workspace in Tasks and couldn't create a project there; and a retry after Tasks was unreachable runs later
//      (from the cron or the next page view), when nobody's session is at hand. The binding-only entrypoint proves the
//      call comes from this Worker, with no token or secret to manage. The approver is sent as data (who approved), and
//      Tasks puts the project in the workspace and template that ITS owners chose in Settings → Integrations.
//      Idempotent: every request gets one random link_id (tasks_links), which Tasks stores with the project; a retry, or a
//      later call with new assignees, answers with the same project. Never two.
//
//   2. Progress on the request page (GET /api/integrations/requests/<link_id>/progress): AS THE VIEWER. Only their own
//      Yondr session cookie is forwarded (on staging also the staging test session); Tasks answers only if they can see
//      the project there, otherwise 404 and the page shows the request's own status.
//      "Is it complete?" (GET /link/requests/<link_id>/status) is Worker to Worker again (no titles, no people): the cron
//      and page views use it to mark the request "ready to deliver" for the assignee to confirm.
//
//   3. The request's own state, the other way (POST /link/requests/<link_id>/state): delivered (accepted or marked
//      delivered), cancelled or reopened here, Tasks completes the Deliver task and shows "Delivered", archives the
//      project, or restores it (pushTasksState). Sent at once after the change, and by every sweep (cron, the hourly
//      run, page views) for any link whose state Tasks hasn't confirmed: that also brought the requests delivered before
//      this existed into step. Each confirmed change is an event on the request ('tasks_state').
//
// Media releases (README "Media releases"): a request that waits for its signed releases to be verified gets its
// project only once they are ('held' until then; src/lib/releases.ts releases it). Tasks never gets the releases or
// anything in them: only "Media release: Verified ✓" as a line of the brief, and `media_release: 'verified'`.
//
// Anything going wrong (no binding, a timeout, an error) never fails the request's own change: creation is queued and
// retried with back-off (1, 5, 15, 60 minutes, then hourly; failed after 24 tries), progress shows the request's status.
import { formatAnswer, TYPE_BY_ID, visibleFields } from '../../public/js/shared/catalog.js';
import { releaseBlocks } from '../../public/js/shared/workflow.js';
import { now, parse } from './http';
import { notify } from './notify';
import { quietly } from './resilience';
import { isStaging, tasksScope } from './staging';
import { forwardCookie, libraryBase } from './library';
import { ownerFor } from '../../public/js/shared/flows.js';
import { stepsForTasks, teamsConfig } from './plan';

const TASKS_ORIGIN = 'https://tasks.overyondrdev.com'; // the host is not used for routing over a binding
const TIMEOUT_MS = 4000;
// Creating a project with the request's steps (one task per step) takes longer than a read: give it more time. A retry
// after a timeout is harmless (Tasks claims each step, so nothing is made twice).
const CREATE_TIMEOUT_MS = 20000;
const MAX_TRIES = 24;
const BACKOFF_MIN = [1, 5, 15, 60];
const RETRY_EVERY_MS = 60_000;
let lastSweep = 0;

export type TasksLink = {
  request_id: number;
  link_id: string;
  state: 'pending' | 'created' | 'failed' | 'held';
  approved_by: string;
  attempts: number;
  next_try_at: string | null;
  last_error: string | null;
  project_id: string | null;
  project_url: string | null;
  synced_at: string | null;
  tasks_done_at: string | null;
  ready_notified_at: string | null;
  state_sent?: string | null;
  state_sent_at?: string | null;
};

/** What Tasks should know about a request in this status: 'delivered', 'cancelled', or null (open). Pure. */
export function tasksStateFor(status: string): 'delivered' | 'cancelled' | null {
  return status === 'completed' ? 'delivered' : status === 'cancelled' ? 'cancelled' : null;
}

const binding = (env: Env) => (env as any).TASKS as Fetcher | undefined;
export const tasksBase = (env: Env) => String((env as any).TASKS_URL || 'https://tasks.overyondrdev.com').replace(/\/+$/, '');
const appUrl = (env: Env) => String(env.APP_URL || 'https://requests.overyondrdev.com').replace(/\/+$/, '');

/** The next retry time after `attempts` failed tries. Pure. */
export function nextTry(attempts: number, from = Date.now()) {
  const m = BACKOFF_MIN[Math.min(attempts - 1, BACKOFF_MIN.length - 1)] ?? 1;
  return new Date(from + m * 60_000).toISOString();
}

/** The brief as label/value lines (what Tasks shows read-only), from the type's fields. Pure. */
export function briefForTasks(typeId: string, brief: Record<string, unknown>) {
  const type = TYPE_BY_ID[typeId];
  if (!type) return [];
  return visibleFields(type, brief)
    .map((f: any) => ({
      label: String(f.label || f.id)
        .replace(/\?$/, '')
        .slice(0, 200),
      value: String(formatAnswer(f, brief[f.id]) || '').slice(0, 4000),
    }))
    .filter((l: { value: string }) => l.value)
    .slice(0, 60);
}

/** What Tasks gets for a request: the project's content and its people. */
/** The lead of the team that owns this request type (with this brief), or null. */
async function typeOwner(env: Env, r: any): Promise<string | null> {
  try {
    const team = ownerFor(r.type_id, parse(r.brief, {}));
    const { leads } = await teamsConfig(env);
    return ((leads as Record<string, string | null>)[team] as string) || null;
  } catch {
    return null;
  }
}

export async function payloadFor(env: Env, r: any, link: TasksLink) {
  const { results: files } = await env.DB.prepare(
    `SELECT id, name, kind, library_asset_id, library_url, library_restricted FROM files
     WHERE request_id = ? AND deleted_at IS NULL AND kind = 'reference' ORDER BY created_at LIMIT 50`,
  )
    .bind(r.id)
    .all<any>();
  const type = TYPE_BY_ID[r.type_id];
  const lib = libraryBase(env);
  return {
    link_id: link.link_id,
    request_ref: r.ref,
    title: String(r.title || r.ref).slice(0, 120),
    url: `${appUrl(env)}/requests/${r.ref}`,
    type_id: r.type_id,
    type_name: type?.name || r.type_id,
    status_label: r.status,
    due_date: r.due_date || null,
    priority: r.priority || null,
    requester: r.requester_email,
    approver: link.approved_by,
    assignees: [r.assignee_email].filter(Boolean),
    brief: [
      ...briefForTasks(r.type_id, parse(r.brief, {})),
      ...(r.release_state === 'verified' ? [{ label: 'Media release', value: 'Verified ✓' }] : []),
    ].slice(0, 60),
    media_release: r.release_state === 'verified' ? 'verified' : null,
    // The marketing task framework: the request's planned steps (src/lib/plan.ts), each with its person and dates.
    steps: await stepsForTasks(env, r.id),
    // Who manages the project's settings and permissions in Yondr Tasks (owner, 31 Dec 2026): the lead of the team that
    // owns this kind of request (flows.js ownerFor; People & routing team leads). Null when no lead is set.
    type_owner: await typeOwner(env, r),
    // Links only: a file stays in Marketing Requests (its own permission check), a library asset in the library.
    files: files.map((f: any) =>
      f.library_asset_id
        ? {
            kind: 'library',
            name: String(f.name || 'Library asset').slice(0, 200),
            asset_id: f.library_asset_id,
            url: f.library_url && String(f.library_url).startsWith(lib) ? f.library_url : `${lib}/a/${f.library_asset_id}`,
          }
        : { kind: 'file', name: String(f.name).slice(0, 200), url: `${appUrl(env)}/api/files/${f.id}` },
    ),
  };
}

async function callLink(env: Env, path: string, init: RequestInit = {}) {
  const b = binding(env);
  if (!b || typeof b.fetch !== 'function') throw new Error('no TASKS binding');
  // Staging only: our one database holds either the demo or the end-to-end tests' data; Tasks' twin puts the tests'
  // projects in its tests' database (src/lib/staging.ts tasksScope). Never sent in production.
  const scope = await tasksScope(env);
  return b.fetch(
    new Request(TASKS_ORIGIN + path, {
      ...init,
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'user-agent': 'yondr-marketing-requests',
        ...(scope ? { 'x-staging-scope': scope } : {}),
        ...(init.headers || {}),
      },
      signal: AbortSignal.timeout(path === '/link/requests' ? CREATE_TIMEOUT_MS : TIMEOUT_MS),
    }),
  );
}

/** At approval: queue the project (one row per request) and try at once. Never throws. */
export async function queueTasksProject(env: Env, ctx: ExecutionContext | undefined, r: any, approvedBy: string) {
  const ts = now();
  // Waiting for a verified media release: the project is held until then (releaseTasksHold).
  const held = releaseBlocks(r);
  await env.DB.prepare(
    `INSERT OR IGNORE INTO tasks_links (request_id, link_id, state, approved_by, next_try_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(r.id, crypto.randomUUID(), held ? 'held' : 'pending', approvedBy, held ? null : ts, ts, ts)
    .run();
  if (held) return;
  // Awaited (at most CREATE_TIMEOUT_MS; usually a few seconds): the approver's page then shows the project at once. A
  // failure only queues it.
  await quietly('tasks project', () => pushRequest(env, r.id));
}

/** Send (or re-send) a request to Tasks. Returns the row afterwards. Idempotent on Tasks' side (link_id). */
export async function pushRequest(env: Env, requestId: number): Promise<TasksLink | null> {
  const link = await env.DB.prepare('SELECT * FROM tasks_links WHERE request_id = ?').bind(requestId).first<TasksLink>();
  if (!link || link.state === 'failed' || link.state === 'held') return link;
  const r = await env.DB.prepare('SELECT * FROM requests WHERE id = ?').bind(requestId).first<any>();
  if (!r) return link;
  // Never before the media release is verified (a project created before a new release was added keeps going).
  if (link.state === 'pending' && releaseBlocks(r)) {
    await env.DB.prepare("UPDATE tasks_links SET state = 'held', next_try_at = NULL, updated_at = ? WHERE request_id = ?")
      .bind(now(), requestId)
      .run();
    return { ...link, state: 'held' };
  }
  const ts = now();
  try {
    const res = await callLink(env, '/link/requests', { method: 'POST', body: JSON.stringify(await payloadFor(env, r, link)) });
    const b = (await res.json().catch(() => null)) as any;
    if (!res.ok || !b || typeof b.project_id !== 'string')
      throw new Error(`Tasks answered ${res.status}: ${String(b?.error || '').slice(0, 200)}`);
    const url = typeof b.url === 'string' && b.url.startsWith(tasksBase(env) + '/') ? b.url : `${tasksBase(env)}/p/${b.project_id}`;
    await env.DB.prepare(
      "UPDATE tasks_links SET state = 'created', project_id = ?, project_url = ?, synced_at = ?, last_error = NULL, next_try_at = NULL, updated_at = ? WHERE request_id = ?",
    )
      .bind(b.project_id, url, ts, ts, requestId)
      .run();
    if (link.state !== 'created')
      await env.DB.prepare(
        "INSERT INTO events (request_id, actor_email, action, from_status, to_status, detail, created_at) VALUES (?, 'system', 'tasks_project', ?, ?, ?, ?)",
      )
        .bind(requestId, r.status, r.status, JSON.stringify({ project_url: url }), ts)
        .run()
        .catch(() => {});
  } catch (e) {
    const attempts = link.attempts + 1;
    const failed = link.state !== 'created' && attempts >= MAX_TRIES;
    console.error('Yondr Tasks: project not created yet; will retry', requestId, (e as Error)?.message);
    await env.DB.prepare(
      'UPDATE tasks_links SET attempts = ?, next_try_at = ?, last_error = ?, state = ?, updated_at = ? WHERE request_id = ?',
    )
      .bind(
        attempts,
        failed ? null : nextTry(attempts),
        String((e as Error)?.message || e).slice(0, 300),
        failed ? 'failed' : link.state,
        ts,
        requestId,
      )
      .run();
  }
  return env.DB.prepare('SELECT * FROM tasks_links WHERE request_id = ?').bind(requestId).first<TasksLink>();
}

/** The media release is verified (or no longer needed): create the held project now. Never throws. */
export async function releaseTasksHold(env: Env, requestId: number) {
  const res = await env.DB.prepare(
    "UPDATE tasks_links SET state = 'pending', next_try_at = ?, updated_at = ? WHERE request_id = ? AND state = 'held'",
  )
    .bind(now(), now(), requestId)
    .run();
  if (res.meta.changes) await quietly('tasks project', () => pushRequest(env, requestId));
}

/**
 * Staging only: send Tasks' twin the link ids we have, so it drops the request projects we no longer have. After the
 * demo is seeded again, in its demo (one project per demo request); after an end-to-end reset (our database is empty),
 * in its tests' database (the scope header picks it), so earlier runs' "E2E …" projects don't pile up there. Never throws.
 */
export async function syncTasksDemo(env: Env): Promise<{ synced: boolean; removed?: number }> {
  if (!isStaging(env) || !binding(env)) return { synced: false };
  try {
    const { results } = await env.DB.prepare('SELECT link_id FROM tasks_links').all<{ link_id: string }>();
    const res = await callLink(env, '/link/staging/requests-demo', {
      method: 'POST',
      body: JSON.stringify({ keep: results.map((r) => r.link_id) }),
    });
    const b = (await res.json().catch(() => null)) as any;
    return res.ok ? { synced: true, removed: Number(b?.removed) || 0 } : { synced: false };
  } catch (e) {
    console.error('Yondr Tasks demo sync failed', (e as Error)?.message);
    return { synced: false };
  }
}

/** New people on a linked request (assigned later): keep the Tasks project in step. Never throws. */
export async function syncRequest(env: Env, ctx: ExecutionContext | undefined, requestId: number) {
  const link = await env.DB.prepare("SELECT state FROM tasks_links WHERE request_id = ? AND state IN ('created', 'pending')")
    .bind(requestId)
    .first();
  if (!link) return;
  await quietly('tasks sync', () => pushRequest(env, requestId));
}

/**
 * Tell Tasks the request's state if it hasn't confirmed it yet (delivered, cancelled, or reopened). Idempotent on both
 * sides; a failure leaves it for the next sweep. Returns the state Tasks now has, or undefined when nothing was sent.
 */
export async function pushTasksState(env: Env, requestId: number, by: string | null = null) {
  const row = await env.DB.prepare(
    `SELECT t.link_id, t.state_sent, r.status, r.ref FROM tasks_links t JOIN requests r ON r.id = t.request_id
     WHERE t.request_id = ? AND t.state = 'created'`,
  )
    .bind(requestId)
    .first<{ link_id: string; state_sent: string | null; status: string; ref: string }>();
  if (!row) return undefined;
  const want = tasksStateFor(row.status);
  if ((row.state_sent || null) === want) return undefined;
  const state = want || 'reopened';
  const res = await callLink(env, `/link/requests/${encodeURIComponent(row.link_id)}/state`, {
    method: 'POST',
    body: JSON.stringify({ state, at: now(), ...(by ? { by } : {}) }),
  });
  const b = (await res.json().catch(() => null)) as any;
  // 404 no_link: Tasks no longer has the project (a staging reset); nothing more to say about it. Any other failure
  // (an older Tasks without this route answers a plain 404) is tried again by the next sweep.
  const gone = res.status === 404 && b?.code === 'no_link';
  if (!res.ok && !gone) throw new Error(`Tasks answered ${res.status}: ${String(b?.error || '').slice(0, 200)}`);
  const ts = now();
  const claim = await env.DB.prepare(
    'UPDATE tasks_links SET state_sent = ?, state_sent_at = ?, updated_at = ? WHERE request_id = ? AND state_sent IS ?',
  )
    .bind(want, ts, ts, requestId, row.state_sent || null)
    .run();
  if (claim.meta.changes)
    await env.DB.prepare(
      "INSERT INTO events (request_id, actor_email, action, from_status, to_status, detail, created_at) VALUES (?, 'system', 'tasks_state', ?, ?, ?, ?)",
    )
      .bind(requestId, row.status, row.status, JSON.stringify({ state, changed: !!b?.changed, found: res.ok }), ts)
      .run()
      .catch(() => {});
  return want;
}

/** After a request is delivered, cancelled or reopened: tell Tasks now (the sweep retries if it can't). Never throws. */
export async function syncTasksState(env: Env, requestId: number, by: string | null = null) {
  await quietly('tasks state', () => pushTasksState(env, requestId, by));
}

/** Links whose state Tasks hasn't confirmed (at most 25 a run): the sweep sends them. */
export async function sweepTasksState(env: Env) {
  const { results } = await env.DB.prepare(
    `SELECT t.request_id FROM tasks_links t JOIN requests r ON r.id = t.request_id WHERE t.state = 'created' AND (
       (r.status = 'completed' AND t.state_sent IS NOT 'delivered') OR (r.status = 'cancelled' AND t.state_sent IS NOT 'cancelled')
       OR (r.status NOT IN ('completed', 'cancelled') AND t.state_sent IS NOT NULL)) ORDER BY t.request_id LIMIT 25`,
  ).all<{ request_id: number }>();
  for (const x of results) await quietly('tasks state', () => pushTasksState(env, x.request_id));
  return results.length;
}

/** Retry what is due (queued projects) and check completed projects. Cron, and at most once a minute after page views. */
export async function sweepTasks(env: Env, nowMs = Date.now()) {
  const ts = new Date(nowMs).toISOString();
  const { results: due } = await env.DB.prepare(
    "SELECT request_id FROM tasks_links WHERE state = 'pending' AND (next_try_at IS NULL OR next_try_at <= ?) ORDER BY next_try_at LIMIT 10",
  )
    .bind(ts)
    .all<{ request_id: number }>();
  for (const d of due) await quietly('tasks retry', () => pushRequest(env, d.request_id));
  const { results: open } = await env.DB.prepare(
    `SELECT t.request_id FROM tasks_links t JOIN requests r ON r.id = t.request_id
     WHERE t.state = 'created' AND r.status IN ('approved', 'in_progress', 'on_hold') ORDER BY t.synced_at LIMIT 25`,
  ).all<{ request_id: number }>();
  for (const o of open) await quietly('tasks status', () => checkComplete(env, undefined, o.request_id));
  const states = await quietly('tasks state', () => sweepTasksState(env), 0);
  return { retried: due.length, checked: open.length, states };
}
export function maybeSweep(env: Env, ctx: ExecutionContext | undefined) {
  if (Date.now() - lastSweep < RETRY_EVERY_MS || !binding(env)) return;
  lastSweep = Date.now();
  const work = quietly('tasks sweep', () => sweepTasks(env));
  if (ctx?.waitUntil) ctx.waitUntil(work);
}
export function resetTasksSweep() {
  lastSweep = 0;
}

/**
 * Is the Tasks project complete? If so (and it wasn't before), mark the request "ready to deliver" and tell the
 * assignee: they confirm with the usual Send for review / Mark delivered. If it reopened, clear the mark.
 */
export async function checkComplete(env: Env, ctx: ExecutionContext | undefined, requestId: number) {
  const link = await env.DB.prepare("SELECT * FROM tasks_links WHERE request_id = ? AND state = 'created'")
    .bind(requestId)
    .first<TasksLink>();
  if (!link) return null;
  const res = await callLink(env, `/link/requests/${encodeURIComponent(link.link_id)}/status`);
  if (!res.ok) return null;
  const s = (await res.json().catch(() => null)) as any;
  if (!s || typeof s.complete !== 'boolean') return null;
  const ts = now();
  await env.DB.prepare('UPDATE tasks_links SET synced_at = ? WHERE request_id = ?').bind(ts, requestId).run();
  if (s.complete && !link.tasks_done_at) {
    const r = await env.DB.prepare('SELECT id, ref, title, status, assignee_email FROM requests WHERE id = ?').bind(requestId).first<any>();
    const claim = await env.DB.prepare(
      'UPDATE tasks_links SET tasks_done_at = ?, ready_notified_at = ? WHERE request_id = ? AND tasks_done_at IS NULL',
    )
      .bind(ts, ts, requestId)
      .run();
    if (claim.meta.changes && r && ['approved', 'in_progress', 'on_hold'].includes(r.status)) {
      await env.DB.prepare(
        "INSERT INTO events (request_id, actor_email, action, from_status, to_status, detail, created_at) VALUES (?, 'system', 'tasks_complete', ?, ?, ?, ?)",
      )
        .bind(r.id, r.status, r.status, JSON.stringify({ project_url: link.project_url }), ts)
        .run()
        .catch(() => {});
      await notify(env, ctx, [r.assignee_email], {
        kind: 'tasks_complete',
        actor: 'system',
        request: { id: r.id, ref: r.ref, title: r.title },
        actionNeeded: true,
        subject: `Ready to deliver: ${r.title} (${r.ref})`,
        text: 'Every task in Yondr Tasks is done. Send the work for review, or mark it delivered.',
        cta: 'Deliver the work',
      });
    }
  } else if (!s.complete && link.tasks_done_at) {
    await env.DB.prepare('UPDATE tasks_links SET tasks_done_at = NULL WHERE request_id = ?').bind(requestId).run();
  }
  return s;
}

/**
 * GET /api/requests/:ref/tasks: the Tasks panel on the request page, for someone who can see the request (the caller
 * checked). Progress comes from Tasks AS THIS VIEWER; without access there, only the request's own state.
 */
export async function tasksPanel(env: Env, ctx: ExecutionContext | undefined, request: Request, r: any) {
  maybeSweep(env, ctx);
  let link = await env.DB.prepare('SELECT * FROM tasks_links WHERE request_id = ?').bind(r.id).first<TasksLink>();
  if (!link) return { linked: false };
  // Due for a retry: try now (one call), so the page doesn't wait for the cron.
  if (link.state === 'pending' && (!link.next_try_at || link.next_try_at <= now()))
    link = (await quietly('tasks retry', () => pushRequest(env, r.id), link)) || link;
  if (link.state !== 'created')
    return { linked: true, state: link.state, attempts: link.attempts, held_for_release: link.state === 'held' };
  // Delivered or cancelled here: the page shows the request's own state, never the project's task count (`closed`;
  // Tasks is told too, pushTasksState). Someone who can see the project there still gets "Open in Tasks".
  const closed = tasksStateFor(r.status);
  if (closed && (link.state_sent || null) !== closed) await quietly('tasks state', () => pushTasksState(env, r.id));
  let progress: any = null;
  const cookie = forwardCookie(request.headers.get('cookie'), isStaging(env));
  if (cookie) {
    try {
      const res = await callLink(env, `/api/integrations/requests/${encodeURIComponent(link.link_id)}/progress`, { headers: { cookie } });
      if (res.ok) progress = await res.json().catch(() => null);
    } catch (e) {
      console.error('Yondr Tasks progress unavailable', (e as Error)?.message);
    }
  }
  if (!closed && progress && typeof progress.complete === 'boolean' && progress.complete !== !!link.tasks_done_at)
    await quietly('tasks complete', () => checkComplete(env, ctx, r.id));
  const fresh = await env.DB.prepare('SELECT tasks_done_at FROM tasks_links WHERE request_id = ?')
    .bind(r.id)
    .first<{ tasks_done_at: string | null }>();
  return {
    linked: true,
    state: 'created',
    // Only when the viewer can see the project in Tasks: otherwise null (the page shows the request's own status).
    progress: progress && typeof progress.percent === 'number' ? cleanProgress(env, progress, link) : null,
    closed,
    ready_to_deliver: !!fresh?.tasks_done_at && ['approved', 'in_progress', 'on_hold'].includes(r.status),
  };
}

/** Only the fields the page shows, with the link forced onto Tasks' own host. Pure. */
export function cleanProgress(env: Env, p: any, link: Pick<TasksLink, 'project_url' | 'project_id'>) {
  const base = tasksBase(env);
  const url = typeof p.url === 'string' && p.url.startsWith(base + '/') ? p.url : link.project_url || `${base}/p/${link.project_id}`;
  const due =
    p.next_due && typeof p.next_due.date === 'string'
      ? { date: p.next_due.date.slice(0, 10), title: String(p.next_due.title || '').slice(0, 200) }
      : null;
  return {
    url,
    name: String(p.name || '').slice(0, 120),
    status: String(p.status || '').slice(0, 40),
    percent: Math.max(0, Math.min(100, Math.round(p.percent))),
    done: Number(p.done) || 0,
    total: Number(p.total) || 0,
    next_due: due,
    complete: !!p.complete,
  };
}
