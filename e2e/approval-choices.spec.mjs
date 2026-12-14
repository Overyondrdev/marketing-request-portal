// Approval choices (README "No approval needed", "Second approval", "Approvals go straight to work") against staging:
// the owner sees the new controls; Kai, marked "No approval needed", goes straight to the queue; Sam (in a vertical
// with a second approver) is approved by Morgan, then by Ezra, whose approvals skip final review. Everything is put
// back at the end, so the other specs see one-step manager approval.
import { expect, test } from '@playwright/test';
import { BASE, P, day, pageAs, signInAs } from './helpers.mjs';

test.describe.configure({ mode: 'serial' });
const proxy = process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {};
const H = { 'x-requested-with': 'mrp' };
const settle = (page) => expect(page.locator('main .page-loading, main .spinner')).toHaveCount(0);
const BRIEF = {
  objective: 'A one-page flyer for a private event at a venue.',
  audience: ['Investors'],
  purpose: 'sales',
  adapt_existing: 'no',
  file_format: 'PowerPoint',
};

async function owner(browser) {
  const context = await browser.newContext({ baseURL: BASE, ...proxy });
  await signInAs(context, P.owner);
  return context;
}
async function draft(page, title) {
  const r = page.context().request;
  const { request } = await (await r.post('/api/requests', { headers: H, data: { type_id: 'presentation' } })).json();
  const p = await r.patch(`/api/requests/${request.ref}`, { headers: H, data: { title, due_date: day(30), brief: BRIEF } });
  expect(p.status(), 'draft saved').toBe(200);
  return request.ref;
}
const act = async (page, ref, action, data = {}) => {
  const res = await page.context().request.post(`/api/requests/${ref}/actions/${action}`, { headers: H, data });
  expect(res.status(), action).toBe(200);
  return (await res.json()).request;
};

async function reset(browser) {
  const c = await owner(browser);
  await c.request.put('/api/admin/process', { headers: H, data: { second_approvers: {}, final_reviewers: [] } });
  await c.request.put(`/api/admin/people/${P.kai}`, { headers: H, data: { no_approval: false } });
  await c.request.put(`/api/admin/people/${P.ezra}`, { headers: H, data: { skip_final_review: false } });
  await c.request.put(`/api/admin/people/${P.sam}`, { headers: H, data: { vertical: '' } });
  await c.close();
}
test.afterAll(async ({ browser }) => reset(browser));

test('the owner sees the new controls in Process and in the person dialog', async ({ browser }) => {
  await reset(browser);
  const page = await pageAs(browser, P.owner);
  await page.goto('/admin/process');
  await settle(page);
  await expect(page.getByText('Second approver by vertical', { exact: true })).toBeVisible();
  await expect(page.locator('.vertical-people #pv-second-approvers-special-events')).toBeVisible();
  await page.goto('/admin');
  await settle(page);
  await page.locator(`tr[data-email="${P.kai}"] [data-edit]`).click();
  await expect(page.getByRole('switch', { name: 'No approval needed' })).toBeVisible();
  await expect(page.getByRole('switch', { name: /Approvals go straight to work/ })).toBeVisible();
  await page.context().close();
});

test('“No approval needed”: Kai’s request goes straight to the marketing queue', async ({ browser }) => {
  const c = await owner(browser);
  expect((await c.request.put(`/api/admin/people/${P.kai}`, { headers: H, data: { no_approval: true } })).status()).toBe(200);
  await c.close();
  const kai = await pageAs(browser, P.kai);
  await kai.context().request.patch('/api/me', { headers: H, data: { profile_confirmed: true } });
  const ref = await draft(kai, 'E2E no approval: flyer');
  expect((await act(kai, ref, 'submit')).status).toBe('approved');
  await kai.context().close();
});

test('second approval: Morgan approves, then Ezra; Ezra’s approval skips final review', async ({ browser }) => {
  const c = await owner(browser);
  for (const [path, data] of [
    ['/api/admin/process', { second_approvers: { 'Special Events': P.ezra }, final_reviewers: [P.riley] }],
    [`/api/admin/people/${P.sam}`, { vertical: 'Special Events' }],
    [`/api/admin/people/${P.ezra}`, { skip_final_review: true }],
  ])
    expect((await c.request.put(path, { headers: H, data })).status(), path).toBe(200);
  await c.close();

  const sam = await pageAs(browser, P.sam);
  await sam.context().request.patch('/api/me', { headers: H, data: { profile_confirmed: true } });
  const ref = await draft(sam, 'E2E second approval: event flyer');
  const sub = await act(sam, ref, 'submit');
  expect(sub).toMatchObject({ status: 'pending_approval', approver_email: P.morgan, second_approver_email: P.ezra });

  // Morgan approves in the browser: the dialog says it goes to Ezra next.
  const morgan = await pageAs(browser, P.morgan);
  await morgan.goto(`/requests/${ref}`);
  await settle(morgan);
  await morgan.locator('[data-act="approve"]').first().click();
  const dlg = morgan.getByRole('dialog');
  await expect(dlg).toContainText('Ezra Entertainment for a second approval');
  await dlg.getByRole('button', { name: 'Approve' }).click();
  await expect
    .poll(async () => (await (await morgan.context().request.get(`/api/requests/${ref}`)).json()).request.approver_email)
    .toBe(P.ezra);
  await morgan.context().close();

  const ezra = await pageAs(browser, P.ezra);
  const mid = await (await ezra.context().request.get(`/api/requests/${ref}`)).json();
  expect(mid.request).toMatchObject({ status: 'pending_approval', approver_email: P.ezra, first_approved_by: P.morgan });
  expect((await act(ezra, ref, 'approve')).status).toBe('approved');
  await ezra.context().close();
  await sam.context().close();
});
