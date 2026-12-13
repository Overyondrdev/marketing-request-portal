// The owner's staging role bar and walkthrough (src/lib/staging-roles.ts), clicked like the owner will:
// "Reset the demo", each role button (Requester, Approver, Worker) and "Back to me", the same screen kept when the
// role may see it, every walkthrough link, a non-owner never seeing the bar, and the layout with the bar at 375 and
// 1280. The tests stand in for an owner signed in with their own account with a CI-key-only owner cookie.
import { expect, test } from '@playwright/test';
import { BASE, KEY, P, noTour } from './helpers.mjs';
import { expectCleanLayout, LAYOUT_DEFAULTS } from './layout.mjs';

test.describe.configure({ mode: 'serial' });
const proxy = process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {};
const OPTS = {
  cards: `${LAYOUT_DEFAULTS.cards}, .col, .qcard, .type-card, .stat, .meter-card, .rcard, .tcard-link, .draft2, .pcard, .wk-proj`,
  ignore: `${LAYOUT_DEFAULTS.ignore}, [role="note"][aria-label="Staging"]`,
  overlays: `${LAYOUT_DEFAULTS.overlays}, .wiz-foot`,
};

/** A page signed in as the owner (stand-in for the owner's own Yondr account). */
async function ownerPage(browser, viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ baseURL: BASE, viewport, ...proxy });
  const res = await context.request.post('/__staging/test-login', { headers: { 'x-staging-key': KEY }, data: { as_owner: true } });
  expect(res.status(), 'owner stand-in sign-in').toBe(200);
  await context.route('https://feedback.overyondrdev.com/api/**', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[],"enabled":false}' }),
  );
  await noTour(context);
  return context.newPage();
}
const bar = (page) => page.getByRole('region', { name: 'Staging: view as a role' });
const whoAmI = async (page) => (await (await page.context().request.get('/api/me')).json()).me.email;
const settle = async (page) => {
  await expect(page.locator('main .page-loading')).toHaveCount(0);
  await expect(page.locator('main .tcard.ph, #rail .wk-loading')).toHaveCount(0);
};

test('the owner resets the demo from the walkthrough, and sees each role’s steps', async ({ browser }) => {
  test.setTimeout(180_000);
  const page = await ownerPage(browser);
  await page.goto('/');
  await expect(bar(page)).toBeVisible();
  await expect(bar(page)).toContainText('You’re viewing as yourself');
  await bar(page).getByRole('link', { name: 'Walkthrough' }).click();
  await expect(page.getByRole('heading', { name: /Walkthrough/ })).toBeVisible();
  await page.getByRole('button', { name: 'Reset the demo' }).click();
  await expect(page.getByText(/The demo was reset: \d+ fresh sample requests/)).toBeVisible({ timeout: 120_000 });
  for (const role of ['Requester', 'Approver', 'Worker'])
    await expect(page.getByRole('heading', { name: role, exact: true })).toBeVisible();
  await page.context().close();
});

