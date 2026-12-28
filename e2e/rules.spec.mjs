// The approval and ownership rules (December 2026): who may approve, who may start and deliver assigned work, the
// process settings and deactivated people. The Worker enforces each rule; where the UI shows it, we check that too.
import { expect, test } from '@playwright/test';
import { day, P, pageAs } from './helpers.mjs';

test.describe.configure({ mode: 'serial' });

const H = { 'x-requested-with': 'mrp' };
const BRIEF = {
  objective: 'Help sales win districts in the spring.',
  audience: ['Schools (K-12)'],
  purpose: 'sales',
  adapt_existing: 'no',
  file_format: 'PowerPoint',
};

/** A presentation request by `page`'s person (routed to Dana on staging), with these fields. */
async function presentation(page, fields = {}) {
  const r = page.context().request;
  const { request } = await (await r.post('/api/requests', { headers: H, data: { type_id: 'presentation' } })).json();
  const res = await r.patch(`/api/requests/${request.ref}`, {
    headers: H,
    data: { title: 'E2E rules deck', due_date: day(30), brief: BRIEF, ...fields },
  });
  return { ref: request.ref, res };
}
const act = (page, ref, action, data = {}) => page.context().request.post(`/api/requests/${ref}/actions/${action}`, { headers: H, data });

test('only people marked as approvers can be chosen to approve', async ({ browser }) => {
  const sam = await pageAs(browser, P.sam);
  // Kai is a requester, not an approver: refused. Riley is an approver: fine.
  const { ref } = await presentation(sam);
  const res = await sam.context().request.patch(`/api/requests/${ref}`, { headers: H, data: { approver_email: P.kai } });
  expect(res.status()).toBe(400);
  expect((await res.json()).error).toMatch(/isn’t set up to approve/);
  const ok = await sam.context().request.patch(`/api/requests/${ref}`, { headers: H, data: { approver_email: P.riley } });
  expect(ok.status()).toBe(200);
  // The brief says who approves as information (nobody is asked "who approves this").
  await sam.goto(`/requests/${ref}/edit`);
  await sam.getByRole('button', { name: /Timing/ }).click();
  await expect(sam.locator('[data-approver-info]')).toContainText('Riley Director');
  await expect(sam.locator('#f-approver_email')).toHaveCount(0);
  await sam.context().close();
});

test('marketing can’t start or send for review work assigned to someone else; the assignee can', async ({ browser }) => {
  const sam = await pageAs(browser, P.sam);
  const { ref } = await presentation(sam); // approver: Sam's manager, Morgan
  expect((await act(sam, ref, 'submit')).ok()).toBeTruthy();
  await sam.context().close();
  const morgan = await pageAs(browser, P.morgan);
  const approved = await (await act(morgan, ref, 'approve')).json();
  expect(approved.request.assignee_email).toBe(P.dana);
  await morgan.context().close();

  const casey = await pageAs(browser, P.casey);
  await casey.goto(`/requests/${ref}`);
  await expect(casey.getByRole('heading', { name: 'E2E rules deck' })).toBeVisible();
  await expect(casey.locator('[data-act="start"]')).toHaveCount(0);
  expect((await act(casey, ref, 'start', { estimated_date: day(10) })).status()).toBe(409);
  await casey.context().close();

  const dana = await pageAs(browser, P.dana);
  await dana.goto(`/requests/${ref}`);
  await expect(dana.locator('[data-act="start"]').first()).toBeVisible();
  expect((await act(dana, ref, 'start', { estimated_date: day(10) })).ok()).toBeTruthy();
  await dana.context().close();
});

