// Round 4 (December 2026), clicked the way people use it: Your profile (directory values read-only, the rest filled in),
// collaborative projects (invite → a collaborator sees and adds; a non-member gets "not found"; remove), Following and
// My requests in three groups with their tags, and the keyboard path through the invite dialog.
import { expect, test } from '@playwright/test';
import { day, P, pageAs } from './helpers.mjs';

test.describe.configure({ mode: 'serial' });
const H = { 'x-requested-with': 'mrp' };
const state = { project: '', ref: '' };

async function settle(page) {
  await expect(page.locator('main .page-loading')).toHaveCount(0);
  await expect(page.locator('main .tcard.ph, #rail .wk-loading')).toHaveCount(0);
}
/** A submitted copywriting request by this page's person (optionally in a project). */
async function submitted(page, title, project) {
  const r = page.context().request;
  const { request } = await (
    await r.post('/api/requests', { headers: H, data: { type_id: 'copywriting', ...(project ? { project } : {}) } })
  ).json();
  await r.patch(`/api/requests/${request.ref}`, {
    headers: H,
    data: {
      title,
      due_date: day(20),
      brief: { objective: 'Invite district leaders to the webinar.', audience: ['Schools (K-12)'], copy_for: 'email', scope: 'new' },
    },
  });
  const s = await r.post(`/api/requests/${request.ref}/actions/submit`, { headers: H, data: {} });
  expect(s.ok(), `submit ${title}: ${await s.text()}`).toBeTruthy();
  return request.ref;
}

test('Your profile: the directory’s details and the vertical are read-only; the department is pre-filled, and region only for Sales', async ({
  browser,
}) => {
  const kai = await pageAs(browser, P.kai);
  await kai.goto('/profile');
  await settle(kai);
  await expect(kai.getByRole('heading', { level: 1, name: 'Your profile' })).toBeVisible();
  const title = kai.locator('[data-pf="title"]');
  await expect(title).toContainText('Partnerships Manager');
  await expect(title).toContainText('From the company directory');
  await expect(title.locator('input')).toHaveCount(0);
  // Kai's vertical is worked out, read-only: none of the four fits, so Inside Team. A correction waits for an admin.
  const vertical = kai.locator('[data-pf="vertical"]');
  await expect(vertical).toContainText('Inside Team');
  await expect(vertical).toContainText('From the staff directory');
  await expect(vertical.locator('select, input')).toHaveCount(0);
  await vertical.getByRole('button', { name: 'Not right? Let us know' }).click();
  await kai.locator('#v-new').selectOption('Entertainment');
  await kai.locator('#v-note').fill('I joined the tours team');
  await kai.locator('[data-v-send]').click();
  await expect(kai.locator('[data-pf="vertical"]')).toContainText('You said your vertical is Entertainment');
  let me = await (await kai.context().request.get('/api/me')).json();
  expect(me.profile.vertical.value).toBe('Inside Team');
  expect(me.profile.vertical_suggestion).toMatchObject({ suggested_vertical: 'Entertainment' });
  await kai.locator('[data-v-withdraw]').click();
  await expect(kai.locator('[data-pf="vertical"]').getByRole('button', { name: 'Not right? Let us know' })).toBeVisible();
  // Department: still Kai's selection, from the same list, pre-filled from the staff directory; no region in Partnerships.
  const dept = kai.getByLabel('Department');
  await expect(dept).toHaveValue('Partnerships');
  await expect(kai.locator('[data-pf="department"]')).toContainText('From the staff directory');
  await expect(kai.locator('[data-pf-region-wrap]')).toBeHidden();
  await kai.getByRole('button', { name: 'Save profile' }).click();
  await expect(kai.getByText('Profile saved.')).toBeVisible();
  me = await (await kai.context().request.get('/api/me')).json();
  expect(me.profile.department).toEqual({ value: 'Partnerships', source: 'you' });
  expect(me.profile.needs_confirm).toBe(false);
  // The picture at the foot of the sidebar opens it, with Email settings in place.
  await kai.goto('/');
  await settle(kai);
  await kai.locator('.y-sb-me').click();
  await expect(kai).toHaveURL(/\/profile$/);
  await expect(kai.getByRole('heading', { name: 'Email settings' })).toBeVisible();
  await kai.context().close();

  // Jo works in Sales: the directory gives the region.
  const jo = await pageAs(browser, P.jo);
  await jo.goto('/profile');
  await settle(jo);
  await expect(jo.locator('[data-pf="region"]')).toContainText('Northeast');
  await expect(jo.locator('[data-pf="vertical"]')).toContainText('Commercial');
  await jo.context().close();
});

