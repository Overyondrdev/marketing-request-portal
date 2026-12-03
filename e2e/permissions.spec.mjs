// Who can see what. The Worker enforces every rule; the UI only hides. Each check looks at both.
import { expect, test } from '@playwright/test';
import { api, day, P, pageAs } from './helpers.mjs';

const H = { 'x-requested-with': 'mrp' };

test('a requester cannot see someone else’s request', async ({ browser }) => {
  // Jo (another requester) submits a request.
  const jo = await pageAs(browser, P.jo);
  const r = jo.context().request;
  const { request } = await (await r.post('/api/requests', { headers: H, data: { type_id: 'copywriting' } })).json();
  await r.patch(`/api/requests/${request.ref}`, {
    headers: H,
    data: {
      title: 'Jo’s private request',
      due_date: day(30),
      brief: {
        objective: 'Only Jo, Jo’s manager and marketing should see this.',
        audience: ['Workplaces'],
        copy_for: 'email',
        scope: 'new',
      },
    },
  });
  expect((await r.post(`/api/requests/${request.ref}/actions/submit`, { headers: H, data: {} })).ok()).toBeTruthy();
  await jo.context().close();

  // Sam can't open it, find it in the list, or read it through the API.
  const sam = await pageAs(browser, P.sam);
  await sam.goto(`/requests/${request.ref}`);
  await expect(sam.getByText('We couldn’t find that request')).toBeVisible();
  expect((await sam.context().request.get(`/api/requests/${request.ref}`)).status()).toBe(404);
  const list = await (await sam.context().request.get('/api/requests?scope=all')).json();
  expect(JSON.stringify(list)).not.toContain(request.ref);
  await sam.context().close();

  // Jo's manager (the approver) can.
  const morgan = await pageAs(browser, P.morgan);
  expect((await morgan.context().request.get(`/api/requests/${request.ref}`)).status()).toBe(200);
  await morgan.context().close();
});

test('only leads and admins can open People & routing', async ({ browser }) => {
  const sam = await pageAs(browser, P.sam);
  await sam.goto('/admin');
  await expect(sam.getByText('Admins only')).toBeVisible();
  await expect(sam.getByRole('link', { name: 'People & routing' })).toHaveCount(0);
  expect((await sam.context().request.get('/api/admin/people')).status()).toBe(403);
  expect(
    (await sam.context().request.put(`/api/admin/people/${encodeURIComponent(P.sam)}`, { headers: H, data: { role: 'admin' } })).status(),
  ).toBe(403);
  await sam.context().close();

  const admin = await pageAs(browser, P.owner);
  await admin.goto('/admin');
  await expect(admin.getByRole('heading', { name: 'People & routing' }).first()).toBeVisible();
  expect((await admin.context().request.get('/api/admin/people')).status()).toBe(200);
  await admin.context().close();
});

test('signed out: pages go to the Yondr sign-in, the API answers 401, staging tools need a key', async () => {
  const anon = await api();
  const page = await anon.get('/', { maxRedirects: 0 });
  expect(page.status()).toBe(302);
  expect(page.headers().location).toMatch(/^https:\/\/auth\.overyondrdev\.com\/login\?return=/);
  expect((await anon.get('/api/me')).status()).toBe(401);
  expect((await anon.post('/__staging/reset')).status()).toBe(403);
  expect((await anon.post('/__staging/test-login', { data: { as: P.owner } })).status()).toBe(403);
  await anon.dispose();
});

test('a staging test sign-in is refused by the live portal', async ({ browser }) => {
  const context = (await pageAs(browser, P.owner)).context();
  const cookie = (await context.cookies()).find((c) => c.name === 'yondr_test_session');
  expect(cookie, 'test session cookie').toBeTruthy();
  const live = await api();
  for (const name of ['yondr_test_session', 'yondr_session']) {
    const res = await live.get('https://requests.overyondrdev.com/api/me', { headers: { cookie: `${name}=${cookie.value}` } });
    expect(res.status(), `live portal with the test token as ${name}`).toBe(401);
  }
  await live.dispose();
  await context.close();
});
