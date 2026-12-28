// Projects, "Your work" and follow-ups, clicked the way people use them (staging only):
// a project created inline during a brief, adding a request from a project page, the project page itself, "Ask for an
// update" and the assignee seeing it, the quiet nudge, the right column on Home, brief and request pages, the phone
// "Your work" sheet, filters on My requests, each role's view, the quiet threshold setting and the keyboard path.
import { expect, test } from '@playwright/test';
import { BASE, KEY, day, P, pageAs } from './helpers.mjs';

test.describe.configure({ mode: 'serial' });
const H = { 'x-requested-with': 'mrp' };
const state = { project: '', quiet: '', inProject: '' };

const settle = async (page) => {
  await expect(page.locator('main .page-loading')).toHaveCount(0);
  await expect(page.locator('main .tcard.ph, #rail .wk-loading')).toHaveCount(0);
};
const cont = (page) => page.getByRole('button', { name: /^Continue/ });
const rail = (page) => page.locator('#rail');

/** Make a submitted request through the API (as its requester), optionally in a project. */
async function submitted(page, { type = 'copywriting', title, project, brief = {} }) {
  const r = page.context().request;
  const { request } = await (
    await r.post('/api/requests', { headers: H, data: { type_id: type, title, ...(project ? { project } : {}) } })
  ).json();
  const res = await r.patch(`/api/requests/${request.ref}`, {
    headers: H,
    data: {
      due_date: day(20),
      brief: {
        objective: 'Fictional request for the end-to-end tests.',
        audience: ['Workplaces'],
        copy_for: 'email',
        scope: 'new',
        ...brief,
      },
    },
  });
  expect(res.ok(), 'save the brief').toBeTruthy();
  const s = await r.post(`/api/requests/${request.ref}/actions/submit`, { headers: H, data: {} });
  expect(s.ok(), 'submit').toBeTruthy();
  return request.ref;
}
/** Staging only: move a request's history back so it looks quiet (CI key). */
async function age(page, ref, days) {
  const res = await page.context().request.post('/__staging/age', { headers: { 'x-staging-key': KEY }, data: { ref, days } });
  expect(res.ok(), `age ${ref}`).toBeTruthy();
}

