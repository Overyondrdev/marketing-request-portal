// "We already have this in the Asset Library", in a real browser against staging (both staging twins): Sam adds the
// official Dark Green wordmark (public/brand/yondr-dark-green.svg, byte for byte the file in the Asset Library's
// staging sample library), sees the library match (matched by the file's contents), chooses "Use the library asset",
// and the request carries a link to the library asset instead of a copy. At 1280 and 375 px.
// The Asset Library's staging twin must hold its sample library (its own e2e setup loads it: asset-library
// scripts/seed-staging.mjs). SHOTS_DIR=… saves screenshots (2x) of each step.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { BASE, P, signInAs, noTour } from './helpers.mjs';

test.describe.configure({ mode: 'serial' });
const WORDMARK = readFileSync(new URL('../public/brand/yondr-dark-green.svg', import.meta.url));
const proxy = process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {};
const SHOTS = process.env.SHOTS_DIR || '';
const shot = async (page, name) => SHOTS && page.screenshot({ path: join(SHOTS, `${name}.png`) });

for (const width of [1280, 375]) {
  test(`a file already in the Asset Library is referenced, not uploaded again (${width} px)`, async ({ browser }) => {
    const context = await browser.newContext({
      baseURL: BASE,
      viewport: { width, height: width === 375 ? 780 : 900 },
      deviceScaleFactor: 2,
      ...proxy,
    });
    await signInAs(context, P.sam);
    await context.request.patch('/api/me', { headers: { 'x-requested-with': 'mrp' }, data: { tour_done: true } });
    await noTour(context);
    await noTour(context);
    const page = await context.newPage();
    await page.goto('/new/graphic_design');
    await page.waitForURL(/\/edit$/);
    const ref = /\/requests\/([\w-]+)\/edit$/.exec(page.url())?.[1];
    await page.locator('#f-title').fill(`Newsletter header (${width})`);
    // Straight to "Show what you mean" (examples and files).
    await page.locator('[data-steps] [data-goto="3"]').click();
    await expect(page.locator('#step-h')).toHaveText('Show what you mean');

    // A renamed copy is still the same file: the contents decide, not the name.
    await page
      .locator('[data-file-input]')
      .setInputFiles({ name: `logo-for-newsletter-${width}.svg`, mimeType: 'image/svg+xml', buffer: WORDMARK });
    const dlg = page.locator('dialog.modal');
    await expect(dlg).toContainText('We already have this in the Asset Library');
    await expect(dlg).toContainText('Yondr wordmark');
    await expect(dlg).toContainText('matched by the file’s contents, not its name');
    await expect(dlg.locator('img.thumb.lib')).toHaveCount(1);
    await expect.poll(() => dlg.locator('img.thumb.lib').evaluate((i) => i.complete && i.naturalWidth > 0)).toBe(true);
    await expect(dlg.getByRole('button', { name: 'Upload anyway' })).toBeVisible();
    // The default action (focused, Enter) is to use the library asset.
    await expect(dlg.getByRole('button', { name: 'Use the library asset' })).toBeFocused();
    await shot(page, `11-library-match-${width === 375 ? '375' : 'desktop'}`);
    await dlg.getByRole('button', { name: 'Use the library asset' }).click();
    await expect(dlg).toHaveCount(0);

    // On the brief: a link to the library asset, no copy uploaded.
    const item = page.locator('[data-files] li').filter({ hasText: 'In the Asset Library' });
    await expect(item).toHaveCount(1);
    await expect(item.getByRole('link', { name: /Yondr wordmark/ })).toHaveAttribute(
      'href',
      /^https:\/\/staging-assets\.overyondrdev\.com\/a\/[a-z0-9]+\//,
    );
    await item.locator('[data-file-purpose]').selectOption('use');
    await shot(page, `11-library-referenced-${width === 375 ? '375' : 'desktop'}`);

    // The request carries the reference (asset id, title, link), as the team will see it.
    const reqRef = ref || (await page.evaluate(() => location.pathname.split('/')[2]));
    const d = await (await context.request.get(`/api/requests/${reqRef}`)).json();
    const lib = d.files.filter((f) => f.library_asset_id);
    expect(lib).toHaveLength(1);
    expect(lib[0]).toMatchObject({ kind: 'reference', size: 0, library_restricted: 0 });
    expect(lib[0].name).toMatch(/^Yondr wordmark/);
    // The summary (what approvers and the marketing team read) shows it as a link to the library.
    await page.locator('[data-steps] [data-goto="5"]').click();
    const files = page.locator('.bd-files');
    await expect(files.getByRole('link', { name: /Yondr wordmark/ })).toHaveAttribute('href', lib[0].library_url);
    await expect(files).toContainText('In the Asset Library');
    await files.scrollIntoViewIfNeeded();
    await shot(page, `11-library-on-summary-${width === 375 ? '375' : 'desktop'}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await context.close();
  });
}
