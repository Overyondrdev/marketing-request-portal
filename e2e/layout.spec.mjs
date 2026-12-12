// Layout check on the key pages at phone, tablet and desktop widths (e2e/layout.mjs): no horizontal scroll, no text on
// a preview inside a card, no clipped headings/labels, nothing important under the feedback tab, nothing sticking out
// of its card or board column. Owner rule (overyondr-website-v1 handbook 13): previews and text never overlap; pages
// leave room for the feedback tab (`--tab-room` in public/css/base.css).
import { expect, test } from '@playwright/test';
import { BASE, P, pageAs } from './helpers.mjs';
import { expectCleanLayout, LAYOUT_DEFAULTS } from './layout.mjs';

const WIDTHS = [375, 768, 1280, 1440];
// This portal's cards and board columns, and the staging ribbon (staging only, never on the live portal).
const OPTS = {
  cards: `${LAYOUT_DEFAULTS.cards}, .col, .qcard, .type-card, .stat, .meter-card, .rcard, .tcard-link, .draft2, .sg, .done-card, .pcard, .wk-proj`,
  ignore: `${LAYOUT_DEFAULTS.ignore}, [role="note"][aria-label="Staging"]`,
  // The brief's sticky Back / Continue bar on phones floats over the scrolling form on purpose (solid background).
  overlays: `${LAYOUT_DEFAULTS.overlays}, .wiz-foot`,
};

/** Wait until the route has rendered (the spinner is gone) and fonts have loaded. */
async function settle(page) {
  await expect(page.locator('main .page-loading')).toHaveCount(0);
  await expect(page.locator('main .tcard.ph, #rail .wk-loading')).toHaveCount(0);
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.evaluate(() => document.fonts.ready);
}

/** The feedback tab is the live widget; answer its API here so nothing from staging reaches the live feedback tool. */
async function quietFeedback(page, email) {
  const cors = {
    'access-control-allow-origin': BASE,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'content-type, x-yondr-feedback',
    'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS',
    'content-type': 'application/json',
  };
  await page.route('https://feedback.overyondrdev.com/api/**', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fulfill({ status: 204, headers: cors })
      : route.fulfill({
          status: 200,
          headers: cors,
          body: JSON.stringify({ email, name: 'Test person', admin: false, items: [], enabled: false }),
        }),
  );
}

/** Check each path; collect every problem so one run lists them all. */
async function checkAll(page, pages, width, problems) {
  for (const [label, path] of pages) {
    await page.goto(path);
    await settle(page);
    try {
      await expectCleanLayout(page, `${label} (${path}) at ${width}px`, OPTS);
    } catch (e) {
      problems.push(e.message.split('\n\n')[0]);
    }
  }
}

