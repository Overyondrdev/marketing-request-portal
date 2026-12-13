// The Yondr home's hub API (src/lib/hub.ts): only through the binding-only `Hub` entrypoint, as the person, and only
// what that person may open here.
import { exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { needOf, stageOf } from '../src/lib/hub';

type Fetcher = { fetch(r: Request): Promise<Response> };
const worker = (exports as unknown as { default: Fetcher }).default;
const hub = (exports as unknown as { Hub: Fetcher }).Hub;

const SAM = 'sam.requester@overyondr.com',
  MGR = 'morgan.manager@overyondr.com',
  DANA = 'dana.designer@overyondr.com',
  OWNER = 'alex.owner@overyondr.com',
  PAT = 'pat.nobody@overyondr.com';

async function call(who: string, method: string, path: string, body?: unknown) {
  const res = await worker.fetch(
    new Request('https://requests.example' + path, {
      method,
      headers: { 'x-dev-email': who, 'x-requested-with': 'mrp', 'content-type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  );
  return { status: res.status, ...((await res.json().catch(() => ({}))) as any) };
}
async function viaHub(who: string, path: string) {
  const res = await hub.fetch(new Request('https://requests.example' + path, { headers: { 'x-dev-email': who } }));
  return { status: res.status, cache: res.headers.get('cache-control'), body: (await res.json()) as any };
}
const due = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);

let ref = '';
beforeAll(async () => {
  for (const e of [SAM, MGR, DANA, OWNER, PAT]) await call(e, 'GET', '/api/me');
  await call(OWNER, 'PUT', `/api/admin/people/${DANA}`, { role: 'marketing' });
  await call(OWNER, 'PUT', `/api/admin/people/${MGR}`, { is_approver: true });
  const { request } = await call(SAM, 'POST', '/api/requests', { type_id: 'presentation' });
  ref = request.ref;
  await call(SAM, 'PATCH', `/api/requests/${ref}`, {
    title: 'Hub district deck',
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
  const s = await call(SAM, 'POST', `/api/requests/${ref}/actions/submit`, {});
  expect(s.request.status).toBe('pending_approval');
});

describe('hub API', () => {
  it('the public host answers 404 on /api/hub/*, even signed in', async () => {
    for (const p of ['/api/hub/summary', '/api/hub/search?q=deck', '/api/hub/']) expect((await call(SAM, 'GET', p)).status).toBe(404);
  });
  it('the Hub entrypoint: GET on its two paths only; signed out is 401', async () => {
    expect((await hub.fetch(new Request('https://requests.example/api/me', { headers: { 'x-dev-email': SAM } }))).status).toBe(404);
    expect(
      (await hub.fetch(new Request('https://requests.example/api/hub/summary', { method: 'POST', headers: { 'x-dev-email': SAM } })))
        .status,
    ).toBe(404);
    const out = await hub.fetch(new Request('https://requests.example/api/hub/summary', { headers: { 'x-dev-email': 'eve@example.com' } }));
    expect(out.status).toBe(401);
  });
  it('the approver sees the approval in needs_you; the requester sees it in mine', async () => {
    const m = await viaHub(MGR, '/api/hub/summary');
    expect(m.status).toBe(200);
    expect(m.cache).toMatch(/no-store/);
    expect(m.body.portal).toBe('requests');
    const item = m.body.needs_you.find((n: any) => n.id === ref);
    expect(item).toMatchObject({ kind: 'approval', stage: 'approval', action: 'Approve', title: 'Hub district deck', from: SAM });
    expect(item.url).toMatch(new RegExp(`/requests/${ref}$`));
    expect(m.body.counts.approvals).toBeGreaterThanOrEqual(1);

    const s = await viaHub(SAM, '/api/hub/summary');
    expect(s.body.role).toBe('requester');
    expect(s.body.needs_you.some((n: any) => n.id === ref)).toBe(false);
    expect(s.body.mine.find((n: any) => n.id === ref)).toMatchObject({ stage: 'approval' });
  });
  it('someone unrelated sees nothing of it, in the summary or in search', async () => {
    const p = await viaHub(PAT, '/api/hub/summary');
    expect(p.body.needs_you).toEqual([]);
    expect(p.body.mine).toEqual([]);
    const s = await viaHub(PAT, '/api/hub/search?q=district');
    expect(s.body.results).toEqual([]);
  });
  it('search: by title or reference, only what the person may open, at most 8', async () => {
    const s = await viaHub(SAM, '/api/hub/search?q=district');
    expect(s.body.results[0]).toMatchObject({ type: 'request', id: ref, title: 'Hub district deck' });
    expect((await viaHub(MGR, `/api/hub/search?q=${ref}`)).body.results.map((r: any) => r.id)).toContain(ref);
    expect((await viaHub(DANA, '/api/hub/search?q=district')).body.results.map((r: any) => r.id)).toContain(ref); // marketing sees all
    expect((await viaHub(SAM, '/api/hub/search?q=d')).body.results).toEqual([]); // too short
  });
  it('maps statuses to the flow and to what they ask of the person (pure)', () => {
    expect(stageOf('pending_approval')).toBe('approval');
    expect(stageOf('in_progress')).toBe('tasks');
    expect(stageOf('in_review')).toBe('review');
    expect(stageOf('completed')).toBe('library');
    expect(stageOf('approved')).toBe('request');
    expect(needOf({ email: SAM }, { status: 'in_review', requester_email: SAM, my_questions: 0 }).kind).toBe('round');
    expect(needOf({ email: SAM }, { status: 'needs_info', requester_email: SAM, my_questions: 1 }).kind).toBe('question');
    expect(needOf({ email: MGR, final_reviewer: true }, { status: 'final_review', requester_email: SAM, my_questions: 0 }).kind).toBe(
      'final_review',
    );
  });
});
