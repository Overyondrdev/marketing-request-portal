// Final review, the daily veto (README "Final review"), in a real browser against staging, at 1280 and 375 px:
// the owner names a final reviewer in Process; a manager approves → "Approved · in final review" with the calm note for
// the requester; the daily email in the Outbox with Open and Veto links; the Veto link opens the dialog (a reason is
// required); the vetoed state for the requester; Approve now from the reviewer's queue; the window closing approves the
// rest. Staging has no cron: /__staging/final-review (CI key) runs the email and the close. SHOTS_DIR=… saves 2x
// screenshots. Final review is switched off again at the end, so the other specs see today's flow.
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { BASE, KEY, P, day, signInAs, noTour } from './helpers.mjs';
import { expectCleanLayout, LAYOUT_DEFAULTS } from './layout.mjs';

test.describe.configure({ mode: 'serial' });
const proxy = process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {};
const SHOTS = process.env.SHOTS_DIR || '';
const shot = async (page, name) => SHOTS && page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: false });
const H = { 'x-requested-with': 'mrp' };
const OPTS = { ignore: `${LAYOUT_DEFAULTS.ignore}, [role="note"][aria-label="Staging"]` };
const BRIEF = {
  objective: 'Help sales win districts in the spring with a short, clear deck.',
  audience: ['Schools (K-12)'],
  purpose: 'sales',
  adapt_existing: 'no',
  file_format: 'PowerPoint',
};

/** A page signed in as this person, at this width, 2x. */
async function pageAs(browser, email, width = 1280) {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: { width, height: width === 375 ? 780 : 900 },
    deviceScaleFactor: 2,
    ...proxy,
  });
  await signInAs(context, email);
  await context.request.patch('/api/me', { headers: H, data: { tour_done: true } });
  // The feedback widget isn't part of this test.
  await context.route('https://feedback.overyondrdev.com/**', (r) => r.abort());
  await noTour(context);
  return context.newPage();
}
const settle = (page) => expect(page.locator('main .page-loading, main .spinner')).toHaveCount(0);
const ci = (page, path, data) => page.context().request.post(path, { headers: { 'x-staging-key': KEY }, data });

/** Sam's presentation request, submitted (approver: Morgan). */
async function submitted(page, title) {
  const r = page.context().request;
  const { request } = await (await r.post('/api/requests', { headers: H, data: { type_id: 'presentation' } })).json();
  await r.patch(`/api/requests/${request.ref}`, { headers: H, data: { title, due_date: day(30), brief: BRIEF } });
  const s = await r.post(`/api/requests/${request.ref}/actions/submit`, { headers: H, data: {} });
  expect(s.status(), 'submit').toBe(200);
  return request.ref;
}
const statusOf = async (page, ref) => (await (await page.context().request.get(`/api/requests/${ref}`)).json()).request.status;

let refs = {};

test('the owner names a final reviewer in People & routing → Process', async ({ browser }) => {
  const page = await pageAs(browser, P.owner);
  await page.goto('/admin/process');
  await expect(page.getByRole('heading', { name: 'Final review (daily veto)' })).toBeVisible();
  await expect(page.getByText('Nobody yet: final review is off.')).toBeVisible();
  // The default time zone and times.
  await expect(page.locator('[data-key="final_review_timezone"]')).toHaveValue('America/New_York');
  await expect(page.locator('[data-key="final_review_send_hour"] option:checked')).toHaveText('5:00 pm');
  await expect(page.locator('[data-key="final_review_close_hour"] option:checked')).toHaveText('9:00 am');
  // Riley, from the directory picker (typed address works the same).
  await page.locator('#pp-final_reviewers').fill(P.riley);
  await page.locator('[data-add-person="final_reviewers"] button[type="submit"]').click();
  await expect(page.locator('[data-add-person="final_reviewers"]').locator('xpath=..').locator('.person-chip')).toContainText(
    'Riley Director',
  );
  await page.locator('.process-group', { hasText: 'Final review' }).scrollIntoViewIfNeeded();
  await shot(page, '14-settings-desktop');
  await page.context().close();
});

