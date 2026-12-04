// Roles from Yondr Ops (src/api/ops-roles.ts) on staging: the requests Ops sends (the person's own session, the CSRF
// header, Origin https://ops.overyondrdev.com). Ops has no staging twin, so this plays Ops.
import { test, expect } from '@playwright/test';
import { P, api, pageAs } from './helpers.mjs';

const OPS = 'https://ops.overyondrdev.com';
const ops = (page, method, data) =>
  page.context().request.fetch('/api/ops/roles', {
    method,
    headers: { origin: OPS, 'x-requested-with': 'mrp', 'content-type': 'application/json' },
    data: data === undefined ? undefined : JSON.stringify(data),
  });

test('signed out: 401', async () => {
  const ctx = await api();
  expect((await ctx.get('/api/ops/roles')).status()).toBe(401);
  await ctx.dispose();
});

test('a lead (not an admin) gets 403 through the Ops path', async ({ browser }) => {
  const lee = await pageAs(browser, P.lead);
  expect((await ops(lee, 'GET')).status()).toBe(403);
  expect((await ops(lee, 'PUT', { email: P.sam, role: 'marketing' })).status()).toBe(403);
  await lee.context().close();
});

test('an admin grants and removes a role, audited via Ops; can’t change their own', async ({ browser }) => {
  const alex = await pageAs(browser, P.owner);
  const list = await (await ops(alex, 'GET')).json();
  expect(list.roles.map((r) => r.id)).toEqual(['marketing', 'lead', 'admin']);
  const set = await ops(alex, 'PUT', { email: P.sam, role: 'marketing' });
  expect(set.status()).toBe(200);
  expect((await set.json()).people.find((p) => p.email === P.sam).role).toBe('marketing');
  const people = await (await alex.context().request.get('/api/admin/people')).json();
  const entry = people.audit.find((a) => a.action === 'person_updated' && a.target === P.sam);
  expect(JSON.parse(entry.detail).via).toBe('ops');
  expect((await ops(alex, 'PUT', { email: P.owner, role: 'lead' })).status()).toBeGreaterThanOrEqual(403);
  const off = await ops(alex, 'PUT', { email: P.sam, role: null });
  expect(off.status()).toBe(200);
  expect((await off.json()).people.some((p) => p.email === P.sam)).toBe(false);
  await alex.context().close();
});
