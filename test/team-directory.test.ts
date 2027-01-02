// Who's who keeps everyone in the staff directory, even someone switched off in the portal (owner, 2 Jan 2027: a manager
// switched off by mistake hid her whole team). Fictional people only.
import { env, exports } from 'cloudflare:workers';
import { beforeAll, expect, it } from 'vitest';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const OWNER = 'alex.owner@overyondr.com';
const MGR = 'megan.manager@overyondr.com';
const REP = 'pat.report@overyondr.com';
async function call(who: string, method: string, path: string) {
  const res = await worker.fetch(
    new Request('https://requests.example' + path, { method, headers: { 'x-dev-email': who, 'x-requested-with': 'mrp' } }),
  );
  return { status: res.status, ...((await res.json().catch(() => ({}))) as any) };
}

beforeAll(async () => {
  await (env as any).DIRECTORY.put(
    'directory:v1',
    JSON.stringify({
      people: [
        { email: MGR, name: 'Megan Manager', title: 'Regional Manager' },
        { email: REP, name: 'Pat Report', title: 'Partner Success Manager', manager: MGR },
      ],
    }),
  );
});

it('keeps a manager who is in the staff directory even when switched off in the portal, with their team under them', async () => {
  await call(MGR, 'GET', '/api/me');
  await env.DB.prepare('UPDATE users SET active = 0 WHERE email = ?').bind(MGR).run();
  const t = await call(OWNER, 'GET', '/api/team');
  expect(t.status).toBe(200);
  expect(t.people.some((p: any) => p.email === MGR)).toBe(true);
  expect(t.people.find((p: any) => p.email === REP)?.manager).toBe(MGR);
});
