// The redesigned intake and tracking, clicked the way a person uses it (staging only):
// Home search → suggested type → focused brief → summary → submit (timed, as a realistic person), "Something else",
// the one-time "Confirm your details" card, "In your own words" with suggestions (with and without AI), audiences by
// vertical, autosave and resume, attachments with their purpose (picker and drag-and-drop), drafts deleted only from My
// requests with a double opt-in, editing the summary in place, each role's tracking view, answering a "Waiting on you" question, a phone at 375 px,
// the keyboard-only path, and no endless animations.
import { expect, test } from '@playwright/test';
import { day, P, pageAs } from './helpers.mjs';

test.describe.configure({ mode: 'serial' });
const H = { 'x-requested-with': 'mrp' };
let timedRef = '';

/** A realistic person: 150 ms per character (a fast typist), 0.5 s before each click, 2 s to read each new screen. */
function person(page) {
  const t0 = Date.now();
  const n = { chars: 0, clicks: 0, screens: 0, pacedMs: 0 };
  const wait = (ms) => ((n.pacedMs += ms), page.waitForTimeout(ms));
  return {
    n,
    async type(loc, text) {
      await wait(500);
      await loc.click();
      n.clicks++;
      n.pacedMs += text.length * 150;
      await loc.pressSequentially(text, { delay: 150 });
      n.chars += text.length;
    },
    async click(loc) {
      await wait(500);
      await loc.click();
      n.clicks++;
    },
    read: async () => (n.screens++, wait(2000)),
    seconds: () => (Date.now() - t0) / 1000,
    // The same session for a 40 wpm typist (0.3 s/char, 1 s/click, 4 s/screen), plus the real waiting time.
    slower(s) {
      return Math.max(0, s - n.pacedMs / 1000) + n.chars * 0.3 + n.clicks + n.screens * 4;
    },
  };
}

async function settle(page) {
  await expect(page.locator('main .page-loading')).toHaveCount(0);
  await expect(page.locator('main .tcard.ph, main .skel, #rail .wk-loading')).toHaveCount(0);
}
const cont = (page) => page.getByRole('button', { name: /^Continue/ });
async function statusOf(page, ref) {
  const res = await page.context().request.get(`/api/requests/${ref}`);
  return res.ok() ? (await res.json()).request.status : `HTTP ${res.status()}`;
}
/** Nothing on the page loops forever once it has loaded (spinners are gone by then). */
async function noEndlessAnimations(page, label) {
  const loops = await page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => a.effect?.getComputedTiming().iterations === Infinity)
      .map((a) => a.effect?.target?.className || a.animationName || 'animation'),
  );
  expect(loops, `${label}: endless animations`).toEqual([]);
}

