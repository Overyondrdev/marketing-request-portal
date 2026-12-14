// The Marketing Requests tour (yondr-tour.js; handbook 13 "Tours"), against staging with fresh test people (each
// demo reset empties tour_progress): first visit shows it once; Skip counts as seen; Tour replays it; a new step after
// a version bump comes back once as a mini tour; role steps (requester: Your work; approver: Approvals; marketing team:
// Work queue; leads: People & routing); the phone bottom card. TOUR_SHOTS=dir saves 2x screenshots.
import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { P, pageAs } from './helpers.mjs';

test.describe.configure({ mode: 'serial' });
const SHOTS = process.env.TOUR_SHOTS;
async function shot(page, name, el) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(300);
  await (el || page).screenshot({ path: join(SHOTS, `${name}.png`) });
}
const card = (page) => page.locator('.yt-card');
const title = (page) => page.locator('.yt-title');
const BUMP = () => {
  let real;
  Object.defineProperty(window, 'YondrTour', {
    configurable: true,
    get() {
      return real;
    },
    set(v) {
      const create = v.create;
      real = {
        ...v,
        create: (cfg) =>
          create({
            ...cfg,
            version: cfg.version + 1,
            steps: [
              ...cfg.steps,
              {
                id: 'e2e-new',
                target: '.y-sb-search',
                title: 'Something new',
                body: 'A new feature, shown once.',
                since: cfg.version + 1,
                major: false,
              },
            ],
          }),
      };
    },
  });
};
const progress = async (page) => (await page.context().request.get('/api/tour?tour=requests')).json();
const titles = async (page, n) => {
  const out = [await title(page).textContent()];
  for (let i = 1; i < n; i++) {
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(250);
    out.push(await title(page).textContent());
  }
  return out;
};

test('requester, first visit: start, track, your work, once; not again after a reload', async ({ browser }) => {
  const page = await pageAs(browser, P.sam, { tour: true, deviceScaleFactor: SHOTS ? 2 : 1 });
  await page.goto('/');
  await expect(page.getByRole('dialog', { name: 'Start a request' })).toBeVisible();
  await expect(page.locator('.yt-count')).toHaveText('1 of 3');
  await expect(page.locator('[data-yt-next]')).toBeFocused();
  const ring = await page.locator('.yt-ring').evaluate((e) => getComputedStyle(e).boxShadow);
  expect(ring).toContain('rgb(28, 48, 11)');
  expect(ring).not.toMatch(/218, 255, 107/);
  await shot(page, 'requests-step1-1280');
  await shot(page, 'requests-highlight', page.locator('.y-sb'));
  await page.locator('[data-yt-next]').click();
  await expect(title(page)).toHaveText('Track it here');
  await shot(page, 'requests-step2-1280');
  await page.locator('[data-yt-next]').click();
  await expect(title(page)).toHaveText('Reviews and delivery');
  await card(page).getByRole('button', { name: 'Done', exact: true }).click();
  await expect(card(page)).toHaveCount(0);
  await expect.poll(async () => (await progress(page)).completed_at, { timeout: 10_000 }).toBeTruthy();
  await page.reload();
  await page.waitForTimeout(1500);
  await expect(card(page)).toHaveCount(0);
  await page.context().close();
});

test('approver: Skip counts as seen; Tour replays it with Approvals', async ({ browser }) => {
  const page = await pageAs(browser, P.morgan, { tour: true });
  await page.goto('/');
  await expect(card(page)).toBeVisible();
  await card(page).getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(card(page)).toHaveCount(0);
  await expect.poll(async () => (await progress(page)).seen_version, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
  await page.reload();
  await page.waitForTimeout(1500);
  await expect(card(page)).toHaveCount(0);
  await page.locator('.y-sb [data-y-id="tour"]').click();
  expect(await titles(page, 4)).toEqual(['Start a request', 'Track it here', 'Reviews and delivery', 'Approve requests']);
  await page.keyboard.press('Escape');
  await expect(card(page)).toHaveCount(0);
  await page.context().close();
});

test('marketing team and leads: the Work queue, People & routing', async ({ browser }) => {
  const dana = await pageAs(browser, P.dana, { tour: true });
  await dana.goto('/');
  await expect(card(dana)).toBeVisible();
  expect(await titles(dana, 3)).toEqual(['Start a request', 'Track it here', 'Pick up new work']);
  await dana.keyboard.press('Escape');
  await dana.context().close();
  const lead = await pageAs(browser, P.lead, { tour: true });
  await lead.goto('/');
  await expect(card(lead)).toBeVisible();
  expect(await titles(lead, 5)).toEqual(['Start a request', 'Track it here', 'Approve requests', 'Pick up new work', 'People and routing']);
  await lead.keyboard.press('Escape');
  await lead.context().close();
});

test('a new step after a version bump is a mini tour, once', async ({ browser }) => {
  const page = await pageAs(browser, P.sam, { tour: true });
  await page.context().addInitScript(BUMP);
  await page.goto('/');
  await expect(page.getByRole('dialog', { name: 'Something new' })).toBeVisible();
  await expect(page.locator('.yt-count')).toHaveText('New · 1 of 1');
  await card(page).getByRole('button', { name: 'Got it', exact: true }).click();
  await expect.poll(async () => (await progress(page)).seen_version, { timeout: 10_000 }).toBe(2);
  await page.reload();
  await page.waitForTimeout(1500);
  await expect(card(page)).toHaveCount(0);
  await page.context().close();
});

test('phone: a bottom card, no sideways scroll', async ({ browser }) => {
  const page = await pageAs(browser, P.jo, { tour: true, viewport: { width: 375, height: 812 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await page.goto('/');
  await expect(card(page)).toBeVisible();
  const box = await card(page).boundingBox();
  expect(box.y + box.height).toBeGreaterThan(812 - 60);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await shot(page, 'requests-phone-375');
  await card(page).getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(card(page)).toHaveCount(0);
  await page.context().close();
});
