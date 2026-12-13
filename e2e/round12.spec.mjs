// Round 12, clicked in a real browser at 1280 and 375 px (staging only):
// - print quantities: a number box (numeric keypad) or "Unknown / not sure yet", which clears and disables it; older
//   text answers tidied when the draft opens; "Unknown" on the request page;
// - people's Google photos as avatars, with initials as the fallback. Staging's people are fictional and have no
//   Google photos, so the sign-in's photo list and the images are stood in for here (never real people's photos).
import { expect, test } from '@playwright/test';
import { BASE, P, pageAs, day } from './helpers.mjs';
import { expectCleanLayout, LAYOUT_DEFAULTS } from './layout.mjs';

test.describe.configure({ mode: 'serial' });
const H = { 'x-requested-with': 'mrp' };
const OPTS = {
  cards: `${LAYOUT_DEFAULTS.cards}, .col, .qcard, .rcard`,
  ignore: `${LAYOUT_DEFAULTS.ignore}, [role="note"][aria-label="Staging"]`,
  // `.loop-stack li`: "who's in the loop" is a pile of avatars overlapping by 6 px on purpose, each on its own solid
  // background with a white ring, so one person's initials may sit on the edge of the photo beside it.
  overlays: `${LAYOUT_DEFAULTS.overlays}, .wiz-foot, .loop-stack li`,
};
const PHOTO = (who) => `https://lh3.googleusercontent.com/a/stand-in-${who}=s96-c`;