test('a project is created inline during a brief, and the brief still takes under 5 minutes', async ({ browser }) => {
  test.setTimeout(400_000);
  const page = await pageAs(browser, P.sam);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await settle(page);
  // The right column is there on Home, empty but welcoming.
  await expect(rail(page).getByRole('heading', { name: 'Your work' })).toBeVisible();
  const t0 = Date.now();
  const typing = { chars: 0, paced: 0, clicks: 0 };
  const type = async (loc, text) => {
    await page.waitForTimeout(500);
    await loc.click();
    await loc.pressSequentially(text, { delay: 150 });
    typing.chars += text.length;
    typing.paced += 0.5 + text.length * 0.15;
    typing.clicks++;
  };
  const click = async (loc) => {
    await page.waitForTimeout(500);
    await loc.click();
    typing.paced += 0.5;
    typing.clicks++;
  };
  const read = async () => {
    await page.waitForTimeout(2000);
    typing.paced += 2;
  };
  await read();
  await type(page.locator('#need'), 'flyer for back to school night');
  await click(page.locator('#need-list [role="option"]').first());
  await page.waitForURL(/\/edit$/);
  const ref = page.url().match(/MR-\d+/)[0];
  await read();
  // The brief takes the full width: "Your work" is a drawer here (the button), not a column.
  await expect(rail(page)).toBeHidden();
  const card = page.locator('[data-profile-card]');
  // The first time only: confirm the details (afterwards the box is one collapsed line).
  const confirm = card.getByRole('button', { name: 'These are right' });
  if (await confirm.count()) await click(confirm);
  // "Part of a project?" → New project… → name and date inline → Create project.
  await page.locator('#f-project').selectOption('__new');
  typing.clicks++;
  await type(page.locator('#f-pname'), 'Back-to-school 2027');
  await click(page.getByRole('button', { name: 'Create project' }));
  await expect(page.locator('#f-project option:checked')).toHaveText('Back-to-school 2027');
  await page.getByRole('button', { name: /^Your work/ }).click();
  await expect(page.getByRole('dialog', { name: 'Your work' }).locator('.wk-proj', { hasText: 'Back-to-school 2027' })).toBeVisible();
  await page.keyboard.press('Escape');
  typing.clicks += 2;
  await type(
    page.locator('#f-objective'),
    'Parents at back-to-school night ask how the phone-free day works. Give them a simple flyer that explains the pouch routine and who to contact, so they feel confident supporting it at home.',
  );
  await click(page.locator('label.chip', { hasText: 'Parents & families' }));
  await click(cont(page));
  await read();
  await click(page.locator('label.choice', { hasText: 'Flyer' }));
  await click(page.locator('label.chip', { hasText: 'Printed' }));
  await click(page.locator('label.choice', { hasText: 'No, please write it' }));
  await click(cont(page));
  await read();
  // The outline is on the Message step now.
  await type(page.locator('#f-sections'), 'How the pouch works, what a normal day looks like, what to do in an emergency, who to contact.');
  await type(page.locator('#f-key_message'), 'A phone-free day is simple, and here is how it works for your child.');
  await type(page.locator('#f-must_include'), 'School logo next to the Yondr logo. Contact line for the front office. No prices.');
  await click(cont(page));
  await read();
  await click(cont(page)); // Examples: none
  await read();
  await click(page.locator('.due-chips .chip').filter({ hasText: 'In 2 weeks' }));
  await type(page.locator('#f-due_reason'), 'Back-to-school night');
  await click(cont(page));
  await read();
  // The summary names the project; timing and what happens next are here at the end, not in a side column.
  await expect(page.getByRole('article', { name: 'The brief' })).toContainText('Back-to-school 2027');
  await expect(page.getByRole('heading', { name: 'After you submit' })).toBeVisible();
  await expect(page.locator('.bd-sec[data-sec="references"] .bd-none')).toHaveText('None added');
  await click(page.locator('[data-submit]'));
  await page.waitForURL(/\/submitted$/);
  const seconds = (Date.now() - t0) / 1000;
  const slower = Math.max(0, seconds - typing.paced) + typing.chars * 0.3 + typing.clicks + 7 * 4;
  console.log(
    `TIME-TO-SUBMIT-WITH-PROJECT ${JSON.stringify({ seconds: Math.round(seconds), slower_typist_seconds: Math.round(slower), ...typing, ref })}`,
  );
  expect(seconds).toBeLessThan(300);
  expect(slower).toBeLessThan(300);
  const r = (await (await page.context().request.get(`/api/requests/${ref}`)).json()).request;
  expect(r.project_name).toBe('Back-to-school 2027');
  state.project = r.project_ref;
  state.inProject = ref;
  await page.context().close();
});