test('a collaborative project: the owner invites, a collaborator sees and adds, a non-member gets "not found"', async ({ browser }) => {
  const sam = await pageAs(browser, P.sam);
  await sam.setViewportSize({ width: 1440, height: 900 });
  state.project = (
    await (await sam.context().request.post('/api/projects', { headers: H, data: { name: 'Spring district webinar' } })).json()
  ).project.ref;
  state.ref = await submitted(sam, 'Webinar invite email', state.project);
  // The Projects page explains what a project is and who sees it.
  await sam.goto('/projects');
  await settle(sam);
  await expect(sam.locator('.lede')).toContainText('Only people you invite, and the Marketing team, can see it.');
  await sam.goto(`/projects/${state.project}`);
  await settle(sam);
  const people = sam.getByRole('region', { name: /People/ });
  await expect(people).toContainText('Owner');
  await expect(people).toContainText('Only the person who made a request accepts its work');
  // Invite with the keyboard: the button, the people field, Enter.
  await people.getByRole('button', { name: 'Invite people' }).focus();
  await sam.keyboard.press('Enter');
  const dlg = sam.getByRole('dialog');
  await expect(dlg).toContainText('Projects keep related requests together.');
  await expect(dlg.locator('#inv-email')).toBeFocused();
  await sam.keyboard.type(P.jo);
  await dlg.getByRole('button', { name: 'Invite' }).click();
  await expect(people.locator('.pp', { hasText: 'Jo' })).toContainText('Collaborator');
  await sam.context().close();

  // Jo: told in the bell; sees the project and Sam's request; can comment; can't accept or approve; adds her own.
  const jo = await pageAs(browser, P.jo);
  const inbox = await (await jo.context().request.get('/api/notifications')).json();
  expect(inbox.items.some((n) => n.kind === 'project_invite')).toBe(true);
  await jo.goto(`/projects/${state.project}`);
  await settle(jo);
  await expect(jo.locator('.rcard', { hasText: 'Webinar invite email' })).toBeVisible();
  await expect(jo.getByRole('link', { name: 'Add a request to this project' })).toBeVisible();
  await jo.goto(`/requests/${state.ref}`);
  await expect(jo.locator('[data-collab-note]')).toContainText('only Sam');
  await expect(jo.locator('[data-act="accept"], [data-act="approve"]')).toHaveCount(0);
  const add = await jo.context().request.post('/api/requests', { headers: H, data: { type_id: 'copywriting', project: state.project } });
  expect(add.status()).toBe(201);
  // Following: other people's requests in her projects, grouped In progress · Delivered (no drafts).
  await jo.goto('/requests?scope=watching');
  await settle(jo);
  await expect(jo.locator('[data-group]')).toHaveCount(2);
  const row = jo.locator('[data-group="progress"] .g-row', { hasText: 'Webinar invite email' });
  await expect(row).toContainText('In your project Spring district webinar');
  await expect(row.locator('.stage-tag')).toHaveText('Awaiting approval');
  await jo.context().close();

  // Riley isn't a member and isn't marketing: the project and its requests don't exist for them.
  const riley = await pageAs(browser, P.riley);
  expect((await riley.context().request.get(`/api/projects/${state.project}`)).status()).toBe(404);
  expect((await riley.context().request.get(`/api/requests/${state.ref}`)).status()).toBe(404);
  await riley.goto(`/projects/${state.project}`);
  await expect(riley.getByRole('heading', { name: 'We couldn’t find that project' })).toBeVisible();
  await riley.context().close();

  // Marketing sees every project.
  const dana = await pageAs(browser, P.dana);
  expect((await dana.context().request.get(`/api/projects/${state.project}`)).status()).toBe(200);
  await dana.context().close();
});

test('the owner removes a collaborator; then it is gone for them', async ({ browser }) => {
  const sam = await pageAs(browser, P.sam);
  await sam.goto(`/projects/${state.project}`);
  await settle(sam);
  await sam.getByRole('button', { name: /^Remove Jo/ }).click();
  await sam.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(sam.locator('.pp', { hasText: 'Jo' })).toHaveCount(0);
  await sam.context().close();
  const jo = await pageAs(browser, P.jo);
  expect((await jo.context().request.get(`/api/projects/${state.project}`)).status()).toBe(404);
  expect((await jo.context().request.get(`/api/requests/${state.ref}`)).status()).toBe(404);
  await jo.context().close();
});

test('My requests: Drafts · In progress · Delivered, each with where it is', async ({ browser }) => {
  const sam = await pageAs(browser, P.sam);
  await sam.context().request.post('/api/requests', { headers: H, data: { type_id: 'copywriting', title: 'A draft for the groups' } });
  await sam.goto('/requests');
  await settle(sam);
  for (const g of ['Drafts', 'In progress', 'Delivered'])
    await expect(sam.getByRole('heading', { level: 2, name: new RegExp(`^${g}`) })).toBeVisible();
  await expect(sam.locator('[data-group="drafts"] .g-row', { hasText: 'A draft for the groups' })).toBeVisible();
  await expect(sam.locator('[data-group="progress"] .g-row', { hasText: 'Webinar invite email' }).locator('.stage-tag')).toHaveText(
    'Awaiting approval',
  );
  // Home and Your work use the same words.
  await sam.setViewportSize({ width: 1440, height: 900 });
  await sam.goto('/');
  await settle(sam);
  await expect(sam.locator('#rail .wk-row', { hasText: 'Webinar invite email' }).locator('.st-chip')).toHaveText('Awaiting approval');
  await sam.context().close();
});
