// The platform's email rule (README "Emails"), in a real browser against staging: an approval request is emailed at
// once; an @mention from the comment box waits, then is emailed with who wrote it, why, the Email settings link and a
// one-click List-Unsubscribe; three mentions become one email; Settings → Email settings (asks locked on) saves the
// choices, at 1280 and 375 px; the daily roundup lists what wasn't emailed. Staging writes email to the Outbox; the
// 5-minute cron sends the queue there, and /__staging/emails (CI key) sends it now. SHOTS_DIR=… saves screenshots.
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { KEY, P, day, pageAs } from './helpers.mjs';
import { expectCleanLayout, LAYOUT_DEFAULTS } from './layout.mjs';

test.describe.configure({ mode: 'serial' });
const SHOTS = process.env.SHOTS_DIR || '';
const shot = async (page, name) => SHOTS && page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
const H = { 'x-requested-with': 'mrp' };
const OPTS = { ignore: `${LAYOUT_DEFAULTS.ignore}, [role="note"][aria-label="Staging"]` };
const state = { ref: '' };

const ci = (page, data) => page.context().request.post('/__staging/emails', { headers: { 'x-staging-key': KEY }, data });
const outbox = async (page, email) =>
  (await (await page.context().request.get(`/__staging/outbox.json?to=${encodeURIComponent(email)}`)).json()).items;
const settle = (page) => expect(page.locator('main .page-loading, main .spinner')).toHaveCount(0);

test('an @mention from the comment box is emailed, with who wrote it and a Reply link', async ({ browser }) => {
  const sam = await pageAs(browser, P.sam);
  const r = sam.context().request;
  const { request } = await (await r.post('/api/requests', { headers: H, data: { type_id: 'copywriting' } })).json();
  await r.patch(`/api/requests/${request.ref}`, {
    headers: H,
    data: {
      title: 'E2E mention email',
      due_date: day(20),
      brief: { objective: 'Invite district leaders to the webinar.', audience: ['Schools (K-12)'], copy_for: 'email', scope: 'new' },
    },
  });
  expect((await r.post(`/api/requests/${request.ref}/actions/submit`, { headers: H, data: {} })).ok()).toBeTruthy();
  state.ref = request.ref;
  // Asked to act: the approval email went at once (no queue run needed), and only opens Settings to unsubscribe.
  await expect
    .poll(async () => (await outbox(sam, P.morgan)).filter((m) => m.kind === 'approval_requested' && m.subject.includes(state.ref)).length)
    .toBe(1);
  const ask = (await outbox(sam, P.morgan)).find((m) => m.kind === 'approval_requested' && m.subject.includes(state.ref));
  expect(ask.text).toContain('You’re getting this because Sam Requester asked you to approve it.');
  expect(JSON.parse(ask.headers)).toEqual({ 'List-Unsubscribe': '<https://staging-requests.overyondrdev.com/profile#email>' });

  await sam.goto(`/requests/${state.ref}`);
  await settle(sam);
  await sam.getByLabel('Mention someone').selectOption({ label: 'Dana Designer' });
  await expect(sam.locator('#composer-text')).toHaveValue('@Dana Designer ');
  await sam.locator('#composer-text').pressSequentially('could you take a first look at the subject lines?');
  await sam.locator('[data-composer] [type=submit]').click();
  await expect(sam.locator('.msg .mention', { hasText: '@Dana Designer' })).toBeVisible();
  await shot(sam, 'mention-in-conversation');

  // Waiting in the queue (the 10-minute wait), then sent to the Outbox.
  expect((await outbox(sam, P.dana)).filter((m) => m.kind === 'mention')).toHaveLength(0);
  const res = await ci(sam, { action: 'flush' });
  expect((await res.json()).emails).toBeGreaterThanOrEqual(1);
  const mail = (await outbox(sam, P.dana)).find((m) => m.kind === 'mention');
  expect(mail.subject).toBe(`Sam Requester mentioned you: E2E mention email (${state.ref})`);
  expect(mail.reply_to).toBe(P.sam);
  expect(mail.text).toContain('Sam Requester:');
  expect(mail.text).toContain('could you take a first look at the subject lines?');
  expect(mail.text).toMatch(new RegExp(`Reply: https://staging-requests\\.overyondrdev\\.com/requests/${state.ref}#c-\\d+`));
  expect(mail.text).toContain('You’re getting this because Sam Requester mentioned you.');
  expect(mail.text).toContain('Email settings: https://staging-requests.overyondrdev.com/profile#email');
  const headers = JSON.parse(mail.headers);
  expect(headers['List-Unsubscribe']).toMatch(/^<https:\/\/staging-requests\.overyondrdev\.com\/api\/email\/unsubscribe\?.*k=mentions/);
  expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  // Morgan (the approver) got the plain comment in the bell, by no email.
  expect((await outbox(sam, P.morgan)).filter((m) => m.kind === 'comment')).toHaveLength(0);
  await sam.goto(`/__staging/outbox/${mail.id}`);
  await expect(sam.getByText('Sam Requester', { exact: true })).toBeVisible();
  await shot(sam, 'email-mention');
  await sam.context().close();
});