/** A plain stand-in portrait (an SVG silhouette), so the tests never show a real person. */
const portrait = (hue) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="hsl(${hue} 45% 62%)"/>` +
      `<circle cx="48" cy="38" r="17" fill="hsl(${hue} 30% 92%)"/><ellipse cx="48" cy="92" rx="32" ry="26" fill="hsl(${hue} 30% 92%)"/></svg>`,
  );

/** Stand in for the sign-in's photo list and Google's image host. `broken` people's images fail (initials stay). */
export async function standInPhotos(page, { broken = [] } = {}) {
  const people = { sam: 150, morgan: 25, dana: 280, jo: 200, kai: 330, lee: 100, casey: 60, riley: 240, owner: 0 };
  const photos = Object.fromEntries(Object.keys(people).map((k) => [P[k], PHOTO(k)]));
  await page.route('https://auth.overyondrdev.com/api/people/photos*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': BASE, 'access-control-allow-credentials': 'true' },
      body: JSON.stringify({ photos }),
    }),
  );
  await page.route('https://lh3.googleusercontent.com/**', (route) => {
    const who =
      route
        .request()
        .url()
        .match(/stand-in-(\w+)=/)?.[1] || '';
    if (broken.includes(who)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: portrait(people[who] ?? 90) });
  });
}

async function settle(page) {
  await expect(page.locator('main .page-loading')).toHaveCount(0);
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.evaluate(() => document.fonts.ready);
}

/** Open the brief's Details step (a draft reopens on the step it was left on). */
async function toDetails(page) {
  await expect(page.locator('#step-h')).toBeVisible();
  const here = page.getByRole('button', { name: 'Step 2: Details (this step)' });
  if (await here.count()) return;
  const card = page.locator('[data-profile-card]');
  if (await card.count()) {
    const toggle = card.locator('[data-pc-toggle]');
    if ((await toggle.getAttribute('aria-expanded')) === 'true') await card.getByRole('button', { name: 'These are right' }).click();
  }
  await page.getByRole('button', { name: /^Step 2: Details/ }).click();
  await expect(here).toHaveCount(1);
}

async function draft(page, title, brief) {
  const r = await page.context().request.post('/api/requests', { headers: H, data: { type_id: 'collateral', title } });
  const { request } = await r.json();
  await page.context().request.patch(`/api/requests/${request.ref}`, {
    headers: H,
    data: {
      title,
      due_date: day(30),
      brief: {
        objective: 'Parents ask how the phone-free day works. A one-pager the front office can hand out at open house.',
        audience: ['Parents & families'],
        piece: 'one_pager',
        usage: ['Printed'],
        ...brief,
      },
    },
  });
  return request.ref;
}

for (const width of [1280, 375]) {
  test(`print quantity: a number or Unknown at ${width} px`, async ({ browser }) => {
    const page = await pageAs(browser, P.sam);
    await page.setViewportSize({ width, height: width === 375 ? 780 : 900 });
    // An older answer written as text is tidied when the draft opens.
    const ref = await draft(page, `Open house one-pager (${width})`, { print_qty: '1,500 copies' });
    await page.goto(`/requests/${ref}/edit`);
    await toDetails(page);

    const n = page.locator('#f-print_qty');
    const unknown = page.locator('[data-field="print_qty"] input[data-part="unknown"]');
    await expect(n).toHaveValue('1500');
    await expect(n).toHaveAttribute('inputmode', 'numeric');
    await expect(page.locator('#h-print_qty')).toContainText('help you estimate');
    await n.fill('2,000');
    await expect(n).toHaveValue('2,000');

    // Unknown clears and disables the number; unticking puts the cursor back.
    await page.locator('[data-field="print_qty"] label.qty-unknown').click();
    await expect(unknown).toBeChecked();
    await expect(n).toBeDisabled();
    await expect(n).toHaveValue('');
    await expectCleanLayout(page, `quantity, Unknown at ${width}`, OPTS);
    await page.locator('[data-field="print_qty"] label.qty-unknown').click();
    await expect(n).toBeEnabled();
    await expect(n).toBeFocused();

    // Required: neither a number nor Unknown stops Continue, with a plain message.
    await page.getByRole('button', { name: /^Continue/ }).click();
    await expect(page.locator('#e-print_qty')).toContainText('This one is needed');
    await n.fill('0');
    await page.getByRole('button', { name: /^Continue/ }).click();
    await expect(page.locator('#e-print_qty')).toContainText('At least 1');
    await page.locator('[data-field="print_qty"] label.qty-unknown').click();
    await expect(page.locator('#e-print_qty')).toBeHidden();
    // Saved as Unknown.
    await expect
      .poll(async () => (await (await page.context().request.get(`/api/requests/${ref}`)).json()).request.brief.print_qty)
      .toBe('unknown');

    // Words we can't read ("500–1000") stay, with a note asking for one number.
    await page.context().request.patch(`/api/requests/${ref}`, {
      headers: H,
      data: {
        brief: { ...(await (await page.context().request.get(`/api/requests/${ref}`)).json()).request.brief, print_qty: '500–1000' },
      },
    });
    await page.goto(`/requests/${ref}/edit`);
    await toDetails(page);
    await expect(n).toHaveValue('500–1000');
    await expect(page.locator('[data-field="print_qty"] .qty-old')).toContainText('Enter one number, or choose Unknown');
    await page.context().close();
  });
}

let queued = '';
test('the request page says "Unknown"; it goes through approval into the queue', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  const ref = await draft(page, 'Open house one-pager (submitted)', {
    print_qty: 'unknown',
    key_message: 'How the pouch day works.',
    content_ready: 'partial',
  });
  const ctx = page.context().request;
  const s = await ctx.post(`/api/requests/${ref}/actions/submit`, { headers: H, data: {} });
  expect(s.status(), await s.text()).toBe(200);
  await ctx.post(`/api/requests/${ref}/watchers`, { headers: H, data: { email: P.jo } });
  await ctx.post(`/api/requests/${ref}/comments`, {
    headers: H,
    data: { body: 'The front office prints them, so a rough number is fine.' },
  });
  await page.goto(`/requests/${ref}`);
  await settle(page);
  await expect(page.locator('.rq-card').filter({ hasText: 'How many printed copies' })).toContainText('Unknown');
  await page.context().close();

  const morgan = await pageAs(browser, P.morgan);
  const a = await morgan.context().request.post(`/api/requests/${ref}/actions/approve`, { headers: H, data: {} });
  expect(a.status(), await a.text()).toBe(200);
  await morgan.context().close();
  const dana = await pageAs(browser, P.dana);
  const t = await dana.context().request.post(`/api/requests/${ref}/actions/assign`, { headers: H, data: { assignee: P.dana } });
  expect(t.status(), await t.text()).toBe(200);
  await dana.context().close();
  queued = ref;
});

for (const width of [1280, 375]) {
  test(`avatars: Google photos with initials as the fallback at ${width} px`, async ({ browser }) => {
    const page = await pageAs(browser, P.dana);
    await page.setViewportSize({ width, height: width === 375 ? 780 : 900 });
    await standInPhotos(page, { broken: ['jo'] });

    // The queue: requester and assignee on every card.
    await page.goto('/queue');
    await settle(page);
    const photo = page.locator('.qcard .avatar.has-photo img.y-av-img').first();
    await expect(photo).toBeVisible();
    await expect(photo).toHaveAttribute('referrerpolicy', 'no-referrer');
    await expect(photo).toHaveAttribute('alt', '');
    // A standalone avatar (the card's assignee) is named; one beside a name is hidden from screen readers.
    await expect(page.locator('.qcard-who .avatar[role="img"]').first()).toHaveAttribute('aria-label', /^Assigned to /);
    await expect(page.locator('.qcard-from .avatar').first()).toHaveAttribute('aria-hidden', 'true');
    await expectCleanLayout(page, `queue with avatars at ${width}`, OPTS);

    // A request: requester, approver, assignee, who's in the loop, the conversation and the history.
    await page.goto(`/requests/${queued}`);
    await settle(page);
    await expect(page.locator('.person .avatar.has-photo').first()).toBeVisible();
    await expect(page.locator('.msg .avatar.has-photo').first()).toBeVisible();
    // Jo's image fails: the initials come back.
    const jo = page.locator(`.rq-watchers .avatar[data-y-av="${P.jo}"]`);
    await jo.scrollIntoViewIfNeeded(); // images load lazily, as they scroll into view
    await expect(jo.locator('img')).toHaveCount(0);
    await expect(jo.locator('.y-av-ini')).toBeVisible();
    await expect(jo).toHaveText('JS');
    // Who's in the loop: requester, approver, assignee and the follower, each named.
    await expect(page.locator('.loop-stack li')).toHaveCount(4);
    await expect(page.locator('.loop-stack [role="img"]').first()).toHaveAttribute('aria-label', /Sam Requester, requester/);
    await page.locator('.rq-activity > summary').evaluate((el) => (el.parentElement.open = true));
    await expect(page.locator('.timeline .tl-av').first()).toBeVisible();
    await expectCleanLayout(page, `request with avatars at ${width}`, OPTS);
    await page.context().close();
  });
}

test('without photos (the sign-in unreachable) everyone keeps their initials', async ({ browser }) => {
  const page = await pageAs(browser, P.dana);
  await page.route('https://auth.overyondrdev.com/api/people/photos*', (route) => route.fulfill({ status: 503, body: '{}' }));
  await page.goto('/queue');
  await settle(page);
  await expect(page.locator('.qcard .avatar').first()).toBeVisible();
  await expect(page.locator('.avatar img')).toHaveCount(0);
  await page.context().close();
});