test('process settings: leads see them, admins change them, and they take effect', async ({ browser }) => {
  const lee = await pageAs(browser, P.lead);
  const seen = await (await lee.context().request.get('/api/admin/process')).json();
  expect(seen.can_edit).toBe(false);
  expect(Object.fromEntries(seen.settings.map((s) => [s.key, s.value]))).toEqual({
    leads_skip_approval: true,
    complete_without_acceptance: true,
    stale_days: 5,
    // Final review (the daily veto): off, nobody named (e2e/final-review.spec.mjs covers it).
    final_reviewers: [],
    final_review_timezone: 'America/New_York',
    final_review_send_hour: 17,
    final_review_close_hour: 9,
    // Approver by vertical: nobody named, managers approve (e2e/vertical-approvers.spec.mjs covers it).
    vertical_approvers: {},
    second_approvers: {},
    // The marketing task framework: nobody named in the teams yet, 6 hours a day, no print portal yet.
    team_members_P: [],
    team_members_G: [],
    team_members_B: [],
    team_leads: {},
    team_daily_hours: 6,
    print_portal_url: '',
  });
  expect((await lee.context().request.put('/api/admin/process', { headers: H, data: { leads_skip_approval: false } })).status()).toBe(403);
  await lee.goto('/admin/process');
  await expect(lee.getByRole('switch', { name: /skip approval/ })).toBeDisabled();
  await lee.context().close();

  // Dana's in-production deck from the previous test: "Mark delivered" follows the setting.
  const owner = await pageAs(browser, P.owner);
  await owner.goto('/admin/process');
  const sw = owner.getByRole('switch', { name: /mark work delivered/ });
  await expect(sw).toBeChecked();
  await sw.locator('xpath=..').click(); // the visible switch (its label) over the checkbox
  await expect(sw).not.toBeChecked();
  const dana = await pageAs(browser, P.dana);
  const mine = await (await dana.context().request.get('/api/requests?scope=assigned&status=in_progress')).json();
  const ref = mine.items[0].ref;
  expect((await (await dana.context().request.get(`/api/requests/${ref}`)).json()).me.actions).not.toContain('complete');
  expect((await act(dana, ref, 'complete')).status()).toBe(409);
  // Back to the default.
  expect(
    (await owner.context().request.put('/api/admin/process', { headers: H, data: { complete_without_acceptance: true } })).ok(),
  ).toBeTruthy();
  expect((await (await dana.context().request.get(`/api/requests/${ref}`)).json()).me.actions).toContain('complete');
  await dana.context().close();
  await owner.context().close();
});

test('a deactivated person loses their roles and can’t act; a lead reassigns what waited on them', async ({ browser }) => {
  // Kai's request waits on Riley (Kai's manager, an approver).
  const kai = await pageAs(browser, P.kai);
  const { ref } = await presentation(kai);
  expect((await (await act(kai, ref, 'submit')).json()).request.approver_email).toBe(P.riley);
  await kai.context().close();

  const owner = await pageAs(browser, P.owner);
  const off = await owner
    .context()
    .request.put(`/api/admin/people/${encodeURIComponent(P.riley)}`, { headers: H, data: { active: false } });
  expect((await off.json()).people.find((p) => p.email === P.riley)).toMatchObject({ active: 0, is_approver: 0 });

  const riley = await pageAs(browser, P.riley);
  expect((await (await riley.context().request.get('/api/me')).json()).me).toMatchObject({ active: false, is_approver: false });
  expect((await riley.context().request.get(`/api/requests/${ref}`)).status()).toBe(404);
  expect((await act(riley, ref, 'approve')).status()).toBe(403);
  expect((await riley.context().request.post('/api/requests', { headers: H, data: { type_id: 'presentation' } })).status()).toBe(403);
  await riley.context().close();

  // The request is still there; a lead sees the warning and changes the approver in the UI.
  const lee = await pageAs(browser, P.lead);
  await lee.goto(`/requests/${ref}`);
  await expect(lee.getByText('Not set up to approve requests.')).toBeVisible();
  await lee.locator('[data-act="change-approver"]').click();
  await lee.locator('#dlg-approver').selectOption(P.morgan);
  await lee.getByRole('button', { name: 'Change approver' }).click();
  await expect(lee.getByText('Not set up to approve requests.')).toHaveCount(0);
  await lee.context().close();
  const morgan = await pageAs(browser, P.morgan);
  expect((await (await act(morgan, ref, 'approve')).json()).request.status).toBe('approved');
  await morgan.context().close();

  // Put Riley back as they were (the next run resets staging anyway).
  await owner.context().request.put(`/api/admin/people/${encodeURIComponent(P.riley)}`, {
    headers: H,
    data: { active: true, is_approver: true },
  });
  await owner.context().close();
});