test('three mentions close together become one email listing them', async ({ browser }) => {
  const sam = await pageAs(browser, P.sam);
  const r = sam.context().request;
  for (const n of [1, 2, 3])
    expect(
      (await r.post(`/api/requests/${state.ref}/comments`, { headers: H, data: { body: `@Casey Copy note ${n} on the headline.` } })).ok(),
    ).toBeTruthy();
  const res = await (await ci(sam, { action: 'flush' })).json();
  expect(res.summaries).toBeGreaterThanOrEqual(1);
  const mails = (await outbox(sam, P.casey)).filter((m) => m.kind === 'mention_bundle' || m.kind === 'mention');
  expect(mails).toHaveLength(1);
  expect(mails[0].kind).toBe('mention_bundle');
  expect(mails[0].subject).toBe('3 mentions for you: E2E mention email');
  for (const n of [1, 2, 3]) expect(mails[0].text).toContain(`note ${n} on the headline`);
  await sam.goto(`/__staging/outbox/${mails[0].id}`);
  await expect(sam.getByText('3 mentions for you: E2E mention email')).toBeVisible();
  await shot(sam, 'email-summary');
  await sam.context().close();
});

test('Your profile → Email settings (the old /settings#email opens it): three choices, roundup fields only when needed, saved (1280 and 375 px)', async ({
  browser,
}) => {
  for (const width of [1280, 375]) {
    const casey = await pageAs(browser, P.casey, { viewport: { width, height: 900 } });
    await casey.goto('/settings#email');
    await settle(casey);
    await expect(casey).toHaveURL(/\/profile#email$/);
    await expect(casey.getByRole('heading', { level: 1, name: 'Your profile' })).toBeVisible();
    await expect(casey.getByRole('heading', { name: 'Email settings' })).toBeVisible();
    const asks = casey.getByLabel('Asked to act');
    const mentions = casey.getByLabel('Mentioned');
    const other = casey.getByLabel('Everything else');
    const time = casey.getByLabel('Roundup time (Eastern)');
    if (width === 1280) {
      // The rule's defaults.
      await expect(asks).toHaveValue('now');
      await expect(mentions).toHaveValue('now');
      await expect(other).toHaveValue('off');
      await expect(casey.getByText('Never off: work would stall without these.')).toBeVisible();
      await expect(asks.locator('option')).toHaveText(['Email right away', 'Email twice a day']);
      await expect(time).toBeHidden();
      await other.selectOption('weekly');
      await expect(time).toBeVisible();
      await expect(casey.getByLabel('Weekly on')).toBeVisible();
      await other.selectOption('daily');
      await expect(casey.getByLabel('Weekly on')).toBeHidden();
      await time.selectOption({ label: '8:00 am' });
      await mentions.selectOption('hourly');
      await expect(casey.getByText('At most one email an hour')).toBeVisible();
      await casey.getByRole('button', { name: 'Save email settings' }).click();
      await expect(casey.getByText('Email settings saved.')).toBeVisible();
      // The bell's switches stay on Settings.
      await casey.goto('/settings');
      await settle(casey);
      await casey.getByRole('switch', { name: 'Progress and decisions' }).uncheck({ force: true });
      await casey.getByRole('button', { name: 'Save settings' }).click();
      await expect(casey.getByText('Settings saved.')).toBeVisible();
      const me = (await (await casey.context().request.get('/api/me')).json()).me;
      expect(me.email_prefs).toMatchObject({
        asks_mode: 'now',
        mentions_mode: 'hourly',
        other_mode: 'daily',
        roundup_hour: 8,
        mutes: ['progress'],
      });
      await casey.goto('/profile#email');
      await settle(casey);
    }
    await expect(other).toHaveValue('daily');
    await expect(time).toBeVisible();
    await expectCleanLayout(casey, `profile email settings at ${width}px`, OPTS);
    await shot(casey, `settings-email-${width}`);
    await casey.context().close();
  }
  // Back to the defaults for the other tests.
  const casey = await pageAs(browser, P.casey);
  await casey.context().request.patch('/api/me', {
    headers: H,
    data: { email_prefs: { mentions_mode: 'now', other_mode: 'off', roundup_hour: 9, mutes: [] } },
  });
  await casey.context().close();
});

test('the daily roundup lists what wasn’t emailed', async ({ browser }) => {
  const morgan = await pageAs(browser, P.morgan);
  await morgan.context().request.patch('/api/me', { headers: H, data: { email_prefs: { other_mode: 'daily' } } });
  const res = await (await ci(morgan, { action: 'summary', email: P.morgan })).json();
  expect(res.sent).toBe(1);
  const mail = (await outbox(morgan, P.morgan)).find((m) => m.kind === 'daily_summary');
  expect(mail.subject).toMatch(/^Your daily roundup: \d+ updates? in Marketing requests$/);
  expect(mail.text).toContain('Sam Requester commented.');
  expect(mail.text).toContain('You’re getting this because you chose a daily roundup of everything else.');
  expect(JSON.parse(mail.headers)['List-Unsubscribe']).toContain('k=summary');
  await morgan.goto(`/__staging/outbox/${mail.id}`);
  await shot(morgan, 'email-daily-summary');
  await morgan.context().close();
});