test('a new employee finds the right type from Home and submits a good brief in under 5 minutes', async ({ browser }) => {
  test.setTimeout(400_000);
  const page = await pageAs(browser, P.sam);
  await page.goto('/');
  await settle(page);
  await noEndlessAnimations(page, 'home');
  const h = person(page);
  await h.read();

  // Search by intent: the suggestions list the right type first, and "Something else" last.
  await h.type(page.locator('#need'), 'flyer for back to school night');
  const options = page.locator('#need-list [role="option"]');
  await expect(options.first()).toContainText('One-pager, brochure or sell sheet');
  await expect(options.last()).toContainText('Something else');
  await h.click(options.first());
  await page.waitForURL(/\/requests\/MR-\d+\/edit$/);
  timedRef = page.url().match(/MR-\d+/)[0];
  await expect(page.locator('#f-title')).toHaveValue('Flyer for back to school night');
  await expect(page.getByText(/Step 1 of 6/)).toBeVisible();
  await expect(page.getByText(/About \d+ min left/)).toBeVisible();
  await noEndlessAnimations(page, 'brief');
  await h.read();

  // Goal: the first time, Sam checks the details the directory filled in (one click), then says it in their own words.
  const card = page.locator('[data-profile-card]');
  if (await card.count()) {
    await expect(card).toContainText('From the company directory');
    await expect(card).toContainText('Education');
    await h.click(card.getByRole('button', { name: 'These are right' }));
    // Confirmed: the box stays as one line (open it any time), so it takes little space.
    await expect(card.locator('[data-pc-toggle]')).toHaveAttribute('aria-expanded', 'false');
    await expect(card).toContainText('Manager: Morgan Manager');
  }
  await h.type(
    page.locator('#f-objective'),
    'Parents at back-to-school night ask how the phone-free day works. I need a simple flyer that explains the pouch routine and who to contact, so they feel confident supporting it at home.',
  );
  // Sam works in Education: those audiences come first, the rest one click away.
  await expect(page.locator('[data-field="audience"]')).toContainText('For Education');
  await expect(page.locator('[data-field="audience"] label.chip', { hasText: 'Investors' })).toHaveCount(0);
  await h.click(page.locator('label.chip', { hasText: 'Parents & families' }));
  await h.click(cont(page));
  await h.read();
  // Details
  await h.click(page.locator('label.choice', { hasText: 'Flyer' }));
  await h.click(page.locator('label.chip', { hasText: 'Printed' }));
  await h.type(page.locator('#f-print_qty'), '300');
  await h.click(page.locator('label.choice', { hasText: 'No, please write it' }));
  await h.click(cont(page));
  await h.read();
  // Message
  // The outline is on the Message step now.
  await h.type(
    page.locator('#f-sections'),
    'How the pouch works, what a normal day looks like, what to do in an emergency, who to contact.',
  );
  await h.type(page.locator('#f-key_message'), 'A phone-free day is simple, and here is how it works for your child.');
  await h.type(page.locator('#f-must_include'), 'School logo next to the Yondr logo. Contact line for the front office. No prices.');
  await h.click(cont(page));
  await h.read();
  // Examples (before Timing): skip.
  await h.click(cont(page));
  await h.read();
  // Timing: "When do you need this by?", why; nobody is asked who approves: Sam's manager does.
  await expect(page.getByText('When do you need this by?')).toBeVisible();
  await h.click(page.locator('.due-chips .chip').filter({ hasText: 'In 2 weeks' }));
  await h.type(page.locator('#f-due_reason'), 'Back-to-school night');
  await expect(page.locator('#f-approver_email')).toHaveCount(0);
  await expect(page.locator('[data-approver-info]')).toContainText('Morgan Manager, your manager,');
  await expect(page.locator('#f-department')).toHaveCount(0);
  await h.click(cont(page));
  await h.read();
  // Summary: the readable brief, then submit.
  const doc = page.getByRole('article', { name: 'The brief' });
  for (const sec of ['Goal', 'Audience', 'Deliverables', 'Key message and must-haves', 'Deadline', 'Approvals and people', 'Requested by'])
    await expect(doc.getByRole('heading', { name: sec })).toBeVisible();
  await expect(doc).toContainText('Back-to-school night');
  await expect(doc.locator('[data-sec="requester"]')).toContainText('Education');
  await expect(doc.locator('[data-sec="requester"]')).toContainText('West');
  await h.click(page.locator('[data-submit]'));
  await page.waitForURL(new RegExp(`/requests/${timedRef}/submitted$`));
  const seconds = h.seconds();
  await expect(page.getByRole('heading', { name: 'Your request is in' })).toBeVisible();
  await expect(page.getByText('Morgan Manager').first()).toBeVisible();
  const slower = h.slower(seconds);
  console.log(
    `TIME-TO-SUBMIT ${JSON.stringify({ seconds: Math.round(seconds), slower_typist_seconds: Math.round(slower), ...h.n, ref: timedRef })}`,
  );
  expect(seconds).toBeLessThan(300);
  expect(slower).toBeLessThan(300);
  expect(await statusOf(page, timedRef)).toBe('pending_approval');
  // The request keeps who asked and from where, as it was at submit.
  const snap = (await (await page.context().request.get(`/api/requests/${timedRef}`)).json()).request;
  expect(snap).toMatchObject({
    requester_vertical: 'Education',
    requester_region: 'West',
    requester_manager: P.morgan,
    approver_email: P.morgan,
  });

  // The page recorded the time on the brief; the report shows it (owner).
  const owner = await pageAs(browser, P.owner);
  const rep = await (await owner.context().request.get('/api/reports')).json();
  expect(rep.kpis.briefs_timed).toBeGreaterThanOrEqual(1);
  expect(rep.kpis.median_brief_active_minutes).toBeGreaterThan(0);
  await owner.goto('/reports');
  await expect(owner.getByText('Time to submit a brief')).toBeVisible();
  await owner.context().close();

  // "Track this request" opens the request page with the tracker.
  await page.getByRole('link', { name: 'Track this request' }).click();
  await expect(page.getByRole('navigation', { name: 'Progress' })).toContainText('Submitted');
  await expect(page.getByText('Waiting for Morgan Manager to approve')).toBeVisible();
  await page.context().close();
});