test('from the project page: progress, requests, timeline, edit, and "Add a request to this project"', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/projects');
  await settle(page);
  await page.getByRole('link', { name: 'Back-to-school 2027' }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Back-to-school 2027' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Project progress' })).toContainText('0 of 1 request done');
  await expect(page.locator('.rcard', { hasText: 'Flyer for back to school night' })).toBeVisible();
  await expect(page.locator('.timeline')).toContainText('submitted for approval');
  // Edit: a shared goal, a date and an audience, which new requests start with.
  await page.getByRole('button', { name: 'Edit' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.locator('#dlg-pdate').fill(day(45));
  await dlg.locator('#dlg-pdesc').fill('Help families get ready for a phone-free school year.');
  await dlg.locator('label.chip', { hasText: 'Parents & families' }).click();
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.proj-desc')).toHaveText('Help families get ready for a phone-free school year.');
  // Add a request: the type picker says which project, the draft starts with the project's goal and audience.
  await page.getByRole('link', { name: 'Add a request to this project' }).click();
  await expect(page.locator('.project-banner')).toContainText('Back-to-school 2027');
  await page.getByRole('link', { name: /^Copywriting/ }).click();
  await page.waitForURL(/\/edit$/);
  await expect(page.locator('#f-project option:checked')).toHaveText('Back-to-school 2027');
  await expect(page.locator('#f-objective')).toHaveValue('Help families get ready for a phone-free school year.');
  await expect(page.locator('label.chip', { hasText: 'Parents & families' }).locator('input')).toBeChecked();
  await page.locator('#f-title').fill('Parent email for open house');
  await cont(page).click();
  await page.locator('label.choice', { hasText: 'Email' }).first().click();
  await page.locator('label.choice', { hasText: 'Write it new' }).click();
  await cont(page).click(); // → Message
  await cont(page).click(); // → Examples
  await cont(page).click(); // → Timing
  await expect(page.locator('#f-due_reason')).toHaveValue(/Back-to-school 2027/);
  await page.locator('.due-chips .chip').filter({ hasText: 'In a month' }).click();
  await cont(page).click(); // → Summary
  await page.locator('[data-submit]').click();
  await page.waitForURL(/\/submitted$/);
  await page.goto(`/projects/${state.project}`);
  await expect(page.getByRole('region', { name: 'Project progress' })).toContainText('0 of 2 requests done');
  await page.context().close();
});

test('a quiet request offers "Ask for an update"; whoever has it sees the follow-up and answers it', async ({ browser }) => {
  // Sam's request in Morgan's hands, with nothing new for 8 days.
  const sam = await pageAs(browser, P.sam);
  await sam.setViewportSize({ width: 1440, height: 900 });
  state.quiet = await submitted(sam, { title: 'Quiet one-liner' });
  // Calendar days back: enough to be past the quiet threshold even across holidays (Christmas to New Year is closed).
  await age(sam, state.quiet, 21);
  await sam.goto('/');
  await settle(sam);
  // Home's card and the right column say it has gone quiet.
  await expect(rail(sam).locator('.wk-row', { hasText: 'Quiet one-liner' })).toContainText(/No update for \d+ days/);
  await sam.goto(`/requests/${state.quiet}`);
  const nudge = sam.getByRole('region', { name: 'Your next step' });
  await expect(nudge).toContainText(/No update for \d+ working days/);
  await nudge.getByRole('button', { name: /Ask for an update/ }).click();
  const dlg = sam.getByRole('dialog');
  await dlg.locator('#dlg-note').fill('Any news on this one?');
  await dlg.getByRole('button', { name: 'Ask for an update' }).click();
  await expect(sam.locator('.msg.followup')).toContainText('Any news on this one?');
  await expect(sam.locator('.msg-tag.followup')).toHaveText(/Asked for an update/);
  // Once a day: a second ask is refused politely.
  const again = await sam.context().request.post(`/api/requests/${state.quiet}/actions/follow_up`, { headers: H, data: {} });
  expect(again.status()).toBe(429);
  await sam.context().close();

  // Morgan (the approver has it): the bell, the right column and the request all say so; a reply answers it.
  const morgan = await pageAs(browser, P.morgan);
  await morgan.setViewportSize({ width: 1440, height: 900 });
  await morgan.goto('/');
  await settle(morgan);
  // For the approver, approving comes first; the follow-up is flagged in the conversation and in the bell.
  const row = rail(morgan).locator('.pinned .wk-row', { hasText: 'Quiet one-liner' });
  await expect(row).toContainText('Approve or decline');
  await morgan.locator('.y-sb [data-y-id="notifications"]').click();
  await expect(morgan.locator('[data-inbox]')).toContainText('asked for an update');
  await morgan.keyboard.press('Escape');
  await row.getByRole('link').click();
  await expect(morgan.locator('.msg.followup')).toContainText('Any news on this one?');
  await morgan.locator('#composer-text').fill('Looking at it today, sorry for the wait.');
  await morgan.locator('[data-composer] button[type="submit"]').click();
  await expect(morgan.getByText('Looking at it today').first()).toBeVisible();
  const r = (await (await morgan.context().request.get(`/api/requests/${state.quiet}`)).json()).request;
  expect(r.followup_open).toBe(false);
  await morgan.context().close();
});