test('Requester, Approver and Worker switch the whole app, and Back to me returns', async ({ browser }) => {
  const page = await ownerPage(browser);
  await page.goto('/');
  await settle(page);
  for (const [label, email, name] of [
    ['Requester', P.sam, 'Sam'],
    ['Approver', P.morgan, 'Morgan'],
    ['Worker', P.dana, 'Dana'],
  ]) {
    await bar(page).getByRole('button', { name: label, exact: true }).click();
    await page.waitForLoadState('load');
    await expect(bar(page).getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(bar(page)).toContainText(`You’re viewing as ${label}`);
    await settle(page);
    await expect(page.locator('.intent .eyebrow')).toContainText(name);
    expect(await whoAmI(page)).toBe(email);
  }
  // Each role's own Home: the approver has approvals waiting; the worker sees the Marketing menu.
  await bar(page).getByRole('button', { name: 'Approver', exact: true }).click();
  await settle(page);
  await expect(page.locator('#rail .pinned')).toContainText('Approve or decline');
  await bar(page).getByRole('button', { name: 'Worker', exact: true }).click();
  await settle(page);
  await expect(page.getByRole('link', { name: /Work queue/ })).toBeVisible();
  await bar(page).getByRole('button', { name: 'Back to me' }).click();
  await settle(page);
  await expect(bar(page)).toContainText('You’re viewing as yourself');
  expect(await whoAmI(page)).toBe(P.owner);
  await expect(bar(page).getByRole('button', { name: 'Back to me' })).toHaveCount(0);
  await page.context().close();
});

test('switching keeps the same request when that role can see it, otherwise goes Home', async ({ browser }) => {
  const page = await ownerPage(browser);
  const list = await (await page.context().request.get('/api/requests?scope=all')).json();
  const ascd = list.items.find((r) => r.title === 'ASCD Annual booth kit'); // Jo's, assigned to Dana, approved by Morgan
  const video = list.items.find((r) => r.title === 'Testimonial video from a high school principal'); // Kai's, Dana's
  await page.goto(`/requests/${ascd.ref}`);
  await bar(page).getByRole('button', { name: 'Worker', exact: true }).click();
  await page.waitForURL(new RegExp(`/requests/${ascd.ref}$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(ascd.title);
  await page.goto(`/requests/${video.ref}`);
  await bar(page).getByRole('button', { name: 'Requester', exact: true }).click(); // Sam can't see Kai's request
  await page.waitForURL((u) => new URL(u).pathname === '/');
  expect(await whoAmI(page)).toBe(P.sam);
  await page.context().close();
});

test('every walkthrough step lands on the right screen as the right person', async ({ browser }) => {
  const page = await ownerPage(browser);
  const roles = { Requester: P.sam, Approver: P.morgan, Worker: P.dana };
  await page.goto('/__staging/flows');
  const sections = page.locator('section.card');
  for (const [role, email] of Object.entries(roles)) {
    await page.goto('/__staging/flows');
    const n = await page
      .locator('section.card', { has: page.getByRole('heading', { name: role, exact: true }) })
      .locator('button.step')
      .count();
    expect(n, `${role} has steps`).toBeGreaterThanOrEqual(4);
    for (let i = 0; i < n; i++) {
      await page.goto('/__staging/flows');
      const step = page
        .locator('section.card', { has: page.getByRole('heading', { name: role, exact: true }) })
        .locator('button.step')
        .nth(i);
      const label = (await step.innerText()).replace(/^\d+\s*/, '');
      await step.click();
      await page.waitForLoadState('load');
      expect(await whoAmI(page), `${role} step ${i + 1}: ${label}`).toBe(email);
      await expect(page.locator('main .page-loading')).toHaveCount(0);
      // A real screen (not "couldn't find"), with the bar saying who you are.
      await expect(page.getByText(/couldn’t find/)).toHaveCount(0);
      await expect(bar(page)).toContainText(`You’re viewing as ${role}`);
    }
  }
  await page.goto('/__staging/flows');
  expect(await sections.count()).toBe(3);
  // A few steps by what they show.
  await page.goto('/__staging/flows');
  await page.getByRole('button', { name: /Answer a question marketing asked you/ }).click();
  await expect(page.locator('#your-move')).toContainText('Waiting on you');
  await page.goto('/__staging/flows');
  await page.getByRole('button', { name: /Open a request and approve it/ }).click();
  await expect(page.getByRole('region', { name: 'Your next step' })).toContainText('needs your approval');
  await page.goto('/__staging/flows');
  await page.getByRole('button', { name: /Reply to a follow-up/ }).click();
  await expect(page.getByRole('region', { name: 'Your next step' })).toContainText('asked for an update');
  await page.goto('/__staging/flows');
  await page.getByRole('button', { name: /Pick up a request assigned to you/ }).click();
  await expect(page.getByRole('region', { name: 'Your next step' })).toContainText('yours to start');
  await page.context().close();
});

test('a non-owner never sees the bar, and can’t switch roles or open the walkthrough', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: BASE, ...proxy });
  await context.request.post('/__staging/test-login', { headers: { 'x-staging-key': KEY }, data: { as: P.sam } });
  await noTour(context);
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.locator('main .page-loading')).toHaveCount(0);
  await page.waitForTimeout(1000);
  await expect(page.locator('.stg-rolebar')).toHaveCount(0);
  expect(await (await context.request.get('/__staging/roles.json')).json()).toEqual({ owner: false });
  const act = await context.request.post('/__staging/act', {
    headers: { 'x-requested-with': 'mrp', origin: BASE },
    data: { role: 'worker' },
  });
  expect(act.status()).toBe(403);
  expect((await context.request.get('/__staging/flows')).status()).toBe(403);
  expect((await context.request.post('/__staging/reset-demo', { headers: { origin: BASE } })).status()).toBe(403);
  await context.close();
});

// A page may still be loading (or the role switch still redirecting) when the test moves on; a navigation that
// interrupts it is reported as ERR_ABORTED (flaky at 375 px before Dec 10, too). Let it settle; go again once if aborted.
async function go(page, path) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.goto(path).catch(async (e) => {
    if (!/ERR_ABORTED/.test(String(e && e.message))) throw e;
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.goto(path);
  });
}

for (const width of [375, 1280]) {
  test(`layout is clean with the bar at ${width}px`, async ({ browser }) => {
    const page = await ownerPage(browser, { width, height: width < 700 ? 812 : 900 });
    const problems = [];
    for (const role of [null, 'Requester', 'Approver', 'Worker']) {
      await go(page, '/');
      if (role) {
        await bar(page).getByRole('button', { name: role, exact: true }).click();
        await page.waitForLoadState('load');
      }
      await settle(page);
      await page.evaluate(() => document.fonts.ready);
      await expect(bar(page)).toBeVisible();
      try {
        await expectCleanLayout(page, `home with the bar as ${role || 'the owner'} at ${width}px`, OPTS);
      } catch (e) {
        problems.push(e.message.split('\n\n')[0]);
      }
    }
    await go(page, '/__staging/flows');
    try {
      await expectCleanLayout(page, `walkthrough at ${width}px`, OPTS);
    } catch (e) {
      problems.push(e.message.split('\n\n')[0]);
    }
    expect(problems, problems.join('\n')).toEqual([]);
    await page.context().close();
  });
}

test.afterAll(async ({ browser }) => {
  // "Reset the demo" names a final reviewer and the vertical approvers (src/lib/demo-seed.js, README "Final review" and
  // "Approver by vertical"): switch them off again, so the specs after this one see today's approval flow.
  const context = await browser.newContext({ baseURL: BASE, ...proxy });
  await context.request.post('/__staging/test-login', { headers: { 'x-staging-key': KEY }, data: { as: P.owner } });
  await context.request.put('/api/admin/process', {
    headers: { 'x-requested-with': 'mrp' },
    data: { final_reviewers: [], vertical_approvers: {} },
  });
  await context.close();
});
