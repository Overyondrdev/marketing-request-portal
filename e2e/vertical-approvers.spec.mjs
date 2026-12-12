// Approver by vertical (README "Approver by vertical"), in a real browser against staging: the owner names Cora
// (Commercial) and Ezra (Entertainment) in People & routing → Process; Jo's Hospitality brief says Cora approves it (Jo
// works in Commercial), and submitting sends it to Cora, who approves it; Sam's Education brief still goes to Morgan.
// The setting is cleared at the end, so the other specs see manager approval.
import { expect, test } from '@playwright/test';
import { BASE, P, day, pageAs, signInAs } from './helpers.mjs';

test.describe.configure({ mode: 'serial' });
const proxy = process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {};
const H = { 'x-requested-with': 'mrp' };
const settle = (page) => expect(page.locator('main .page-loading, main .spinner')).toHaveCount(0);
const DECK = (audience) => ({
  objective: 'Give general managers a short deck on phone-free spaces for guests and staff.',
  audience,
  purpose: 'sales',
  adapt_existing: 'no',
  file_format: 'PowerPoint',
});

/** A presentation draft from this page's person, with a full brief. */
async function draft(page, title, audience) {
  const r = page.context().request;
  const { request } = await (await r.post('/api/requests', { headers: H, data: { type_id: 'presentation' } })).json();
  const p = await r.patch(`/api/requests/${request.ref}`, { headers: H, data: { title, due_date: day(30), brief: DECK(audience) } });
  expect(p.status(), 'draft saved').toBe(200);
  return request.ref;
}
const submit = async (page, ref) => {
  const s = await page.context().request.post(`/api/requests/${ref}/actions/submit`, { headers: H, data: {} });
  expect(s.status(), 'submit').toBe(200);
  return (await s.json()).request;
};

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ baseURL: BASE, ...proxy });
  await signInAs(context, P.owner);
  await context.request.put('/api/admin/process', { headers: H, data: { vertical_approvers: {} } });
  await context.close();
});

test('the owner names a Commercial and an Entertainment approver in Process', async ({ browser }) => {
  const page = await pageAs(browser, P.owner);
  // Start from nobody named (another spec may have reset the demo, which names the demo's approvers).
  await page.context().request.put('/api/admin/process', { headers: H, data: { vertical_approvers: {} } });
  await page.goto('/admin/process');
  await settle(page);
  await expect(page.getByRole('heading', { name: 'Approver by vertical' })).toBeVisible();
  const box = page.locator('.vertical-approvers');
  await box.locator('#pv-commercial').fill(P.cora);
  await box.locator('[data-add-vertical="Commercial"] button[type="submit"]').click();
  await expect(box.locator('.vertical-approver', { hasText: 'Commercial' }).locator('.person-chip')).toContainText('Cora Commercial');
  await box.locator('#pv-entertainment').fill(P.ezra);
  await box.locator('[data-add-vertical="Entertainment"] button[type="submit"]').click();
  await expect(box.locator('.vertical-approver', { hasText: 'Entertainment' }).locator('.person-chip')).toContainText('Ezra Entertainment');
  // Education keeps the manager: still empty.
  await expect(box.locator('#pv-education')).toBeVisible();
  await page.context().close();
});

test('a Commercial brief says the vertical approver approves; submitting sends it to them, and they approve', async ({ browser }) => {
  const jo = await pageAs(browser, P.jo);
  // Jo's details from the directory (Commercial), confirmed once, as on a first brief.
  await jo.context().request.patch('/api/me', { headers: H, data: { profile_confirmed: true } });
  const ref = await draft(jo, 'E2E vertical: hotel deck', ['Hospitality']);
  await jo.goto(`/requests/${ref}/edit`);
  await settle(jo);
  // A complete draft opens on the summary: it names the vertical approver. The Timing step says why.
  await expect(jo.getByText('Cora Commercial approves it (they get an email)')).toBeVisible();
  await jo
    .getByRole('button', { name: /Timing/ })
    .first()
    .click();
  await expect(jo.getByText('When do you need this by?')).toBeVisible();
  const info = jo.locator('[data-approver-vertical="Commercial"]');
  await expect(info).toContainText('Cora Commercial approves Commercial requests');
  await expect(jo.locator('#f-approver_email')).toHaveCount(0);
  const r = await submit(jo, ref);
  expect(r).toMatchObject({ status: 'pending_approval', approver_email: P.cora });
  await jo.context().close();

  const cora = await pageAs(browser, P.cora);
  await cora.goto(`/requests/${ref}`);
  await settle(cora);
  await cora.locator('[data-act="approve"]').first().click();
  await cora.getByRole('dialog').locator('button[type="submit"], [data-ok]').last().click();
  await expect.poll(async () => (await (await cora.context().request.get(`/api/requests/${ref}`)).json()).request.status).toBe('approved');
  await cora.context().close();
});

test('Entertainment goes to its approver; an Education brief still goes to the manager', async ({ browser }) => {
  const sam = await pageAs(browser, P.sam);
  expect((await submit(sam, await draft(sam, 'E2E vertical: TV deck', ['Productions (film & TV)']))).approver_email).toBe(P.ezra);
  expect((await submit(sam, await draft(sam, 'E2E vertical: district deck', ['Schools (K-12)']))).approver_email).toBe(P.morgan);
  await sam.context().close();
});
