// Yondr Tasks (src/lib/tasks.ts): an approved request becomes a Tasks project over the TASKS binding (a stand-in here:
// test/fake-tasks.ts), never twice, queued and retried when Tasks can't be reached; progress on the request page as the
// viewer; "ready to deliver" when the project is complete.
import { env, exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { briefForTasks, cleanProgress, nextTry, resetTasksSweep, sweepTasks, sweepTasksState, tasksStateFor } from '../src/lib/tasks';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const SAM = 'sam.requester@overyondr.com',
  MGR = 'morgan.manager@overyondr.com',
  DANA = 'dana.designer@overyondr.com',
  OWNER = 'alex.owner@overyondr.com',
  OTHER = 'pat.other@overyondr.com';
const E = env as unknown as Env & { TASKS: Fetcher };
const tasks = (path: string, method = 'POST') =>
  E.TASKS.fetch(new Request('https://tasks.test' + path, { method })).then((r) => r.json<any>());

async function call(who: string, method: string, path: string, body?: unknown, cookie: string | null = `yondr_session=fake-${who}`) {
  const res = await worker.fetch(
    new Request('https://requests.example' + path, {
      method,
      headers: { 'x-dev-email': who, 'x-requested-with': 'mrp', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  );
  return { status: res.status, ...((await res.json().catch(() => ({}))) as any) };
}
const due = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
const linkOf = (ref: string) =>
  E.DB.prepare('SELECT t.* FROM tasks_links t JOIN requests r ON r.id = t.request_id WHERE r.ref = ?').bind(ref).first<any>();

beforeAll(async () => {
  for (const e of [SAM, MGR, DANA, OWNER]) await call(e, 'GET', '/api/me');
  await call(OWNER, 'PUT', `/api/admin/people/${DANA}`, { role: 'marketing' });
  await call(OWNER, 'PUT', `/api/admin/people/${MGR}`, { is_approver: true });
  await call(OWNER, 'PUT', '/api/admin/types/presentation', { default_assignee: DANA });
});

async function submitted(title = 'District deck') {
  const { request } = await call(SAM, 'POST', '/api/requests', { type_id: 'presentation' });
  await call(SAM, 'PATCH', `/api/requests/${request.ref}`, {
    title,
    due_date: due(30),
    approver_email: MGR,
    brief: {
      objective: 'Help sales win districts.',
      audience: ['Schools (K-12)'],
      purpose: 'sales',
      starting_point: 'new',
      file_format: 'PowerPoint',
    },
  });
  expect((await call(SAM, 'POST', `/api/requests/${request.ref}/actions/submit`, {})).request.status).toBe('pending_approval');
  return request.ref as string;
}

describe('Yondr Tasks', () => {
  it('approval makes one project with the brief, files, due date and people; no session is sent on the link', async () => {
    const ref = await submitted();
    expect(await linkOf(ref)).toBeNull();
    const ap = await call(MGR, 'POST', `/api/requests/${ref}/actions/approve`, {});
    expect(ap.request.status).toBe('approved');
    const link = await linkOf(ref);
    expect(link.state).toBe('created');
    expect(link.approved_by).toBe(MGR);
    expect(link.project_url).toMatch(/^https:\/\/tasks\.overyondrdev\.com\/p\/p\d+$/);
    const st = await tasks('/__test/state', 'GET');
    const pr = st.projects.find((p: any) => p.link === link.link_id);
    expect(pr.creates).toBe(1);
    expect(pr.body).toMatchObject({
      request_ref: ref,
      title: 'District deck',
      type_id: 'presentation',
      due_date: due(30),
      requester: SAM,
      approver: MGR,
    });
    expect(pr.body.assignees).toEqual([DANA]); // the type's default assignee, routed at approval
    expect(pr.body).toHaveProperty('type_owner'); // the owning team's lead manages the project in Tasks (null: no lead set)
    expect(pr.body.url).toMatch(new RegExp(`/requests/${ref}$`));
    expect(pr.body.brief.some((l: any) => /Help sales win districts/.test(l.value))).toBe(true);
    // Approving again is refused by the workflow; a retry or sync answers with the same project (never two).
    expect((await call(MGR, 'POST', `/api/requests/${ref}/actions/approve`, {})).status).toBe(409);
  });

  it('Tasks unreachable: approval still succeeds, the project is queued and created once on retry', async () => {
    const ref = await submitted('Spring flyer');
    await tasks('/__test/down');
    const ap = await call(MGR, 'POST', `/api/requests/${ref}/actions/approve`, {});
    expect(ap.status).toBe(200);
    expect(ap.request.status).toBe('approved');
    let link = await linkOf(ref);
    expect(link.state).toBe('pending');
    expect(link.attempts).toBe(1);
    expect(link.next_try_at > new Date().toISOString()).toBe(true);
    // The request page shows "setting up" meanwhile.
    expect((await call(SAM, 'GET', `/api/requests/${ref}/tasks`)).state).toBe('pending');
    await tasks('/__test/up');
    // Not due yet: nothing happens. Due: created, once.
    await sweepTasks(E);
    expect((await linkOf(ref)).state).toBe('pending');
    await sweepTasks(E, Date.now() + 2 * 60_000);
    link = await linkOf(ref);
    expect(link.state).toBe('created');
    await sweepTasks(E, Date.now() + 120 * 60_000);
    const st = await tasks('/__test/state', 'GET');
    expect(st.projects.filter((p: any) => p.body.title === 'Spring flyer')).toHaveLength(1);
  });

  it('progress as the viewer: people on the project see it; others see only the request status', async () => {
    const ref = await submitted('Webinar slides');
    await call(MGR, 'POST', `/api/requests/${ref}/actions/approve`, {});
    const mine = await call(SAM, 'GET', `/api/requests/${ref}/tasks`);
    expect(mine).toMatchObject({ linked: true, state: 'created', ready_to_deliver: false });
    expect(mine.progress).toMatchObject({ percent: 25, done: 1, total: 4, next_due: { date: '2027-01-15', title: 'First draft' } });
    expect(mine.progress.url).toMatch(/^https:\/\/tasks\.overyondrdev\.com\/p\//);
    // OWNER can see the request here but isn't on the project in Tasks: no progress.
    const lead = await call(OWNER, 'GET', `/api/requests/${ref}/tasks`);
    expect(lead.linked).toBe(true);
    expect(lead.progress).toBeNull();
    // No session to forward: no progress either.
    expect((await call(SAM, 'GET', `/api/requests/${ref}/tasks`, undefined, null)).progress).toBeNull();
    // Someone who can't see the request: 404, as everywhere.
    expect((await call(OTHER, 'GET', `/api/requests/${ref}/tasks`)).status).toBe(404);
  });

  it('a complete project marks the request "ready to deliver" for the assignee (once), cleared if it reopens', async () => {
    resetTasksSweep();
    const ref = await submitted('Case study');
    await call(MGR, 'POST', `/api/requests/${ref}/actions/approve`, {});
    const link = await linkOf(ref);
    await tasks(`/__test/complete/${link.link_id}`);
    const t = await call(DANA, 'GET', `/api/requests/${ref}/tasks`);
    expect(t.ready_to_deliver).toBe(true);
    expect((await linkOf(ref)).tasks_done_at).toBeTruthy();
    const inbox = await call(DANA, 'GET', '/api/notifications');
    const notes = (inbox.items || inbox.notifications || []).filter((n: any) => n.kind === 'tasks_complete' && n.ref === ref);
    expect(notes).toHaveLength(1);
    // The request didn't move by itself: the assignee confirms with Send for review / Mark delivered.
    expect((await call(SAM, 'GET', `/api/requests/${ref}`)).request.status).toBe('approved');
    await sweepTasks(E);
    expect(
      (await call(DANA, 'GET', '/api/notifications')).items?.filter?.((n: any) => n.kind === 'tasks_complete' && n.ref === ref).length ?? 1,
    ).toBe(1);
    await tasks(`/__test/complete/${link.link_id}?v=0`);
    await sweepTasks(E);
    expect((await linkOf(ref)).tasks_done_at).toBeNull();
  });

  it('a later assignee is sent to Tasks too (same project)', async () => {
    await call(OWNER, 'PUT', '/api/admin/types/presentation', { default_assignee: null });
    const ref = await submitted('Board pack');
    await call(MGR, 'POST', `/api/requests/${ref}/actions/approve`, {});
    const link = await linkOf(ref);
    let pr = (await tasks('/__test/state', 'GET')).projects.find((p: any) => p.link === link.link_id);
    expect(pr.body.assignees).toEqual([]);
    expect((await call(OWNER, 'POST', `/api/requests/${ref}/actions/assign`, { assignee: DANA })).status).toBe(200);
    pr = (await tasks('/__test/state', 'GET')).projects.find((p: any) => p.link === link.link_id);
    expect(pr.body.assignees).toEqual([DANA]);
    expect(pr.creates).toBe(1);
    await call(OWNER, 'PUT', '/api/admin/types/presentation', { default_assignee: DANA });
  });

  it('delivered here tells Tasks (once), the page shows Delivered, not the task count; cancel and reopen follow', async () => {
    const ref = await submitted('Open-house flyer');
    await call(MGR, 'POST', `/api/requests/${ref}/actions/approve`, {});
    const link = await linkOf(ref);
    const projectOf = async () => (await tasks('/__test/state', 'GET')).projects.find((p: any) => p.link === link.link_id);
    expect((await call(DANA, 'POST', `/api/requests/${ref}/actions/start`, { estimated_date: due(10) })).request.status).toBe(
      'in_progress',
    );
    expect((await call(DANA, 'POST', `/api/requests/${ref}/actions/complete`, {})).request.status).toBe('completed');
    expect((await projectOf()).states).toEqual(['delivered']);
    expect((await linkOf(ref)).state_sent).toBe('delivered');
    // The page: Delivered (closed), and the viewer who can see the project still gets "Open in Tasks".
    const page = await call(SAM, 'GET', `/api/requests/${ref}/tasks`);
    expect(page).toMatchObject({ linked: true, state: 'created', closed: 'delivered', ready_to_deliver: false });
    expect(page.progress.url).toMatch(/^https:\/\/tasks\.overyondrdev\.com\/p\//);
    // In step: neither the page nor the sweep sends it again.
    await sweepTasksState(E);
    expect((await projectOf()).states).toEqual(['delivered']);
    const ev = await E.DB.prepare(
      "SELECT COUNT(*) AS n FROM events e JOIN requests r ON r.id = e.request_id WHERE r.ref = ? AND e.action = 'tasks_state'",
    )
      .bind(ref)
      .first<{ n: number }>();
    expect(ev!.n).toBe(1);
    // Reopened, then cancelled.
    expect((await call(DANA, 'POST', `/api/requests/${ref}/actions/reopen`, { note: 'One more size' })).request.status).toBe('in_progress');
    expect((await linkOf(ref)).state_sent).toBeNull();
    expect((await call(SAM, 'POST', `/api/requests/${ref}/actions/cancel`, { note: 'Event moved' })).request.status).toBe('cancelled');
    expect((await projectOf()).states).toEqual(['delivered', 'reopened', 'cancelled']);
    expect((await call(SAM, 'GET', `/api/requests/${ref}/tasks`)).closed).toBe('cancelled');
  });

  it('requests delivered while Tasks was unreachable (or before this existed) are brought into step by the sweep', async () => {
    const ref = await submitted('Principal FAQ');
    await call(MGR, 'POST', `/api/requests/${ref}/actions/approve`, {});
    const link = await linkOf(ref);
    await call(DANA, 'POST', `/api/requests/${ref}/actions/start`, { estimated_date: due(10) });
    await tasks('/__test/down');
    expect((await call(DANA, 'POST', `/api/requests/${ref}/actions/complete`, {})).request.status).toBe('completed');
    await tasks('/__test/up');
    expect((await linkOf(ref)).state_sent).toBeNull();
    // As a request delivered before this existed looks: delivered, nothing sent.
    expect(await sweepTasksState(E)).toBeGreaterThanOrEqual(1);
    expect((await linkOf(ref)).state_sent).toBe('delivered');
    const pr = (await tasks('/__test/state', 'GET')).projects.find((p: any) => p.link === link.link_id);
    expect(pr.states).toEqual(['delivered']);
    expect(await sweepTasksState(E)).toBe(0);
  });

  it("pure helpers: back-off, brief lines, progress cleaned to Tasks' own host", () => {
    expect(nextTry(1, 0)).toBe(new Date(60_000).toISOString());
    expect([tasksStateFor('completed'), tasksStateFor('cancelled'), tasksStateFor('in_review')]).toEqual(['delivered', 'cancelled', null]);
    expect(nextTry(9, 0)).toBe(new Date(3_600_000).toISOString());
    expect(briefForTasks('nope', {})).toEqual([]);
    expect(briefForTasks('presentation', { objective: 'Win' }).find((l: any) => l.value === 'Win')).toBeTruthy();
    const p = cleanProgress(
      E,
      { url: 'https://evil.example/p/1', percent: 140, next_due: { date: '2027-01-01T00:00', title: 'x' } },
      {
        project_url: 'https://tasks.overyondrdev.com/p/abc',
        project_id: 'abc',
      },
    );
    expect(p.url).toBe('https://tasks.overyondrdev.com/p/abc');
    expect(p.percent).toBe(100);
    expect(p.next_due).toEqual({ date: '2027-01-01', title: 'x' });
  });
});
