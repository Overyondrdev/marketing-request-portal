// Who's who (/team): everyone organized by department (owner, 1 Jan 2027: "keep the people organized by department"):
// the Departments tab lists the whole company, one section per department with its headcount. Fictional people only.
import { expect, test } from '@playwright/test';
import { P, pageAs } from './helpers.mjs';

test('Departments: the whole company, one section per department, each with its headcount', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  await page.goto('/team#tab=depts');
  await expect(page.getByRole('tab', { name: 'Departments' })).toHaveAttribute('aria-selected', 'true');
  const sections = page.locator('#tm-main .tm-section');
  await expect(sections.first()).toBeVisible();
  // Every person is in exactly one department section; the counts add up to the whole company.
  const team = await (await page.request.get('/api/team', { headers: { 'x-requested-with': 'mrp' } })).json();
  const counts = await sections.locator('h2 .tm-count').allTextContents();
  const total = counts.reduce((n, t) => n + Number(t.match(/\d+/)[0]), 0);
  expect(total).toBe(team.people.length);
  // The department pills filter to one section; the keyboard moves between tabs.
  await page.locator('#tm-groups [data-g]').nth(1).click();
  await expect(sections).toHaveCount(1);
  await page.getByRole('tab', { name: 'Departments' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Sales' })).toHaveAttribute('aria-selected', 'true');
  await page.context().close();
});
