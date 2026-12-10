// Requester feedback, round 5, clicked in a real browser at 1280 and 375 px (staging only): the collapsible "Your
// details" box, "Something else" answers, regions pre-selected from the profile, no source files, content and
// examples asked once (Examples before Timing), the sticky step bar (keyboard too), tips that change as you type,
// the duplicate-upload check, and a manager suggestion that an admin approves.
import { expect, test } from '@playwright/test';
import { P, pageAs } from './helpers.mjs';

test.describe.configure({ mode: 'serial' });
const H = { 'x-requested-with': 'mrp' };
const cont = (page) => page.getByRole('button', { name: /^Continue/ });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

for (const width of [1280, 375]) {
  test(`graphic design brief, round 5 controls at ${width} px`, async ({ browser }) => {
    const page = await pageAs(browser, P.sam);
    await page.setViewportSize({ width, height: width === 375 ? 780 : 900 });
    await page.context().request.delete('/api/me/manager-suggestion', { headers: H });
    await page.goto('/new/graphic_design');
    await page.waitForURL(/\/edit$/);

    // "Your details": confirm once, then one line that opens and closes (keyboard too).
    const card = page.locator('[data-profile-card]');
    const toggle = card.locator('[data-pc-toggle]');
    if ((await toggle.getAttribute('aria-expanded')) === 'true') await card.getByRole('button', { name: 'These are right' }).click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(card).toContainText('Manager: Morgan Manager');
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(card).toContainText('From the company directory');
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');

    // Tips change as the brief fills in.
    const tips = page.locator('.tip-box');
    const before = await tips.innerText();
    await page.locator('#f-title').fill(`Timeline graphic (${width})`);
    await page.locator('#f-objective').fill('Parents ask how the phone-free day works. I need a graphic for the school newsletter.');
    await page.locator('[data-field="audience"] label.chip', { hasText: 'Parents & families' }).click();
    await expect.poll(() => tips.innerText()).not.toBe(before);
    await cont(page).click();

    // Details: "Something else" needs a "What is it?" answer; file types are delivery formats only.
    await page.locator('label.choice', { hasText: 'Something else' }).click();
    await page.locator('[data-field="where_used"] label.chip', { hasText: 'Something else' }).click();
    await expect(page.locator('#f-graphic_kind_other')).toBeVisible();
    await expect(page.locator('#f-where_used_other')).toBeVisible();
    await expect(page.locator('[data-field="file_types"]')).not.toContainText(/source|Figma|Canva/i);
    await expect(page.locator('[data-field="content"], [data-field="inspiration"]')).toHaveCount(0);
    await cont(page).click();
    await expect(page.locator('#e-graphic_kind_other')).toBeVisible();
    await page.locator('#f-graphic_kind_other').fill('A one-page timeline');
    await page.locator('#f-where_used_other').fill('School newsletter');
    await page.locator('[data-field="where_used"] label.chip', { hasText: 'Social' }).click();
    await expect(tips).toContainText('platforms');

    // The step bar stays on screen while scrolling, with no sideways scroll, clear of the feedback tab's strip.
    await page.mouse.wheel(0, 1500);
    await expect.poll(async () => (await page.locator('[data-sticky]').boundingBox()).y).toBeLessThan(120);
    const box = await page.locator('[data-sticky] .steps').boundingBox();
    const vw = page.viewportSize().width;
    expect(box.x + box.width).toBeLessThanOrEqual(vw - (width === 375 ? 40 : 52));
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await cont(page).click();

    // Message: regions pre-selected from Sam's region ("West"), easy to change; content asked once, here.
    await expect(page.locator('[data-field="region"] input[value="United States"]')).toBeChecked();
    await expect(page.locator('[data-field="region"] .pre-note')).toContainText('Pre-selected for your region, West');
    await page.locator('[data-field="region"] [data-clear-multi]').click();
    await expect(page.locator('[data-field="region"] input:checked')).toHaveCount(0);
    await page.locator('[data-field="region"] label.chip', { hasText: 'Somewhere else' }).click();
    await expect(page.locator('#f-region_other')).toBeVisible();
    await page.locator('#f-region_other').fill('Canada');
    await expect(page.locator('[data-field="must_include"]')).toContainText('Text, data or content to include');
    await page.locator('#f-must_include').fill('The three steps of the pouch routine. The front office number.');
    await cont(page).click();

    // Examples come before Timing; no Asset Library list; the same file twice asks first.
    await expect(page.locator('#step-h')).toHaveText('Show what you mean');
    await expect(page.getByText('Asset Library')).toHaveCount(0);
    const file = { name: `timeline-${width}.png`, mimeType: 'image/png', buffer: PNG };
    await page.locator('[data-file-input]').setInputFiles(file);
    const dlg = page.locator('dialog.modal');
    if (width === 375) {
      // Already on Sam's 1280 px brief: shown with a preview; Sam may still upload it.
      await expect(dlg).toContainText('We already have this file');
      await expect(dlg.locator('img.thumb')).toHaveCount(1);
      await dlg.getByRole('button', { name: 'Upload anyway' }).click();
    }
    await expect(page.locator('[data-files] li')).toHaveCount(1);
    await page.locator('[data-file-input]').setInputFiles({ ...file, name: 'copy.png' });
    await expect(dlg).toContainText('already attached to this request');
    await dlg.getByRole('button', { name: 'Don’t upload' }).click();
    await expect(page.locator('[data-files] li')).toHaveCount(1);
    await page.locator('[data-file-purpose]').selectOption('reference'); // each file says why it's here
    await cont(page).click();
    await expect(page.locator('#step-h')).toHaveText('When, and who approves it');

    // The step bar with the keyboard: arrows move, Enter opens.
    await page.locator('[data-steps] [data-goto="0"]').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('[data-steps] [data-goto="1"]')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByText(/Step 2 of 6/)).toBeVisible();

    // Suggest a different manager from "Your details": pending until an admin decides.
    await page.locator('[data-steps] [data-goto="0"]').click();
    await page.locator('[data-pc-toggle]').click();
    await page.locator('[data-mgr-open]').click();
    await page.locator('#mgr-new').fill(P.riley);
    await page.locator('#mgr-note').fill('I moved to Partnerships');
    await page.locator('[data-mgr-send]').click();
    await expect(page.locator('.mgr-suggest.pending')).toContainText('A marketing admin will approve it');
    await expect(card).toContainText('Manager change pending');
    await page.context().close();
  });
}

test('an admin approves the manager suggestion, and the requester’s manager changes', async ({ browser }) => {
  const owner = await pageAs(browser, P.owner);
  await owner.goto('/admin#managers');
  const panel = owner.locator('#managers');
  await expect(panel).toContainText('Sam Requester');
  await panel
    .getByRole('button', { name: /^Approve/ })
    .first()
    .click();
  await expect(panel).toContainText('Nothing waiting');
  await owner.context().close();
  const sam = await pageAs(browser, P.sam);
  const me = await (await sam.context().request.get('/api/me')).json();
  expect(me.profile.manager_email).toEqual({ value: P.riley, source: 'approved' });
  // Changing it straight away isn't possible any more: it's a suggestion.
  expect((await sam.context().request.patch('/api/me', { headers: H, data: { manager_email: P.morgan } })).status()).toBe(409);
  await sam.context().close();
  // Leave Sam with Morgan again for the specs that follow (a lead or admin may set a manager in People).
  const admin = await pageAs(browser, P.owner);
  const put = await admin.context().request.put(`/api/admin/people/${encodeURIComponent(P.sam)}`, {
    headers: H,
    data: { manager_email: P.morgan },
  });
  expect(put.status()).toBe(200);
  await admin.context().close();
});