test('"Something else" from Home, and "Make another request"', async ({ browser }) => {
  const page = await pageAs(browser, P.kai);
  await page.goto('/');
  await settle(page);
  await page.getByRole('link', { name: /^Something else/ }).click();
  await page.waitForURL(/\/edit$/);
  const ref = page.url().match(/MR-\d+/)[0];
  await page.locator('#f-title').fill('Help with a partner newsletter blurb');
  await page.locator('#f-objective').fill('A partner asked for a short blurb about us for their member newsletter.');
  await page.locator('label.chip', { hasText: 'Partners & distributors' }).click();
  await cont(page).click();
  await page.locator('#f-description').fill('About 100 words and our logo, in their template.');
  // No new photos or video, so no media release (README "Media releases").
  await page
    .locator('[data-field="new_media"] label.choice')
    .filter({ has: page.locator('input[value="no"]') })
    .click();
  await expect(page.locator('#media-release')).toHaveCount(0);
  await cont(page).click(); // → Message
  await cont(page).click(); // → Examples
  await cont(page).click(); // → Timing
  await page.locator('.due-chips .chip').filter({ hasText: 'In a month' }).click();
  await cont(page).click(); // → Summary
  await page.locator('[data-submit]').click();
  await page.waitForURL(/\/submitted$/);
  expect(await statusOf(page, ref)).toBe('pending_approval');
  await page.getByRole('link', { name: 'Make another request' }).click();
  await expect(page.getByRole('heading', { name: 'What do you need from Marketing?' })).toBeVisible();
  await page.context().close();
});

