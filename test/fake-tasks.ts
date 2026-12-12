// A stand-in for Yondr Tasks' RequestsLink entrypoint behind the TASKS service binding in tests (vitest.config.ts).
// It behaves like tasks-portal src/integrations/requests.js: POST /link/requests is idempotent on link_id (Worker to
// Worker, no session); GET /link/requests/:link/status answers { complete }; GET /api/integrations/requests/:link/progress
// answers only for a forwarded session (yondr_session=fake-<email>) of someone on the project, else 404.
// Test controls (only here): POST /__test/down, /__test/up, /__test/complete/:link, GET /__test/state.
type Project = { id: string; body: any; creates: number; complete: boolean; people: Set<string>; states: string[]; state: string | null };
const projects = new Map<string, Project>();
let down = false;
let calls = 0;

export async function fakeTasks(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const p = url.pathname;
  if (p === '/__test/down') return ((down = true), Response.json({ ok: true }));
  if (p === '/__test/up') return ((down = false), Response.json({ ok: true }));
  if (p === '/__test/state')
    return Response.json({ calls, projects: [...projects.entries()].map(([k, v]) => ({ link: k, ...v, people: [...v.people] })) });
  const done = /^\/__test\/complete\/(.+)$/.exec(p);
  if (done) {
    const pr = projects.get(decodeURIComponent(done[1]));
    if (pr) pr.complete = url.searchParams.get('v') !== '0';
    return Response.json({ ok: !!pr });
  }
  calls++;
  if (down) return new Response('unavailable', { status: 503 });
  if (request.method === 'POST' && p === '/link/requests') {
    if (request.headers.get('cookie')) return Response.json({ error: 'no sessions on the link' }, { status: 400 });
    const b = (await request.json()) as any;
    let pr = projects.get(b.link_id);
    const created = !pr;
    if (!pr) {
      pr = { id: `p${projects.size + 1}`, body: b, creates: 1, complete: false, people: new Set(), states: [], state: null };
      projects.set(b.link_id, pr);
    } else pr.body = b;
    for (const e of [b.requester, b.approver, ...(b.assignees || [])]) if (e) pr.people.add(e);
    return Response.json({ project_id: pr.id, created, url: `https://tasks.overyondrdev.com/p/${pr.id}` }, { status: created ? 201 : 200 });
  }
  const st = /^\/link\/requests\/([^/]+)\/status$/.exec(p);
  if (st) {
    const pr = projects.get(decodeURIComponent(st[1]));
    return pr
      ? Response.json({ project_id: pr.id, complete: pr.complete, percent: pr.complete ? 100 : 25 })
      : Response.json({ error: 'Not found' }, { status: 404 });
  }
  // The request's own state (tasks-portal setRequestState): delivered | accepted | closed | cancelled | reopened.
  const sp = /^\/link\/requests\/([^/]+)\/state$/.exec(p);
  if (sp && request.method === 'POST') {
    if (request.headers.get('cookie')) return Response.json({ error: 'no sessions on the link' }, { status: 400 });
    const pr = projects.get(decodeURIComponent(sp[1]));
    if (!pr) return Response.json({ error: 'Not found.', code: 'no_link' }, { status: 404 });
    const b = (await request.json()) as any;
    const next = ({ delivered: 'delivered', accepted: 'delivered', closed: 'delivered', cancelled: 'cancelled', reopened: null } as any)[
      b.state
    ];
    if (next === undefined) return Response.json({ error: 'bad state' }, { status: 400 });
    const changed = pr.state !== next;
    pr.state = next;
    pr.states.push(b.state);
    return Response.json({ project_id: pr.id, state: next, changed });
  }
  const pg = /^\/api\/integrations\/requests\/([^/]+)\/progress$/.exec(p);
  if (pg) {
    const email = /(?:^|;\s*)yondr_session=fake-([^;]+)/.exec(request.headers.get('cookie') || '')?.[1];
    if (!email) return Response.json({ error: 'Please sign in' }, { status: 401 });
    const pr = projects.get(decodeURIComponent(pg[1]));
    if (!pr || !pr.people.has(email)) return Response.json({ error: 'Not found.' }, { status: 404 });
    return Response.json({
      project_id: pr.id,
      url: `https://tasks.overyondrdev.com/p/${pr.id}`,
      name: pr.body.title,
      status: pr.complete ? 'Complete' : 'In progress',
      percent: pr.complete ? 100 : 25,
      done: pr.complete ? 4 : 1,
      total: 4,
      next_due: pr.complete ? null : { date: '2027-01-15', title: 'First draft' },
      complete: pr.complete,
    });
  }
  return Response.json({ error: 'Not found' }, { status: 404 });
}
