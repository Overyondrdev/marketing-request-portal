// Vertical and department (owner, 13 Dec 2026; public/js/shared/departments.js), in a real browser against staging, at
// 1280 and 375 px: the vertical is worked out and read-only ("Vertical: Inside Team", "From the staff directory") with
// "Not right? Let us know"; the department stays a selection from the same list, pre-filled; an admin approves a
// correction in People & routing, sees each person's vertical and department ("automatic" in grey), overrides one in
// the edit dialog, and the rules card shows what the rules give today. SHOTS_DIR=… saves 2x screenshots.
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { BASE, P, signInAs } from './helpers.mjs';
import { expectCleanLayout, LAYOUT_DEFAULTS } from './layout.mjs';

test.describe.configure({ mode: 'serial' });
const proxy = process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {};
const SHOTS = process.env.SHOTS_DIR || '';
const shot = async (page, name, fullPage = false) => SHOTS && page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage });
const H = { 'x-requested-with': 'mrp' };
const OPTS = { ignore: `${LAYOUT_DEFAULTS.ignore}, [role="note"][aria-label="Staging"]` };

async function pageAs(browser, email, width = 1280) {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: { width, height: width === 375 ? 780 : 900 },
    deviceScaleFactor: 2,
    ...proxy,
  });
  await signInAs(context, email);
  await context.request.patch('/api/me', { headers: H, data: { tour_done: true } });
  return context.newPage();
}
async function settle(page) {
  await expect(page.locator('main .page-loading')).toHaveCount(0);
}

for (const width of [1280, 375]) {
  test(`My account at ${width}px: vertical read-only, department pre-filled`, async ({ browser }) => {
    const olive = await pageAs(browser, P.olive, width);
    await olive.goto('/profile');
    await settle(olive);
    const v = olive.locator('[data-pf="vertical"]');
    await expect(v).toContainText('Vertical');
    await expect(v).toContainText('Inside Team');
    await expect(v).toContainText('From the staff directory');
    await expect(v.getByRole('button', { name: 'Not right? Let us know' })).toBeVisible();
    await expect(olive.getByLabel('Department')).toHaveValue('Operations');
    await expect(olive.locator('[data-pf="department"]')).toContainText('From the staff directory');
    await expectCleanLayout(olive, `profile at ${width}px`, OPTS);
    await shot(olive, `profile-${width}`, true);
    await v.getByRole('button', { name: 'Not right? Let us know' }).click();
    await expect(olive.locator('#v-new')).toBeFocused();
    await expectCleanLayout(olive, `vertical correction at ${width}px`, OPTS);
    await shot(olive, `profile-correction-${width}`);
    await olive.context().close();
  });
}

test('the brief’s “Your details” shows the vertical read-only and the department', async ({ browser }) => {
  // Cora hasn't confirmed her details yet (earlier specs confirm Sam's), so the box opens to confirm them.
  const sam = await pageAs(browser, P.cora);
  const { request } = await (await sam.context().request.post('/api/requests', { headers: H, data: { type_id: 'copywriting' } })).json();
  await sam.goto(`/requests/${request.ref}/edit`);
  await settle(sam);
  const card = sam.locator('[data-profile-card]');
  await expect(card).toBeVisible();
  await expect(card.locator('[data-pf="vertical"]')).toContainText('Commercial');
  await expect(card.locator('[data-pf="vertical"]')).toContainText('From the staff directory');
  await expect(card.getByLabel('Department')).toHaveValue('Sales');
  await shot(sam, 'brief-your-details-1280');
  await card.locator('[data-profile-confirm]').click();
  await expect(card.locator('.pc-sum')).toContainText('Vertical: Commercial');
  await sam.context().close();
});

test('an admin approves a vertical correction, overrides one, and sees the rules', async ({ browser }) => {
  const olive = await pageAs(browser, P.olive);
  const s = await olive
    .context()
    .request.post('/api/me/vertical-suggestion', { headers: H, data: { vertical: 'Special Events', note: 'Private events team' } });
  expect(s.status()).toBe(201);
  await olive.context().close();

  const owner = await pageAs(browser, P.owner);
  await owner.goto('/admin');
  await settle(owner);
  const panel = owner.locator('#verticals');
  await expect(panel).toContainText('Olive Operations');
  await expect(panel).toContainText('Special Events');
  await shot(owner, 'admin-vertical-corrections-1280');
  await panel.getByRole('button', { name: /Approve Special Events/ }).click();
  await expect(owner.getByText('Approved. Their requests now route by the new vertical.')).toBeVisible();
  // The people table: Vertical and Department columns.
  const row = owner.locator('tr[data-email="' + P.olive + '"]');
  await expect(row).toContainText('Special Events');
  await expect(row).toContainText('Operations');
  // The rules card.
  const rules = owner.locator('#rules');
  await expect(rules.getByRole('heading', { name: 'Vertical and department rules' })).toBeVisible();
  await expect(rules).toContainText('Inside Team');
  await rules.scrollIntoViewIfNeeded();
  await shot(owner, 'admin-rules-1280');
  // Override Kai's vertical in the edit dialog.
  await owner.locator(`tr[data-email="${P.kai}"] [data-edit]`).click();
  const dlg = owner.getByRole('dialog');
  await expect(dlg.getByLabel('Vertical')).toHaveValue('');
  await expect(dlg.getByLabel('Vertical').locator('option').first()).toHaveText(/Automatic/);
  await shot(owner, 'admin-edit-person-1280');
  await dlg.getByLabel('Vertical').selectOption('Commercial');
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(owner.locator(`tr[data-email="${P.kai}"]`)).toContainText('Commercial');
  const me = await (await owner.context().request.get('/api/admin/people')).json();
  expect(me.people.find((p) => p.email === P.kai)).toMatchObject({ vertical: 'Commercial', vertical_source: 'admin' });
  // Back to automatic, so the other specs see the fictional directory's values.
  await owner.context().request.put(`/api/admin/people/${encodeURIComponent(P.kai)}`, { headers: H, data: { vertical: '' } });
  await owner.context().request.put(`/api/admin/people/${encodeURIComponent(P.olive)}`, { headers: H, data: { vertical: '' } });
  await owner.context().close();
});