test('"In your own words": one box, suggestions to use, edit or skip; the flow still works if suggestions fail', async ({ browser }) => {
  const page = await pageAs(browser, P.jo);
  await page.goto('/');
  await settle(page);
  await page.getByRole('link', { name: /^One-pager, brochure or sell sheet/ }).click();
  await page.waitForURL(/\/edit$/);
  // Step 1 order: the name, then the one "In your own words" box, then the audience.
  await expect(page.locator('#f-objective')).toBeVisible();
  const order = await page.evaluate(() =>
    [...document.querySelectorAll('[data-stepbody] .fields > [data-field]')].map((e) => e.getAttribute('data-field')),
  );
  expect(order.slice(0, 4)).toEqual(['title', 'project', 'objective', 'audience']);
  await expect(page.getByText('Describe it in your own words')).toHaveCount(0);
  await page
    .locator('#f-objective')
    .fill(
      'Parents at back-to-school night keep asking how the phone-free day works. I need a printed flyer, about 300 copies, explaining the pouch routine and who to contact. Our old one is at https://drive.example.com/folder',
    );
  await page.getByRole('button', { name: 'Suggest answers from this' }).click();
  const list = page.locator('.sg');
  await expect(list.first()).toBeVisible({ timeout: 30_000 });
  // Whatever produced them (Workers AI or the local pass), every suggestion is grounded: nothing about investors etc.
  const text = await page.locator('.suggestions').innerText();
  expect(text).not.toMatch(/Investors|Policymakers/);
  // The box itself is never "suggested" back.
  await expect(page.locator('.sg', { hasText: 'In your own words' })).toHaveCount(0);
  // Jo works in Commercial, so "Parents & families" is under "All audiences": using the suggestion shows it, ticked.
  const audience = page.locator('.sg', { hasText: 'Who is it for' });
  await expect(audience).toContainText('Parents & families');
  await audience.getByRole('button', { name: /^Use suggestion/ }).click();
  await expect(page.locator('.sg', { hasText: 'Who is it for' })).toContainText('Used');
  await expect(page.locator('label.chip', { hasText: 'Parents & families' }).locator('input')).toBeChecked();
  const link = page.locator('.sg', { hasText: 'Links to examples' });
  if (await link.count()) {
    await link.getByRole('button', { name: /^Skip suggestion/ }).click();
    await expect(page.locator('.sg', { hasText: 'Links to examples' })).toContainText('Skipped');
  }
  const editable = page.locator('.sg.new').first();
  if (await editable.count()) await editable.getByRole('button', { name: /^Use and edit suggestion/ }).click();
  if (await page.locator('[data-sg-all]').count()) await page.locator('[data-sg-all]').click();
  await page.context().close();

  // If the suggestion service fails, the person is told and simply answers the questions.
  const p2 = await pageAs(browser, P.jo);
  await p2.route('**/api/assist/brief', (r) =>
    r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Suggestions aren’t available right now."}' }),
  );
  await p2.goto('/new/collateral');
  await p2.waitForURL(/\/edit$/);
  await p2.locator('#f-objective').fill('A flyer for parents about the phone-free day, for back-to-school night.');
  await p2.getByRole('button', { name: 'Suggest answers from this' }).click();
  await expect(p2.getByText('Suggestions aren’t available right now.')).toBeVisible();
  await p2.locator('#f-title').fill('Parent flyer');
  // Jo's vertical's audiences come first; "Show all audiences" reveals the rest.
  await expect(p2.locator('[data-field="audience"]')).toContainText('For Commercial');
  await p2.getByRole('button', { name: 'Show all audiences' }).click();
  await p2.locator('label.chip', { hasText: 'Parents & families' }).click();
  await cont(p2).click();
  await expect(p2.getByText(/Step 2 of 6/)).toBeVisible();
  await p2.context().close();
});