test('a manager approves: the request is in final review, and the requester sees a calm note', async ({ browser }) => {
  const sam = await pageAs(browser, P.sam);
  refs.veto = await submitted(sam, 'E2E final review: spring deck');
  refs.now = await submitted(sam, 'E2E final review: partner deck');
  refs.window = await submitted(sam, 'E2E final review: summer deck');

  const morgan = await pageAs(browser, P.morgan);
  await morgan.goto(`/requests/${refs.veto}`);
  await morgan.locator('[data-act="approve"]').first().click();
  const dlg = morgan.getByRole('dialog');
  await expect(dlg).toContainText('It goes to final review');
  await dlg.getByRole('button', { name: 'Approve' }).click();
  await expect.poll(() => statusOf(morgan, refs.veto)).toBe('final_review');
  for (const ref of [refs.now, refs.window])
    expect((await morgan.context().request.post(`/api/requests/${ref}/actions/approve`, { headers: H, data: {} })).status()).toBe(200);
  await morgan.context().close();

  for (const width of [1280, 375]) {
    const page = width === 1280 ? sam : await pageAs(browser, P.sam, 375);
    await page.goto(`/requests/${refs.veto}`);
    await settle(page);
    await expect(page.locator('.rq-badges')).toContainText('Approved · in final review');
    await expect(page.locator('.trk-note')).toContainText(/Approved by your manager\. Final review closes 9:00 am E[SD]T/);
    await expectCleanLayout(page, `request in final review at ${width}px`, OPTS);
    await shot(page, `14-in-final-review-${width === 375 ? '375' : 'desktop'}`);
    await page.context().close();
  }
});

test('the daily email lists them, with Open and Veto links (staging Outbox)', async ({ browser }) => {
  const riley = await pageAs(browser, P.riley);
  const res = await ci(riley, '/__staging/final-review', { action: 'digest' });
  expect(res.status()).toBe(200);
  expect((await res.json()).sent).toBeGreaterThanOrEqual(1);
  const box = await (await riley.context().request.get(`/__staging/outbox.json?to=${encodeURIComponent(P.riley)}`)).json();
  const mail = (box.items || box.messages || box).find((m) => m.kind === 'final_review_digest');
  expect(mail.subject).toMatch(
    /^3 marketing requests approved (today|by managers): veto by 9:00 am (tomorrow|Monday|Tuesday|Wednesday|Thursday|Friday)$/,
  );
  expect(mail.text).toContain(`/requests/${refs.veto}?veto=1`);
  expect(mail.text).toContain('Morgan Manager');
  await riley.goto(`/__staging/outbox/${mail.id}`);
  await expect(riley.getByText('E2E final review: spring deck')).toBeVisible();
  await shot(riley, '14-email-desktop');
  await riley.context().close();
  const narrow = await pageAs(browser, P.riley, 375);
  await narrow.goto(`/__staging/outbox/${mail.id}`);
  await shot(narrow, '14-email-375');
  await narrow.context().close();
});

test('the reviewer’s queue: Approvals → In final review, and Approve now', async ({ browser }) => {
  for (const width of [375, 1280]) {
    const page = await pageAs(browser, P.riley, width);
    await page.goto('/approvals?view=final');
    await settle(page);
    await expect(page.getByRole('button', { name: /In final review/ })).toHaveAttribute('aria-pressed', 'true');
    const card = page.locator(`article.approval[data-ref="${refs.now}"]`);
    await expect(card).toContainText('Morgan Manager');
    await expect(card).toContainText(/Final review closes/);
    await expectCleanLayout(page, `final review queue at ${width}px`, OPTS);
    await shot(page, `14-queue-${width === 375 ? '375' : 'desktop'}`);
    if (width === 1280) {
      await card.locator('[data-approve-now]').click();
      await page.getByRole('dialog').getByRole('button', { name: 'Approve now' }).click();
      await expect(card).toHaveCount(0);
      expect(await statusOf(page, refs.now)).toBe('approved');
    }
    await page.context().close();
  }
});