for (const width of WIDTHS) {
  test(`layout is clean at ${width}px`, async ({ browser }) => {
    const viewport = { width, height: width < 700 ? 800 : 900 };
    const problems = [];

    // A requester with a draft: the brief wizard, each of its steps.
    const sam = await pageAs(browser, P.sam);
    await sam.setViewportSize(viewport);
    await quietFeedback(sam, P.sam);
    const made = await sam.context().request.post('/api/requests', {
      headers: { 'x-requested-with': 'mrp' },
      data: { type_id: 'presentation', title: `Layout check ${width}` },
    });
    expect(made.ok(), 'create a draft').toBe(true);
    const body = await made.json();
    const ref = body.ref || body.request?.ref;
    expect(ref, 'the draft has a reference').toMatch(/^MR-\d+$/);
    await checkAll(
      sam,
      [
        ['home', '/'],
        ['new request', '/new'],
        ['my requests', '/requests'],
        ['following', '/requests?scope=watching'],
        ['your profile', '/profile'],
        ['help', '/help'],
      ],
      width,
      problems,
    );
    await sam.goto(`/requests/${ref}/edit`);
    await settle(sam);
    // The brief uses the full width: no empty column on the right, and short answers two to a row on wide screens.
    if (width >= 1280) {
      const gap = await sam.evaluate(() => {
        const f = document.querySelector('.wiz-main').getBoundingClientRect();
        return document.querySelector('main').getBoundingClientRect().right - f.right;
      });
      expect(gap, `space right of the brief at ${width}px`).toBeLessThan(120);
      const row = await sam.evaluate(() =>
        ['title', 'project'].map((id) => Math.round(document.querySelector(`[data-field="${id}"]`).getBoundingClientRect().top)),
      );
      expect(row[0], 'name and project side by side').toBe(row[1]);
      await expect(sam.locator('#rail')).toBeHidden();
    }
    const steps = await sam.locator('.step-btn').count();
    for (let i = 0; i < steps; i++) {
      if (i) await sam.locator('.step-btn').nth(i).dispatchEvent('click'); // the step list is hidden on phones
      await expect(sam.locator('.step-btn').nth(i)).toHaveAttribute('aria-current', 'step');
      try {
        await expectCleanLayout(sam, `brief step ${i + 1} at ${width}px`, OPTS);
      } catch (e) {
        problems.push(e.message.split('\n\n')[0]);
      }
    }
    // The confirmation after submitting (a submitted request of Sam's).
    const sub = await sam.context().request.post('/api/requests', {
      headers: { 'x-requested-with': 'mrp' },
      data: { type_id: 'copywriting', title: `Submitted ${width}` },
    });
    const sref = (await sub.json()).request.ref;
    await sam.context().request.patch(`/api/requests/${sref}`, {
      headers: { 'x-requested-with': 'mrp' },
      data: {
        due_date: new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10),
        brief: { objective: 'Layout check of the confirmation page.', audience: ['Workplaces'], copy_for: 'email', scope: 'new' },
      },
    });
    await sam.context().request.post(`/api/requests/${sref}/actions/submit`, { headers: { 'x-requested-with': 'mrp' }, data: {} });
    // A project with that request in it, and the person's projects.
    const proj = await (
      await sam.context().request.post('/api/projects', {
        headers: { 'x-requested-with': 'mrp' },
        data: { name: `Layout project ${width}`, event_date: new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10) },
      })
    ).json();
    await sam
      .context()
      .request.patch(`/api/requests/${sref}`, { headers: { 'x-requested-with': 'mrp' }, data: { project: proj.project.ref } });
    await checkAll(
      sam,
      [
        ['submitted', `/requests/${sref}/submitted`],
        ['home with requests', '/'],
        ['a submitted request', `/requests/${sref}`],
        ['projects', '/projects'],
        ['a project', `/projects/${proj.project.ref}`],
        ['adding to a project', `/new?project=${proj.project.ref}`],
      ],
      width,
      problems,
    );
    // Below the wide layout, "Your work" is a sheet: check it open.
    if (width < 1200) {
      await sam.goto('/');
      await settle(sam);
      // The phone bar's button on phones, the sidebar's "Your work" on wider screens.
      await sam.locator('[data-open-work], .y-sb [data-y-id="work"]').filter({ visible: true }).first().click();
      await expect(sam.getByRole('dialog', { name: 'Your work' })).toBeVisible();
      try {
        await expectCleanLayout(sam, `Your work sheet at ${width}px`, OPTS);
      } catch (e) {
        problems.push(e.message.split('\n\n')[0]);
      }
    }
    await sam.context().close();

    // The owner sees every page: queue, reports, People & routing, settings.
    const owner = await pageAs(browser, P.owner);
    await owner.setViewportSize(viewport);
    await quietFeedback(owner, P.owner);
    await checkAll(
      owner,
      [
        ['home', '/'],
        ['all requests', '/requests?scope=all'],
        ['approvals', '/approvals'],
        ['work queue', '/queue'],
        ['reports', '/reports'],
        ['people', '/admin/people'],
        ['request types', '/admin/types'],
        ['process', '/admin/process'],
        ['audit', '/admin/audit'],
        ['settings', '/settings'],
        ['all projects', '/projects?scope=all'],
        ['a request', `/requests/${ref}`],
      ],
      width,
      problems,
    );
    await owner.context().close();
    expect(problems, problems.join('\n')).toEqual([]);
  });
}