test('marketing: their column shows follow-ups and overdue work, and All projects filters by requester and status', async ({ browser }) => {
  // Sam's copywriting request in the project goes to Casey (default for copywriting on staging) once approved.
  const morgan = await pageAs(browser, P.morgan);
  const ok = await morgan.context().request.post(`/api/requests/${state.quiet}/actions/approve`, { headers: H, data: {} });
  expect(ok.ok()).toBeTruthy();
  await morgan.context().close();
  const sam = await pageAs(browser, P.sam);
  // Calendar days back: enough to be past the quiet threshold even across holidays (Christmas to New Year is closed).
  await age(sam, state.quiet, 21);
  await sam.context().request.post(`/api/requests/${state.quiet}/actions/follow_up`, { headers: H, data: { note: 'Checking in again.' } });
  await sam.context().close();

  const casey = await pageAs(browser, P.casey);
  await casey.setViewportSize({ width: 1440, height: 900 });
  await casey.goto('/');
  await settle(casey);
  await expect(rail(casey).locator('.pinned')).toContainText('Quiet one-liner');
  await expect(rail(casey).locator('.pinned')).toContainText('Reply to follow-up');
  // The request says so at the top, and "Post an update" goes straight to the composer; a reply answers it.
  await rail(casey).locator('.pinned .wk-row', { hasText: 'Quiet one-liner' }).getByRole('link').click();
  const move = casey.getByRole('region', { name: 'Your next step' });
  await expect(move).toContainText('asked for an update');
  await move.getByRole('button', { name: /Post an update/ }).click();
  await expect(casey.locator('#composer-text')).toBeFocused();
  await casey.locator('#composer-text').fill('First draft by Friday.');
  await casey.locator('[data-composer] button[type="submit"]').click();
  // Answered: the next step is starting the work.
  await expect(casey.getByRole('region', { name: 'Your next step' })).toContainText('yours to start');
  await casey.goto('/');
  await settle(casey);
  await casey.getByRole('link', { name: 'Projects', exact: true }).click();
  await casey.locator('main .tabs').getByRole('link', { name: 'All projects' }).click();
  await expect(casey.getByRole('region', { name: 'All projects' })).toContainText('Back-to-school 2027');
  await casey.locator('#pf-owner').selectOption(P.sam);
  await expect(casey.getByRole('region', { name: 'All projects' })).toContainText('Back-to-school 2027');
  await casey.locator('#pf-status').selectOption('done');
  await expect(casey.getByText('No projects match')).toBeVisible();
  await casey.locator('#pf-status').selectOption('open');
  await casey.getByRole('link', { name: 'Back-to-school 2027' }).click();
  await expect(casey.getByRole('heading', { level: 1, name: 'Back-to-school 2027' })).toBeVisible();
  await expect(casey.getByRole('link', { name: 'Add a request to this project' })).toHaveCount(0);
  // The work queue still works.
  await casey.goto('/queue');
  await expect(casey.getByRole('heading', { name: /Work queue/ })).toBeVisible();
  await casey.context().close();

  // A requester who doesn't own it can't see it.
  const jo = await pageAs(browser, P.jo);
  expect((await jo.context().request.get(`/api/projects/${state.project}`)).status()).toBe(404);
  await jo.context().close();
});