test('the Veto link opens the dialog; a reason is required; the requester sees the vetoed state', async ({ browser }) => {
  for (const width of [375, 1280]) {
    const page = await pageAs(browser, P.riley, width);
    await page.goto(`/requests/${refs.veto}?veto=1`);
    const dlg = page.getByRole('dialog');
    await expect(dlg.getByRole('heading', { name: 'Veto this request?' })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/requests/${refs.veto}$`)); // reloading doesn't reopen it
    await expect(dlg).toContainText(/Final review closes 9:00 am/);
    await shot(page, `14-veto-dialog-${width === 375 ? '375' : 'desktop'}`);
    if (width === 375) {
      await dlg.getByRole('button', { name: 'Cancel' }).click();
      expect(await statusOf(page, refs.veto)).toBe('final_review'); // opening the link changed nothing
      await page.context().close();
      continue;
    }
    // A reason is required (the field is required; the Worker refuses an empty one too).
    await dlg.getByRole('button', { name: 'Veto' }).click();
    await expect(dlg).toBeVisible();
    expect((await page.context().request.post(`/api/requests/${refs.veto}/actions/veto`, { headers: H, data: {} })).status()).toBe(400);
    await dlg.locator('textarea[name="note"]').fill('We already have a spring deck in the Asset Library. Use that one.');
    await dlg.getByRole('button', { name: 'Veto' }).click();
    await expect.poll(() => statusOf(page, refs.veto)).toBe('vetoed');
    await page.context().close();
  }

  for (const width of [1280, 375]) {
    const sam = await pageAs(browser, P.sam, width);
    await sam.goto(`/requests/${refs.veto}`);
    await settle(sam);
    const banner = sam.getByRole('region', { name: 'Your next step' });
    await expect(banner).toContainText('Vetoed in final review');
    await expect(banner).toContainText('We already have a spring deck in the Asset Library');
    await expect(sam.locator('.rq-badges')).toContainText('Vetoed');
    await expect(banner.locator('[data-act="resubmit"]')).toBeVisible();
    await expectCleanLayout(sam, `vetoed request at ${width}px`, OPTS);
    await shot(sam, `14-vetoed-${width === 375 ? '375' : 'desktop'}`);
    await sam.context().close();
  }
  // The manager sees why, too.
  const morgan = await pageAs(browser, P.morgan);
  await morgan.goto(`/requests/${refs.veto}`);
  await expect(morgan.getByRole('region', { name: 'Your next step' })).toContainText('We already have a spring deck');
  await morgan.context().close();
});

test('the requester resubmits a vetoed request: it goes back to the manager', async ({ browser }) => {
  const sam = await pageAs(browser, P.sam);
  expect((await sam.context().request.post(`/api/requests/${refs.veto}/actions/resubmit`, { headers: H, data: {} })).status()).toBe(200);
  expect(await statusOf(sam, refs.veto)).toBe('pending_approval');
  await sam.context().close();
});

test('when the window closes, what wasn’t vetoed is approved and goes to marketing; no veto after it', async ({ browser }) => {
  const riley = await pageAs(browser, P.riley);
  const res = await ci(riley, '/__staging/final-review', { action: 'close' });
  expect((await res.json()).closed).toBeGreaterThanOrEqual(1);
  expect(await statusOf(riley, refs.window)).toBe('approved');
  const late = await riley.context().request.post(`/api/requests/${refs.window}/actions/veto`, { headers: H, data: { note: 'Late' } });
  expect(late.status()).toBe(409);
  await riley.context().close();
});

test('settings at 375 px, then final review off again', async ({ browser }) => {
  const page = await pageAs(browser, P.owner, 375);
  await page.goto('/admin/process');
  await expect(page.locator('[data-add-person="final_reviewers"]').locator('xpath=..').locator('.person-chip')).toContainText(
    'Riley Director',
  );
  await page.locator('.process-group', { hasText: 'Final review' }).scrollIntoViewIfNeeded();
  await expectCleanLayout(page, 'process settings at 375px', OPTS);
  await shot(page, '14-settings-375');
  await page.locator('[data-remove-person]').click();
  await expect(page.getByText('Nobody yet: final review is off.')).toBeVisible();
  await page.context().close();
});

test.afterAll(async ({ browser }) => {
  // Whatever happened above: final review off, so the other specs see today's flow.
  const context = await browser.newContext({ baseURL: BASE, ...proxy });
  await signInAs(context, P.owner);
  await context.request.put('/api/admin/process', { headers: H, data: { final_reviewers: [] } });
  await context.close();
});
