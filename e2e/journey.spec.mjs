// The main journey, through the real UI, one person at a time:
// requester briefs and submits → manager approves → marketing picks it up with an estimate and delivers →
// requester sees it in review, accepts it and sees it delivered. Emails land in the staging Outbox, not in anyone's inbox.
import { expect, test } from '@playwright/test';
import { day, KEY, P, pageAs } from './helpers.mjs';

test.describe.configure({ mode: 'serial' });

let ref = '';
const TITLE = `E2E email copy ${Date.now().toString(36)}`;

test('requester briefs and submits a copywriting request', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  await page.goto('/new');
  await page.getByRole('link', { name: /^Copywriting/ }).click();
  await expect(page).toHaveURL(/\/requests\/MR-\d+\/edit/);
  ref = page.url().match(/MR-\d+/)[0];

  // Goal.
  await page.getByLabel(/Give it a short name/).fill(TITLE);
  await page.getByLabel(/In your own words/).fill('Re-engage districts that asked for pricing last spring.');
  await page.locator('label.chip', { hasText: 'Schools (K-12)' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();

  // Details for copywriting.
  await page.locator('label.choice', { hasText: 'Email' }).first().click();
  await page.locator('label.choice', { hasText: 'Write it new' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();

  // Message (optional), Examples (none), then timing; the requester's manager approves (shown, not asked).
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#f-due_date').fill(day(30));
  await expect(page.locator('[data-approver-info]')).toContainText('Morgan Manager');

  // Then the summary and submit.
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('[data-submit]').click();
  await page.waitForURL(new RegExp(`/requests/${ref}/submitted$`));
  await expect.poll(() => statusOf(page)).toBe('pending_approval');
  await page.context().close();
});

test('manager approves it', async ({ browser }) => {
  const page = await pageAs(browser, P.morgan);
  await page.goto(`/requests/${ref}`);
  await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
  await page.locator('[data-act="approve"]').first().click();
  await confirmDialog(page);
  await expect.poll(() => statusOf(page)).toBe('approved');
  await page.context().close();
});

test('marketing picks it up with an estimate, then delivers', async ({ browser }) => {
  const page = await pageAs(browser, P.casey); // default assignee for copywriting on staging
  await page.goto(`/requests/${ref}`);
  await page.locator('[data-act="start"]').first().click();
  const dlg = page.getByRole('dialog');
  await dlg.locator('input[name="estimated_date"]').fill(day(20));
  await confirmDialog(page);
  await expect.poll(() => statusOf(page)).toBe('in_progress');

  await page.locator('[data-act="deliver"]').first().click();
  const send = page.getByRole('dialog');
  await send.locator('#dlg-files').setInputFiles({
    name: 'email-copy-v1.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Subject: Phone-free classrooms, one year on\n'),
  });
  await send.locator('textarea').first().fill('First draft is in the doc. Let me know what you think.');
  await confirmDialog(page);
  await expect.poll(() => statusOf(page)).toBe('in_review');
  await page.context().close();
});

test('requester sees it in review, accepts it and sees it delivered', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  await page.goto(`/requests/${ref}`);
  await expect(page.getByText('First draft is in the doc.').first()).toBeVisible();
  await page.locator('[data-act="accept"]').first().click();
  await confirmDialog(page);
  await expect.poll(() => statusOf(page)).toBe('completed');
  // What the requester sees: the tracker ends at "Done", and the request is listed as delivered.
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Progress' }).getByText('Done', { exact: true })).toBeVisible();
  await page.goto('/requests');
  await expect(page.getByRole('main').getByText(TITLE)).toBeVisible();
  await page.context().close();
});

test('emails went to the staging Outbox, not to anyone', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  // The approval email waits in the email queue for the summary window (README "Emails"); send what's waiting now.
  const flush = await page.context().request.post('/__staging/emails', { headers: { 'x-staging-key': KEY }, data: { action: 'flush' } });
  expect(flush.ok()).toBeTruthy();
  const res = await page.context().request.get(`/__staging/outbox.json?to=${encodeURIComponent(P.morgan)}`);
  expect(res.ok()).toBeTruthy();
  const { items } = await res.json();
  // On its own, or inside a summary when several were waiting for Morgan (README "Emails").
  expect(items.some((m) => m.subject.includes(ref) || m.text.includes(ref))).toBeTruthy();
  await page.goto('/__staging/outbox');
  await expect(page.getByRole('heading', { name: 'Outbox' })).toBeVisible();
  await page.context().close();
});

/** The request's status as the API reports it to this person (the UI wording differs by role). */
test('a /new/:type?title= link starts a draft with that title', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  await page.goto('/new/brand_assets?title=Logo%20with%20a%20crest');
  await expect(page).toHaveURL(/\/requests\/MR-\d+\/edit/);
  await expect(page.getByLabel(/Give it a short name/)).toHaveValue('Logo with a crest');
  await page.context().close();
});

async function statusOf(page) {
  const res = await page.context().request.get(`/api/requests/${ref}`);
  return res.ok() ? (await res.json()).request.status : `HTTP ${res.status()}`;
}

async function confirmDialog(page) {
  const dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await dlg.locator('button[type="submit"], button[value="ok"], [data-ok]').last().click();
  await expect(dlg).toBeHidden();
}
