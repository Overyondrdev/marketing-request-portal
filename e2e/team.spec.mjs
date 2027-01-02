// Who's who (/team; owner, 2 Jan 2027: "easy to visually see the company's org and find people"), in a real browser
// against staging's fictional people: the org chart (the top, one card per leader, folding teams), finding someone
// (search opens the chart at them and their card), departments with headcounts, the directory, and no sideways scroll
// at 375 px.
import { expect, test } from '@playwright/test';
import { P, pageAs } from './helpers.mjs';

const H = { 'x-requested-with': 'mrp' };

test('the org chart shows the top and one card per leader; search opens the chart at a person', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/team');
  await expect(page.getByRole('tab', { name: 'Org chart' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.wh-top').first()).toBeVisible();
  const team = await (await page.request.get('/api/team', { headers: H })).json();
  // No test sign-ins (plus addresses) on the page.
  expect(team.people.some((p) => p.email.split('@')[0].includes('+'))).toBe(false);
  // Everyone is somewhere: the top, a leader's card (the leader or inside their team), or "Not on the org chart yet".
  const inCards = await page.evaluate(() => {
    const n = (s) => Number((s || '').match(/\d+/)?.[0] || 0);
    const cards = [...document.querySelectorAll('.wh-div-dept span')].reduce((a, el) => a + n(el.textContent), 0);
    return cards + document.querySelectorAll('.wh-top').length + document.querySelectorAll('.wh-unplaced .wh-card').length;
  });
  expect(inCards).toBe(team.people.length);
  // Find someone deep in a team: the chart unfolds to them and their card opens with their reporting line.
  // The deepest person there is (staging's fictional company is small: a leader's report will do).
  const depth = (p, n = 0) => (p.manager && n < 20 ? depth(team.people.find((m) => m.email === p.manager) || {}, n + 1) : n);
  const deep = [...team.people].sort((a, b) => depth(b) - depth(a))[0];
  await page.fill('#wh-q', deep.name);
  await expect(page.locator('#wh-hits [data-pick]').first()).toContainText(deep.name);
  await page.keyboard.press('Enter');
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: deep.name })).toBeVisible();
  await expect(sheet.locator('.wh-chain li')).not.toHaveCount(0);
  await expect(page).toHaveURL(/p=/);
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(
    page.locator(`[data-node="${deep.email}"], .wh-lead[data-open="${deep.email}"], .wh-top[data-open="${deep.email}"]`).first(),
  ).toBeVisible();
  expect(errors).toEqual([]);
  await page.context().close();
});

test('clicking a department opens its own org chart; everyone in it is there and opens their card', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  await page.goto('/team');
  // Expand all and Collapse all work.
  const rows = page.locator('.wh-node');
  const before = await rows.count();
  await page.getByRole('button', { name: 'Expand all' }).click();
  expect(await rows.count()).toBeGreaterThanOrEqual(before);
  await page.getByRole('button', { name: 'Collapse all' }).click();
  expect(await rows.count()).toBe(before);
  // A leader card's org chart buttons open that department's chart.
  const link = page.locator('.wh-team').first();
  const dept = (await link.textContent()).replace(/\s*\d+\s*$/, '').trim();
  await link.click();
  await expect(page).toHaveURL(new RegExp(`dept=${encodeURIComponent(dept).replace(/%20/g, '(%20|\\+)')}`));
  const chart = page.getByRole('region', { name: new RegExp(`${dept} org chart`) });
  await expect(page.getByRole('heading', { level: 2, name: new RegExp(dept) })).toBeVisible();
  const team = await (await page.request.get('/api/team', { headers: H })).json();
  const members = team.people.filter((p) => (p.department || 'No department yet') === dept);
  for (const m of members) await expect(chart.locator(`[data-oc="${m.email}"]`)).toHaveCount(1);
  await chart.locator(`[data-oc="${members[0].email}"]`).click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: members[0].name })).toBeVisible();
  // The department name on a person's card opens the chart too; "Whole company" goes back.
  await page.getByRole('dialog').locator('.wh-deptlink').click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.locator('.oc-crumbs').getByRole('button', { name: 'Whole company' }).click();
  await expect(page.locator('.wh-top').first()).toBeVisible();
  await page.context().close();
});

test('departments with headcounts, the department filter, the directory, and the keyboard', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  await page.goto('/team#view=depts');
  const team = await (await page.request.get('/api/team', { headers: H })).json();
  const counts = await page.locator('.wh-section h2 .wh-count').allTextContents();
  expect(counts.reduce((n, t) => n + Number(t), 0)).toBe(team.people.length);
  // The Department menu: one button, departments grouped by part of the company; it filters this view.
  await page.locator('[data-deptmenu]').click();
  await expect(page.locator('#wh-deptpanel')).toBeVisible();
  await page.locator('#wh-deptpanel .wh-deptgroups [data-dept]').first().click();
  await expect(page.locator('#wh-deptpanel')).toBeHidden();
  await expect(page.locator('.wh-section')).toHaveCount(1);
  await expect(page).toHaveURL(/view=depts/);
  await page.getByRole('tab', { name: 'Directory' }).click();
  await expect(page.locator('.wh-table tbody tr').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Directory' }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('tab', { name: 'Sales' })).toHaveAttribute('aria-selected', 'true');
  await page.context().close();
});

test('no sideways scroll at 375 px', async ({ browser }) => {
  const page = await pageAs(browser, P.sam, { viewport: { width: 375, height: 800 } });
  for (const view of ['chart', 'depts', 'sales', 'list']) {
    await page.goto(`/team#view=${view}`);
    await page.waitForSelector('#wh-main :is(.wh-div, .wh-section, .wh-table, .wh-empty)');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), view).toBeLessThanOrEqual(0);
  }
  await page.context().close();
});