test('drafts autosave and resume from Home; each file says why it is there; drafts are deleted only from My requests, twice confirmed', async ({
  browser,
}) => {
  const page = await pageAs(browser, P.sam);
  await page.goto('/new/presentation');
  await page.waitForURL(/\/edit$/);
  const ref = page.url().match(/MR-\d+/)[0];
  await page.locator('#f-title').fill('Autosave check deck');
  await page.locator('#f-objective').fill('Walk new partners through how a phone-free school day works.');
  await expect(page.locator('[data-save]')).toContainText(/Saved/, { timeout: 10_000 });
  // Leave and come back through Home → Drafts → Resume (Home has no delete).
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto('/');
  await settle(page);
  const draft = page.locator('.draft2', { hasText: 'Autosave check deck' });
  await expect(draft.getByRole('button', { name: /Delete/ })).toHaveCount(0);
  await draft.getByRole('link', { name: /^Resume/ }).click();
  await expect(page.locator('#f-objective')).toHaveValue('Walk new partners through how a phone-free school day works.');

  // Step buttons jump straight to Examples; files by the picker and by drag and drop.
  await page.locator('.step-btn', { hasText: 'Examples' }).click();
  await page
    .locator('[data-file-input]')
    .setInputFiles({ name: 'old-deck-notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  await expect(page.locator('.file-list')).toContainText('old-deck-notes.txt');
  const dt = await page.evaluateHandle(() => {
    const d = new DataTransfer();
    d.items.add(new File(['logo'], 'partner-logo.png', { type: 'image/png' }));
    return d;
  });
  await page.locator('[data-drop]').dispatchEvent('dragover', { dataTransfer: dt });
  await page.locator('[data-drop]').dispatchEvent('drop', { dataTransfer: dt });
  await expect(page.locator('.file-list')).toContainText('partner-logo.png');
  // Each file asks why it's here; "Other" needs a note. Continue says so until it's answered.
  await cont(page).click();
  await expect(page.locator('.file-list .error-text:not([hidden])').first()).toContainText('Say why you’re adding this file.');
  const logo = page.locator('.file-list li', { hasText: 'partner-logo.png' });
  await logo.getByLabel(/Why are you adding it/).selectOption('use');
  await logo.getByLabel(/Note/).fill('Put it next to our logo on the cover');
  await expect(page.locator('[data-save]')).toContainText(/Saved/, { timeout: 10_000 });
  await page.locator('[data-f="reference_links"]').first().fill('https://assets.overyondrdev.com/a/example');
  await page.getByRole('button', { name: 'Add another link' }).click();
  await expect(page.locator('[data-f="reference_links"]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Remove link 2' }).click();
  await page.getByRole('button', { name: 'Remove old-deck-notes.txt' }).click();
  await expect(page.locator('.file-list')).not.toContainText('old-deck-notes.txt');
  const saved = (await (await page.context().request.get(`/api/requests/${ref}`)).json()).files;
  expect(saved.find((f) => f.name === 'partner-logo.png')).toMatchObject({
    purpose: 'use',
    purpose_note: 'Put it next to our logo on the cover',
  });
  // The summary shows it.
  await page.locator('.step-btn', { hasText: 'Summary' }).click();
  await expect(page.getByRole('article', { name: 'The brief' })).toContainText('Use in the design: Put it next to our logo on the cover');
  await page.locator('.step-btn', { hasText: 'Examples' }).click();
  await page.getByRole('button', { name: /^Back/ }).click();
  await expect(page.getByText(/Step 3 of 6/)).toBeVisible();
  // "What would make this brief great" nudges jump to their question.
  await page.getByRole('button', { name: /What would make it stronger/ }).click();
  const tip = page.locator('.tip').first();
  await tip.click();
  await expect(page.locator('main :focus')).toHaveCount(1);
  // No delete inside the brief ("Change type" keeps the draft).
  await expect(page.getByRole('button', { name: /Delete/ })).toHaveCount(0);
  // Delete it from My requests → Drafts: the button, then a dialog that needs "I understand" ticked.
  await page.goto('/requests');
  await settle(page);
  const drafts = page.locator('[data-group="drafts"]');
  await expect(page.locator('[data-group]')).toHaveCount(3);
  await drafts.getByRole('button', { name: 'Delete draft Autosave check deck' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('button', { name: 'Delete draft' }).click();
  await expect(dlg).toBeVisible(); // not ticked yet: nothing happens
  expect(await statusOf(page, ref)).toBe('draft');
  await dlg.getByLabel(/I understand/).check();
  await dlg.getByRole('button', { name: 'Delete draft' }).click();
  await expect(drafts.locator('.g-row', { hasText: 'Autosave check deck' })).toHaveCount(0);
  expect(await statusOf(page, ref)).toBe('HTTP 404');
  // The API refuses a delete without the confirmation.
  const other = (await (await page.context().request.post('/api/requests', { headers: H, data: { type_id: 'copywriting' } })).json())
    .request;
  expect((await page.context().request.delete(`/api/requests/${other.ref}`, { headers: H })).status()).toBe(400);
  expect((await page.context().request.delete(`/api/requests/${other.ref}?confirm=delete`, { headers: H })).status()).toBe(200);
  await page.context().close();
});

test('the summary is edited in place, then submitted', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  await page.goto('/new/copywriting?title=Summary%20edit%20check');
  await page.waitForURL(/\/edit$/);
  await page.locator('#f-objective').fill('Re-engage districts that asked for pricing last spring.');
  await page.locator('label.chip', { hasText: 'Schools (K-12)' }).click();
  await cont(page).click();
  await page.locator('label.choice', { hasText: 'Email' }).first().click();
  await page.locator('label.choice', { hasText: 'Write it new' }).click();
  await cont(page).click();
  await page.locator('#f-key_message').fill('First version');
  await cont(page).click(); // → Examples
  await cont(page).click(); // → Timing
  await page.locator('#f-due_date').fill(day(21));
  await cont(page).click(); // → Summary
  await page.getByRole('button', { name: 'Edit key message and must-haves' }).click();
  await expect(page.getByRole('heading', { name: /Editing: Message/ })).toBeVisible();
  await page.locator('#f-key_message').fill('Second version, edited from the summary');
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('article', { name: 'The brief' })).toContainText('Second version, edited from the summary');
  await page.getByRole('button', { name: 'Edit deadline' }).click();
  await page.locator('.due-chips .chip').filter({ hasText: 'In a month' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.locator('[data-submit]').click();
  await page.waitForURL(/\/submitted$/);
  const ref = page.url().match(/MR-\d+/)[0];
  const r = (await (await page.context().request.get(`/api/requests/${ref}`)).json()).request;
  expect(r.brief.key_message).toBe('Second version, edited from the summary');
  expect(r.due_date).toBe(day(30));
  await page.context().close();
});

test('each role sees where the request stands and their next step; a question waits on the requester, who answers it', async ({
  browser,
}) => {
  // The approver: "Waiting on you" on Home, then approves.
  const morgan = await pageAs(browser, P.morgan);
  await morgan.goto('/');
  await settle(morgan);
  // At this width "Your work" is beside the page: the approval is pinned at its top.
  const card = morgan.locator('#rail .pinned .wk-row', { hasText: 'Flyer for back to school night' });
  await expect(card).toContainText('Approve or decline');
  await card.getByRole('link').click();
  await morgan.locator('[data-act="approve"]').first().click();
  await morgan.getByRole('dialog').locator('button[type="submit"], [data-ok]').last().click();
  await expect.poll(() => statusOf(morgan, timedRef)).toBe('approved');
  await morgan.context().close();

  // Marketing (Dana) picks it up and asks a blocking question.
  const dana = await pageAs(browser, P.dana);
  const r = dana.context().request;
  await r.post(`/api/requests/${timedRef}/actions/assign`, { headers: H, data: { assignee: P.dana } }).catch(() => {});
  const lead = await pageAs(browser, P.lead);
  await lead.context().request.post(`/api/requests/${timedRef}/actions/assign`, { headers: H, data: { assignee: P.dana } });
  await lead.goto(`/requests/${timedRef}`);
  await expect(lead.getByRole('navigation', { name: 'Progress' })).toContainText('Approved');
  await lead.context().close();
  expect((await r.post(`/api/requests/${timedRef}/actions/start`, { headers: H, data: { estimated_date: day(12) } })).ok()).toBeTruthy();
  await dana.goto(`/requests/${timedRef}`);
  await expect(dana.getByRole('navigation', { name: 'Progress' }).locator('[aria-current="step"]')).toContainText('In progress');
  await dana.locator('[data-act="mode"][data-mode="question"]').click();
  await dana.locator('#composer-text').fill('Should the flyer be in Spanish too?');
  const block = dana.locator('[data-q-block]');
  if (await block.count()) await block.check({ force: true });
  await dana.locator('[data-composer] button[type="submit"]').click();
  await expect.poll(() => statusOf(dana, timedRef)).toBe('needs_info');
  await dana.context().close();

  // The requester: Home shows "Answer 1 question"; the request opens on the question with an answer box.
  const sam = await pageAs(browser, P.sam);
  await sam.goto('/');
  await settle(sam);
  const mine = sam.locator('#rail .pinned .wk-row', { hasText: 'Flyer for back to school night' });
  await expect(mine).toContainText('Answer 1 question');
  await mine.getByRole('link').click();
  // On a narrower screen, Home's own card says the same.
  await sam.setViewportSize({ width: 1024, height: 900 });
  await sam.goto('/');
  await settle(sam);
  const card2 = sam.locator('.rcard', { hasText: 'Flyer for back to school night' });
  await card2.getByRole('link', { name: /Answer 1 question/ }).click();
  const move = sam.locator('#your-move');
  await expect(move.getByText('Waiting on you')).toBeVisible();
  await expect(move).toContainText('Should the flyer be in Spanish too?');
  await move.getByLabel('Your answer').fill('Yes please, English on one side and Spanish on the other.');
  await move.getByRole('button', { name: /Send answer/ }).click();
  await expect.poll(() => statusOf(sam, timedRef)).toBe('in_progress');
  await expect(sam.locator('#your-move')).toHaveCount(0);
  await expect(sam.getByText('Yes please, English on one side').first()).toBeVisible();
  await sam.context().close();
});

test('on a phone (375 px): Home, suggestions and the brief fit, with no sideways scroll', async ({ browser }) => {
  const page = await pageAs(browser, P.riley);
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto('/');
  await settle(page);
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(await wide()).toBeLessThanOrEqual(0);
  await page.locator('#need').fill('poster for the cafeteria');
  await expect(page.locator('#need-list [role="option"]').first()).toContainText('Print, signage or packaging');
  await page
    .locator('#need-list [role="option"]')
    .first()
    .tap?.()
    .catch(() => {});
  if (!/\/edit$/.test(page.url())) await page.locator('#need-list [role="option"]').first().click();
  await page.waitForURL(/\/edit$/);
  expect(await wide()).toBeLessThanOrEqual(0);
  await expect(cont(page)).toBeVisible();
  await page.locator('#f-objective').fill('Remind students where the pouch stations are.');
  await page.locator('label.chip', { hasText: 'Schools (K-12)' }).click();
  await cont(page).click();
  await expect(page.getByText(/Step 2 of 6/)).toBeVisible();
  expect(await wide()).toBeLessThanOrEqual(0);
  await page.context().close();
});

test('keyboard only: from the search field to a submitted brief', async ({ browser }) => {
  const page = await pageAs(browser, P.kai);
  await page.goto('/');
  await settle(page);
  await page.locator('#need').focus();
  await page.keyboard.type('sales deck for a district');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#need')).toHaveAttribute('aria-activedescendant', 'need-opt-0');
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/edit$/);
  const ref = page.url().match(/MR-\d+/)[0];
  // Title is prefilled from the search; the "In your own words" box has focus.
  await expect(page.locator('#f-objective')).toBeFocused();
  await page.keyboard.type('Help partners pitch a phone-free day to district leaders.');
  // Tab to the audience chips; Space ticks one.
  await page.locator('label.chip input').first().focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByText(/Step 2 of 6/)).toBeVisible();
  // Details for a deck: radio groups with arrow keys, the format select, Enter on a text field continues.
  await page.locator('[data-f="purpose"]').first().focus();
  await page.keyboard.press('Space');
  await page.locator('#f-file_format').focus();
  await page.keyboard.press('ArrowDown');
  // "Is there a specific number of slides?" Yes → how many (the yes/no number question).
  await expect(page.getByText('Is there a specific number of slides?')).toBeVisible();
  await expect(page.locator('#f-count')).toHaveCount(0);
  await page.locator('[data-f="has_count"][value="yes"]').focus();
  await page.keyboard.press('Space');
  await expect(page.locator('#f-count')).toBeVisible();
  await page.locator('#f-count').focus();
  await page.keyboard.type('12');
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Step 3 of 6/)).toBeVisible();
  // Alt+← goes back, Ctrl+Enter forward.
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(page.getByText(/Step 2 of 6/)).toBeVisible();
  await page.keyboard.press('Control+Enter');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByText(/Step 4 of 6/)).toBeVisible(); // Examples, before Timing
  await page.keyboard.press('Control+Enter');
  await expect(page.getByText(/Step 5 of 6/)).toBeVisible();
  // A quick date with the keyboard: Shift+Tab back from "Why that date?" to the chips, Enter picks one.
  await page.locator('#f-due_reason').focus();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('.due-chips .chip').last()).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(page.locator('#f-due_date')).toHaveValue(day(14));
  await page.keyboard.press('Control+Enter');
  await expect(page.getByText(/Step 6 of 6/)).toBeVisible();
  await page.keyboard.press('Control+Enter');
  await page.waitForURL(/\/submitted$/);
  expect(await statusOf(page, ref)).toBe('pending_approval');
  await page.context().close();
});
