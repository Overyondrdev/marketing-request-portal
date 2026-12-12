// Staging only (src/lib/staging.ts tasksScope, src/lib/tasks.ts syncTasksDemo): our one staging database holds either
// the demo or the end-to-end tests' data. Calls to Yondr Tasks' twin say which (x-staging-scope), so the tests'
// projects land in its tests' database; after a demo seed we send the link ids we have, so its demo keeps one project
// per request. Production sends neither.
import { env, exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { pushRequest, syncTasksDemo } from '../src/lib/tasks';
import { resetStaging, stagingRoute, tasksScope } from '../src/lib/staging';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const SAM = 'sam.requester@overyondr.com',
  MGR = 'morgan.manager@overyondr.com',
  DANA = 'dana.designer@overyondr.com',
  OWNER = 'alex.owner@overyondr.com';
const E = env as unknown as Env & { TASKS: Fetcher };

async function call(who: string, method: string, path: string, body?: unknown) {
  const res = await worker.fetch(
    new Request('https://requests.example' + path, {
      method,
      headers: { 'x-dev-email': who, 'x-requested-with': 'mrp', 'content-type': 'application/json', cookie: `yondr_session=fake-${who}` },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  );
  return { status: res.status, ...((await res.json().catch(() => ({}))) as any) };
}
const due = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);

/** A stand-in for Tasks' twin that records what it was sent. */
function recorder() {
  const seen: { path: string; scope: string | null; body: any }[] = [];
  const fetcher = {
    async fetch(r: Request) {
      const body = r.method === 'POST' ? await r.json().catch(() => null) : null;
      seen.push({ path: new URL(r.url).pathname, scope: r.headers.get('x-staging-scope'), body });
      if (new URL(r.url).pathname === '/link/staging/requests-demo') return Response.json({ ok: true, kept: 1, removed: 3 });
      return Response.json({ project_id: 'p9', created: true, url: 'https://staging-tasks.overyondrdev.com/p/p9' }, { status: 201 });
    },
  };
  return { seen, fetcher };
}

let requestId = 0;
let linkId = '';
beforeAll(async () => {
  for (const e of [SAM, MGR, DANA, OWNER]) await call(e, 'GET', '/api/me');
  await call(OWNER, 'PUT', `/api/admin/people/${DANA}`, { role: 'marketing' });
  await call(OWNER, 'PUT', `/api/admin/people/${MGR}`, { is_approver: true });
  const { request } = await call(SAM, 'POST', '/api/requests', { type_id: 'presentation' });
  await call(SAM, 'PATCH', `/api/requests/${request.ref}`, {
    title: 'Partner summit deck',
    due_date: due(30),
    approver_email: MGR,
    brief: { objective: 'Win partners.', audience: ['Schools (K-12)'], purpose: 'sales', starting_point: 'new', file_format: 'PowerPoint' },
  });
  await call(SAM, 'POST', `/api/requests/${request.ref}/actions/submit`, {});
  expect((await call(MGR, 'POST', `/api/requests/${request.ref}/actions/approve`, {})).request.status).toBe('approved');
  const row = await E.DB.prepare('SELECT t.request_id, t.link_id FROM tasks_links t JOIN requests r ON r.id = t.request_id WHERE r.ref = ?')
    .bind(request.ref)
    .first<any>();
  requestId = row.request_id;
  linkId = row.link_id;
});

describe('Yondr Tasks staging scope', () => {
  it('production: no scope header, no demo sync', async () => {
    const { seen, fetcher } = recorder();
    const prod = { ...E, TASKS: fetcher } as unknown as Env;
    expect(await tasksScope(prod)).toBeNull();
    await pushRequest(prod, requestId);
    expect(seen.at(-1)).toMatchObject({ path: '/link/requests', scope: null });
    expect(await syncTasksDemo(prod)).toEqual({ synced: false });
    expect(seen.some((s) => s.path === '/link/staging/requests-demo')).toBe(false);
  });

  it("staging: the demo by default; the tests' data after a CI reset (no body); the demo again after a demo reset", async () => {
    const { seen, fetcher } = recorder();
    const stg = { ...E, STAGING: '1', TASKS: fetcher } as unknown as Env;
    expect(await tasksScope(stg)).toBe('demo');
    await pushRequest(stg, requestId);
    expect(seen.at(-1)).toMatchObject({ path: '/link/requests', scope: 'demo' });
    // The demo: after a seed, the link ids we have go to Tasks, which drops the projects of earlier seeds.
    expect(await syncTasksDemo(stg)).toEqual({ synced: true, removed: 3 });
    expect(seen.at(-1)).toMatchObject({ path: '/link/staging/requests-demo', scope: 'demo', body: { keep: [linkId] } });
  });

  it("staging: the end-to-end tests' reset marks the database as theirs; Tasks' tests' database drops the earlier runs' projects", async () => {
    const { seen, fetcher } = recorder();
    const stg = { ...E, STAGING: '1', TASKS: fetcher } as unknown as Env;
    // A CI key, as the tests hold one.
    const key = 'k'.repeat(40);
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)))]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const url = new URL('https://staging-requests.overyondrdev.com/__staging/reset');
    const ci = (body?: unknown) =>
      stagingRoute(
        new Request(url, {
          method: 'POST',
          headers: { 'x-staging-key': key, 'content-type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        }),
        stg,
        url,
        null,
      );
    await (await import('../src/lib/staging')).stagingTables(stg);
    await E.DB.prepare("INSERT OR IGNORE INTO staging_test_keys (hash, label, created_by, created_at) VALUES (?, 'ci', 'x', 'now')")
      .bind(hash)
      .run();
    const r = await ci();
    expect(r.status).toBe(200);
    const out = (await r.json()) as any;
    expect(out.scope).toBe('e2e');
    expect(out.tasks).toEqual({ synced: true, removed: 3 });
    expect(await tasksScope(stg)).toBe('e2e');
    // Our database is empty now: Tasks' twin keeps none of the request projects in its tests' database (the e2e scope).
    expect(seen).toEqual([{ path: '/link/staging/requests-demo', scope: 'e2e', body: { keep: [] } }]);
    // scripts/seed.mjs: { demo: true }.
    expect(((await (await ci({ demo: true })).json()) as any).scope).toBe('demo');
    expect(await tasksScope(stg)).toBe('demo');
    // "Reset the demo" (resetStaging's default) is the demo too.
    await resetStaging(stg, { scope: 'e2e' });
    expect(await tasksScope(stg)).toBe('e2e');
    await resetStaging(stg);
    expect(await tasksScope(stg)).toBe('demo');
  });
});