test('My requests: stage chips, the project filter and search; moving a request into a project', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  await page.goto('/requests');
  await settle(page);
  await page.getByRole('button', { name: 'In progress', exact: true }).click();
  await expect(page.getByRole('button', { name: 'In progress', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.g-row', { hasText: 'Quiet one-liner' })).toBeVisible();
  await page.locator('#f-project').selectOption({ label: 'Back-to-school 2027' });
  await expect(page.locator('.g-row', { hasText: 'Quiet one-liner' })).toHaveCount(0);
  await expect(page.locator('.g-row', { hasText: 'Flyer for back to school night' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear' }).click();
  await page.locator('#f-q').fill('Quiet');
  await expect(page.locator('.g-row')).toHaveCount(1);
  // Into the project from the request page.
  await page.locator('.g-row', { hasText: 'Quiet one-liner' }).getByRole('link', { name: 'Quiet one-liner' }).click();
  await page.getByRole('button', { name: 'Add to a project' }).click();
  await page.getByRole('dialog').locator('#dlg-project').selectOption({ label: 'Back-to-school 2027' });
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.rq-proj')).toHaveText(/Back-to-school 2027/);
  await page.context().close();
});

test('the phone "Your work" sheet opens, lists projects, and closes with Esc', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await settle(page);
  await expect(rail(page)).toBeHidden();
  const btn = page.getByRole('button', { name: /^Your work/ });
  await btn.click();
  const sheet = page.getByRole('dialog', { name: 'Your work' });
  await expect(sheet).toBeVisible();
  await expect(sheet.locator('.wk-proj', { hasText: 'Back-to-school 2027' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(btn).toBeFocused();
  // A link in the sheet goes to the project and closes the sheet.
  await btn.click();
  await page.getByRole('dialog', { name: 'Your work' }).getByRole('link', { name: 'Open project' }).first().click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Your work' })).toHaveCount(0);
  await page.context().close();
});

test('the quiet threshold is a process setting admins change (leads see it)', async ({ browser }) => {
  const owner = await pageAs(browser, P.owner);
  await owner.goto('/admin/process');
  const input = owner.getByRole('spinbutton', { name: /Working days without an update/ });
  await expect(input).toHaveValue('5');
  await input.fill('7');
  await input.press('Tab');
  await expect(owner.getByText(/Working days without an update.*: 7/)).toBeVisible();
  await input.fill('5');
  await input.press('Tab');
  await expect(owner.getByText(/Working days without an update.*: 5/)).toBeVisible();
  await owner.context().close();
  const lee = await pageAs(browser, P.lead);
  await lee.goto('/admin/process');
  await expect(lee.getByRole('spinbutton', { name: /Working days without an update/ })).toBeDisabled();
  await lee.context().close();
});

test('keyboard only: Your work → a project → add a request with the project chosen', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto('/');
  await settle(page);
  await page.getByRole('button', { name: /^Your work/ }).focus();
  await page.keyboard.press('Enter');
  const sheet = page.getByRole('dialog', { name: 'Your work' });
  await expect(sheet).toBeVisible();
  const link = sheet.locator('.wk-proj', { hasText: 'Back-to-school 2027' }).getByRole('link', { name: 'Add a request' });
  await link.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.project-banner')).toBeVisible();
  await page.locator('#pq').focus();
  await page.keyboard.type('poster');
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/edit$/);
  await expect(page.locator('#f-project option:checked')).toHaveText('Back-to-school 2027');
  // The project choice is a plain select: arrow keys change it, and "No project" is one key away.
  await page.locator('#f-project').focus();
  await page.keyboard.press('Home');
  await expect(page.locator('#f-project')).toHaveValue('');
  await page.keyboard.press('End');
  await expect(page.locator('#f-project')).toHaveValue('__new');
  await expect(page.locator('#f-pname')).toBeFocused();
  await page.keyboard.type('Cafeteria refresh');
  await page.keyboard.press('Enter');
  await expect(page.locator('#f-project option:checked')).toHaveText('Cafeteria refresh');
  await page.context().close();
});

test('nothing here is reachable by people outside it (API)', async () => {
  const { request } = await import('@playwright/test');
  const anon = await request.newContext({
    baseURL: BASE,
    ...(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {}),
  });
  expect((await anon.get('/api/work')).status()).toBe(401);
  expect((await anon.get('/api/projects')).status()).toBe(401);
  await anon.dispose();
});
