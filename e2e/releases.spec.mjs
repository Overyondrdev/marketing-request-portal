// Media releases (README "Media releases"), clicked in a real browser on staging, as each role:
// - the requester can't submit a photo/video brief without a signed release (or "No identifiable people…"), then submits
//   with one; until an admin uploads the official forms the brief says to ask the Operations team;
// - the approver approves; the worker (assignee) can't start before the release is verified;
// - a marketing lead marks "Needs a different release", which goes back to the requester; they upload the right one;
// - the lead verifies, and the worker starts.
// At 1280 px, plus the brief's section, the request page and People & routing → Media release forms at 375 px with the
// layout check. Fictional people and sample PDFs only.
import { expect, test } from '@playwright/test';
import { P, pageAs, day } from './helpers.mjs';
import { expectCleanLayout, LAYOUT_DEFAULTS } from './layout.mjs';

test.describe.configure({ mode: 'serial' });
const H = { 'x-requested-with': 'mrp' };
const OPTS = {
  cards: `${LAYOUT_DEFAULTS.cards}, .rel-form, .rel-file, .rel-tpl`,
  ignore: `${LAYOUT_DEFAULTS.ignore}, [role="note"][aria-label="Staging"]`,
  overlays: `${LAYOUT_DEFAULTS.overlays}, .wiz-foot`,
};
const pdf = (name) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.4 fictional sample release: ${name}`) });

async function settle(page) {
  await expect(page.locator('main .page-loading')).toHaveCount(0);
  await page.waitForLoadState('networkidle').catch(() => {});
}
async function toStep(page, n, label) {
  await expect(page.locator('#step-h')).toBeVisible();
  const card = page.locator('[data-profile-card]');
  if (await card.count()) {
    const toggle = card.locator('[data-pc-toggle]');
    if ((await toggle.getAttribute('aria-expanded')) === 'true') await card.getByRole('button', { name: 'These are right' }).click();
  }
  await page.getByRole('button', { name: new RegExp(`^Step ${n}: ${label}`) }).click();
  await expect(page.getByRole('button', { name: `Step ${n}: ${label} (this step)` })).toHaveCount(1);
}

/** A photography draft for Sam with every other answer filled in. */
async function photoDraft(page, title) {
  const { request } = await (
    await page.context().request.post('/api/requests', { headers: H, data: { type_id: 'photography', title } })
  ).json();
  await page.context().request.patch(`/api/requests/${request.ref}`, {
    headers: H,
    data: {
      title,
      due_date: day(30),
      brief: {
        objective: 'Photos of a phone-free lesson for the website and the parent FAQ.',
        audience: ['Schools (K-12)'],
        region: ['United States'],
        photo_kind: 'onsite',
        location: 'A pilot school (fictional)',
        shoot_date: day(20),
        site_permission: 'yes',
      },
    },
  });
  return request.ref;
}

let ref = '';

test('requester: submit is blocked without a release, then goes through with one', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  ref = await photoDraft(page, 'E2E classroom photos');
  await page.goto(`/requests/${ref}/edit`);
  await settle(page);
  await toStep(page, 2, 'Details');
  const sec = page.locator('#media-release');
  await expect(sec).toContainText('Media release: needed');
  // No forms uploaded on a fresh staging: the brief says who to ask (the Operations team, never marketing).
  await expect(sec).toContainText('Ask the Operations team for the current media release form');
  // Submit from the summary: blocked, and the brief goes back to the section.
  await toStep(page, 6, 'Summary');
  await expect(page.locator('.rel-summary')).toContainText('Upload the signed media release');
  await page.locator('[data-submit]').click();
  await expect(page.locator('#e-media_release')).toBeVisible();
  await expect(page.locator('#e-media_release')).toContainText('Upload the signed media release');
  // Upload a signed release and confirm.
  await sec.locator('[data-rel-input]').setInputFiles(pdf('Teacher release.pdf'));
  await expect(sec.locator('.rel-file')).toContainText('Teacher release.pdf');
  await sec.getByLabel(/I confirm these are signed by everyone who appears/).check();
  await expect(sec).toContainText('Media release: uploaded – awaiting check');
  await toStep(page, 6, 'Summary');
  await page.locator('[data-submit]').click();
  await page.waitForURL(new RegExp(`/requests/${ref}/submitted`));
  await page.context().close();
});

test('approver approves; the worker can’t start before the release is verified', async ({ browser }) => {
  const mgr = await pageAs(browser, P.morgan);
  await mgr.goto(`/requests/${ref}`);
  await settle(mgr);
  await expect(mgr.locator('.rq-head')).toContainText('Media release: uploaded – awaiting check');
  // The approver may open the signed release.
  await expect(mgr.locator('.rq-release .rel-file')).toContainText('Teacher release.pdf');
  await mgr.locator('.rq-banner').getByRole('button', { name: 'Approve' }).click();
  await mgr.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(mgr.locator('.rq-head')).toContainText('In marketing queue');
  await mgr.context().close();
  // Assign it to Dana (the worker).
  const lee = await pageAs(browser, P.lead);
  await lee.context().request.post(`/api/requests/${ref}/actions/assign`, { headers: H, data: { assignee: P.dana } });
  await lee.context().close();

  const dana = await pageAs(browser, P.dana);
  await dana.goto(`/requests/${ref}`);
  await settle(dana);
  await expect(dana.locator('.rq-banner')).toContainText('Check the media release before work starts');
  await expect(dana.getByRole('button', { name: 'Start work' })).toHaveCount(0);
  // The Worker refuses it too.
  const st = await dana.context().request.post(`/api/requests/${ref}/actions/start`, { headers: H, data: { estimated_date: day(10) } });
  expect(st.status()).toBe(409);
  expect((await st.json()).code).toBe('release_not_verified');
  await dana.context().close();
});

test('lead: “Needs a different release” goes back to the requester, who adds the right one', async ({ browser }) => {
  const lee = await pageAs(browser, P.lead);
  await lee.goto(`/requests/${ref}`);
  await settle(lee);
  await lee.locator('[data-rel-decide="changes"]').click();
  await lee.getByRole('dialog').getByLabel('Note to the requester').fill('Students appear: we need a parent release for each.');
  await lee.getByRole('dialog').getByRole('button', { name: 'Send to the requester' }).click();
  await expect(lee.locator('.rq-head')).toContainText('Media release: needs a different release');
  await lee.context().close();

  const sam = await pageAs(browser, P.sam);
  await sam.goto(`/requests/${ref}`);
  await settle(sam);
  await expect(sam.locator('.rq-banner')).toContainText('A different media release is needed');
  await expect(sam.locator('.rq-banner')).toContainText('Students appear');
  await sam.locator('[data-rel-input]').setInputFiles(pdf('Parent releases.pdf'));
  await expect(sam.locator('.rq-head')).toContainText('Media release: uploaded – awaiting check');
  await sam.context().close();
});

test('lead verifies; the worker starts', async ({ browser }) => {
  const lee = await pageAs(browser, P.lead);
  await lee.goto(`/requests/${ref}`);
  await settle(lee);
  await lee.locator('[data-rel-decide="verified"]').click();
  await lee.getByRole('dialog').getByRole('button', { name: 'Mark verified' }).click();
  await expect(lee.locator('.rq-head')).toContainText('Media release: verified');
  await lee.context().close();

  const dana = await pageAs(browser, P.dana);
  await dana.goto(`/requests/${ref}`);
  await settle(dana);
  await dana.getByRole('button', { name: 'Start work' }).first().click();
  const dlg = dana.getByRole('dialog');
  await dlg.locator('input[type=date]').first().fill(day(10));
  await dlg.getByRole('button', { name: /Start/ }).click();
  await expect(dana.locator('.rq-head')).toContainText('In production');
  await dana.context().close();
});

test('“No identifiable people or private locations” needs a reason, then submits', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  const r = await photoDraft(page, 'E2E product shots');
  await page.goto(`/requests/${r}/edit`);
  await settle(page);
  await toStep(page, 2, 'Details');
  await page.getByLabel('No identifiable people or private locations').check();
  await page.getByLabel('Why is no release needed?').fill('Product only on a plain background.');
  await page.getByLabel('Why is no release needed?').press('Tab');
  await expect(page.locator('#media-release')).toContainText('Media release: no identifiable people');
  await toStep(page, 6, 'Summary');
  await page.locator('[data-submit]').click();
  await page.waitForURL(new RegExp(`/requests/${r}/submitted`));
  await page.context().close();
});

for (const width of [1280, 375]) {
  test(`layout at ${width}px: the brief’s section, the request page and Media release forms`, async ({ browser }) => {
    const page = await pageAs(browser, P.sam);
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    const r = await photoDraft(page, `E2E layout ${width}`);
    await page.goto(`/requests/${r}/edit`);
    await settle(page);
    await toStep(page, 2, 'Details');
    await page.locator('#media-release').scrollIntoViewIfNeeded();
    await expectCleanLayout(page, `brief media release at ${width}px`, OPTS);
    await page.goto(`/requests/${ref}`);
    await settle(page);
    await expectCleanLayout(page, `request page with a release at ${width}px`, OPTS);
    await page.context().close();
    const owner = await pageAs(browser, P.owner);
    await owner.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    await owner.goto('/admin/releases');
    await settle(owner);
    await expect(owner.getByRole('heading', { name: 'Operations contact for media releases' })).toBeVisible();
    await expectCleanLayout(owner, `Media release forms at ${width}px`, OPTS);
    await owner.context().close();
  });
}
