// Calmer email (owner, 19 Dec 2026; README "Emails"): which notifications are emailed, the summary when there are many,
// comment and mention emails with who wrote them, and each person's Email and alerts settings.
import { env, exports } from 'cloudflare:workers';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { KINDS, emailRule, alertGroup, findMentions, SUMMARY_THRESHOLD, SUMMARY_WINDOW_MINUTES } from '../public/js/shared/alerts.js';
import { flushEmailQueue, sendDailySummaries } from '../src/lib/email-queue';
import { notify, renderEmail } from '../src/lib/notify';

const E = env as unknown as Env;
const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;

// Fictional people, distinct from the other test files.
const REQ = 'remy.requester@overyondr.com',
  BOSS = 'bo.boss@overyondr.com', // an approver
  MAKER = 'mo.maker@overyondr.com', // marketing
  FAN = 'fay.follower@overyondr.com', // follows a request
  OWNER = 'alex.owner@overyondr.com'; // owner (vitest.config.ts)

async function call(who: string, method: string, path: string, body?: unknown) {
  const res = await worker.fetch(
    new Request('https://requests.example' + path, {
      method,
      headers: { 'x-dev-email': who, 'x-requested-with': 'mrp', 'content-type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  );
  const data: any = await res.json().catch(() => ({}));
  return { status: res.status, ...data };
}

// Resend is answered here (or made to fail), and every message kept.
const sent: { key: string | null; msg: any }[] = [];
let resendFails = false;
const realFetch = globalThis.fetch;
vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('https://api.resend.com/')) {
    if (resendFails) return new Response('down', { status: 503 });
    for (const msg of JSON.parse(String(init?.body))) sent.push({ key: new Headers(init?.headers).get('idempotency-key'), msg });
    return Response.json({ data: [{ id: 'test' }] });
  }
  return realFetch(input as any, init);
});
const to = (email: string) => sent.filter((s) => s.msg.to[0].includes(email));
const waitUntilDone = () => new Promise((r) => setTimeout(r, 30));
const queued = (email: string) =>
  E.DB.prepare('SELECT kind, rule, sent_at, sent_as, attempts FROM email_queue WHERE email = ? ORDER BY id')
    .bind(email)
    .all<any>()
    .then((x) => x.results);
const due = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);

async function submitted(title: string) {
  const { request } = await call(REQ, 'POST', '/api/requests', { type_id: 'presentation' });
  await call(REQ, 'PATCH', `/api/requests/${request.ref}`, {
    title,
    due_date: due(30),
    approver_email: BOSS,
    brief: { objective: 'Help sales.', audience: ['Schools (K-12)'], purpose: 'sales', starting_point: 'new', file_format: 'PowerPoint' },
  });
  const s = await call(REQ, 'POST', `/api/requests/${request.ref}/actions/submit`, {});
  expect(s.request.status).toBe('pending_approval');
  await waitUntilDone();
  return request.ref as string;
}

beforeAll(async () => {
  for (const e of [REQ, BOSS, MAKER, FAN, OWNER]) await call(e, 'GET', '/api/me');
  await call(OWNER, 'PUT', `/api/admin/people/${MAKER}`, { role: 'marketing' });
  await call(OWNER, 'PUT', `/api/admin/people/${BOSS}`, { is_approver: true });
  await call(REQ, 'PATCH', '/api/me', { name: 'Remy Requester' });
  await call(BOSS, 'PATCH', '/api/me', { name: 'Bo Boss' });
  await call(MAKER, 'PATCH', '/api/me', { name: 'Mo Maker' });
});
beforeEach(async () => {
  resendFails = false;
  await flushEmailQueue(E, { force: true }); // nothing left over from the previous test
  sent.length = 0;
});

// ------------------------------------------------------------------ the classification
describe('which notifications are emailed (public/js/shared/alerts.js)', () => {
  it('mentions and asks to act are emailed; status changes, comments and reminders are bell only', () => {
    expect(emailRule('mention')).toBe('mention');
    expect(emailRule('approval_requested')).toBe('act');
    expect(emailRule('question')).toBe('act');
    expect(emailRule('final_review_digest')).toBe('digest');
    for (const kind of ['started', 'approved', 'on_hold', 'delivered', 'assigned', 'comment', 'reminder', 'overdue', 'completed'])
      expect(emailRule(kind)).toBe('bell');
    expect(emailRule('something_new')).toBe('bell'); // calm by default
    expect(alertGroup('comment')).toBe('comments');
    expect(SUMMARY_THRESHOLD).toBe(3);
    expect(SUMMARY_WINDOW_MINUTES).toBe(10);
  });

  it('every kind the code notifies is in the one map', () => {
    // Every server source file, as text (Vite's raw import).
    const sources = (import.meta as any).glob('../src/**/*.ts', { query: '?raw', import: 'default', eager: true }) as Record<
      string,
      string
    >;
    const kinds = new Set<string>();
    for (const src of Object.values(sources)) {
      for (const m of src.matchAll(/notify\(/g)) {
        const call = src.slice(m.index!, m.index! + 900);
        const k = call.match(/kind:\s*([^\n]+)/);
        // The kinds themselves, not what a ternary compares (action === 'start' ? 'started' : …).
        if (k) for (const q of k[1].matchAll(/(?<!===\s*)'(\w+)'/g)) kinds.add(q[1]);
      }
    }
    expect(kinds.size).toBeGreaterThan(30);
    const missing = [...kinds].filter((k) => !(k in KINDS));
    expect(missing).toEqual([]);
  });

  it('finds @mentions by full name, email, first name (when unique), at a word boundary', () => {
    const people = [
      { email: 'dana.designer@overyondr.com', name: 'Dana Designer' },
      { email: 'dan.dev@overyondr.com', name: 'Dan Dev' },
      { email: 'mo.maker@overyondr.com', name: 'Mo Maker' },
    ];
    expect(findMentions('Thanks @Dana Designer!', people)).toEqual(['dana.designer@overyondr.com']);
    expect(findMentions('cc @mo and @dan.dev@overyondr.com', people)).toEqual(['dan.dev@overyondr.com', 'mo.maker@overyondr.com']);
    expect(findMentions('@Danny is not here; email me at x@mo.com', people)).toEqual([]);
    expect(findMentions('no mentions', people)).toEqual([]);
  });
});

// ------------------------------------------------------------------ through the Worker
describe('what goes in the email queue', () => {
  it('an approval request is emailed to the approver; a status change is not', async () => {
    const ref = await submitted('Queue deck');
    expect((await queued(BOSS)).filter((q: any) => !q.sent_at).map((q: any) => q.kind)).toEqual(['approval_requested']);
    await flushEmailQueue(E, { force: true });
    const mail = to(BOSS);
    expect(mail).toHaveLength(1);
    expect(mail[0].msg.subject).toContain(ref);
    expect(mail[0].msg.reply_to[0]).toContain(REQ);
    // Approve: the requester is told in the bell, by no email.
    sent.length = 0;
    await call(BOSS, 'POST', `/api/requests/${ref}/actions/approve`, {});
    await waitUntilDone();
    await flushEmailQueue(E, { force: true });
    expect(to(REQ)).toHaveLength(0);
    const bell = await call(REQ, 'GET', '/api/notifications');
    expect(bell.items.some((n: any) => n.ref === ref && n.kind === 'approved')).toBe(true);
  });

  it('a comment without a mention is bell only; an @mention is emailed with who wrote it and a reply link', async () => {
    const ref = await submitted('Mention deck');
    await call(REQ, 'POST', `/api/requests/${ref}/watchers`, { email: FAN });
    await flushEmailQueue(E, { force: true });
    sent.length = 0;
    // Plain comment: in BOSS's bell, no email.
    await call(REQ, 'POST', `/api/requests/${ref}/comments`, { body: 'Adding a note for everyone.' });
    await waitUntilDone();
    await flushEmailQueue(E, { force: true });
    expect(sent).toHaveLength(0);
    expect((await call(BOSS, 'GET', '/api/notifications')).items[0]).toMatchObject({ kind: 'comment', ref });
    // The page offers the people who can be mentioned.
    const page = await call(REQ, 'GET', `/api/requests/${ref}`);
    expect(page.mentionable.map((p: any) => p.email)).toEqual(expect.arrayContaining([BOSS, MAKER]));
    expect(page.mentionable.map((p: any) => p.email)).not.toContain(REQ);
    // Mention: BOSS gets a mention (bell + email) instead of the plain comment note; the follower gets the comment note.
    const d = await call(REQ, 'POST', `/api/requests/${ref}/comments`, { body: 'Can you look at slide 3, @Bo Boss?' });
    const comment = d.comments.at(-1);
    expect(JSON.parse(comment.mentions)).toEqual([BOSS]);
    await waitUntilDone();
    expect((await call(BOSS, 'GET', '/api/notifications')).items[0]).toMatchObject({ kind: 'mention', ref });
    expect((await call(FAN, 'GET', '/api/notifications')).items[0]).toMatchObject({ kind: 'comment', ref });
    await flushEmailQueue(E, { force: true });
    const [mail] = to(BOSS);
    expect(mail.msg.subject).toBe(`Remy Requester mentioned you: Mention deck (${ref})`);
    expect(mail.msg.html).toContain('Remy Requester');
    expect(mail.msg.html).toContain('>RR</div>'); // their initials (no Google photo in the directory)
    expect(mail.msg.html).toContain('Can you look at slide 3, @Bo Boss?');
    expect(mail.msg.html).toContain(`/requests/${ref}#c-${comment.id}`);
    expect(mail.msg.text).toContain('Remy Requester:');
    expect(mail.msg.text).toContain('Reply: https://');
    expect(mail.msg.text).toContain('Settings → Email and alerts');
    expect(to(FAN)).toHaveLength(0);
  });

  it('a question asked of someone is emailed to them (ask to act)', async () => {
    const ref = await submitted('Question deck');
    await flushEmailQueue(E, { force: true });
    sent.length = 0;
    await call(MAKER, 'POST', `/api/requests/${ref}/comments`, { kind: 'question', to_email: REQ, body: 'Which logo?' });
    await waitUntilDone();
    await flushEmailQueue(E, { force: true });
    const [mail] = to(REQ);
    expect(mail.msg.subject).toBe(`Question about Question deck (${ref})`);
    expect(mail.msg.html).toContain('Mo Maker');
    expect(mail.msg.html).toContain('Which logo?');
  });

  it('shows the commenter’s Google photo when the directory has one (only Google’s photo host)', () => {
    const n = {
      kind: 'mention',
      actor: REQ,
      request: { id: 1, ref: 'MR-1', title: 'T' },
      text: 'Remy mentioned you.',
      quote: 'Hello',
      anchor: 'c-1',
    };
    const good = renderEmail(E, n, { name: 'Remy Requester', photo: 'https://lh3.googleusercontent.com/a/photo=s96' });
    expect(good.html).toContain('<img src="https://lh3.googleusercontent.com/a/photo=s96"');
    const bad = renderEmail(E, n, { name: 'Remy Requester', photo: 'https://evil.example/p.png' });
    expect(bad.html).not.toContain('evil.example');
    expect(bad.html).toContain('>RR</div>');
  });
});

// ------------------------------------------------------------------ the summary
describe('the summary when there are many', () => {
  const ask = (n: number) =>
    notify(E, undefined, [BOSS], {
      kind: n % 2 ? 'mention' : 'approval_requested',
      actor: REQ,
      request: { id: 0, ref: `MR-${9000 + n}`, title: `Item ${n}` },
      text: `Thing ${n}`,
      quote: n % 2 ? `Comment ${n}` : undefined,
      actionNeeded: !(n % 2),
    });

  it('waits for the window, then sends one or two on their own', async () => {
    await ask(1);
    await ask(2);
    expect((await flushEmailQueue(E)).emails).toBe(0); // inside the 10-minute window: wait
    const later = new Date(Date.now() + (SUMMARY_WINDOW_MINUTES + 1) * 60_000);
    const r = await flushEmailQueue(E, { at: later });
    expect(r).toMatchObject({ emails: 2, summaries: 0 });
    expect(to(BOSS).map((s) => s.msg.subject)).toEqual(['MR-9001: Item 1', 'MR-9002: Item 2']);
    // Never twice.
    expect((await flushEmailQueue(E, { at: later, force: true })).emails).toBe(0);
    expect(to(BOSS)).toHaveLength(2);
  });

  it('three or more close together become ONE summary email listing them', async () => {
    for (const n of [3, 4, 5, 6]) await ask(n);
    const r = await flushEmailQueue(E, { force: true });
    expect(r).toMatchObject({ emails: 1, summaries: 1 });
    const mail = to(BOSS);
    expect(mail).toHaveLength(1);
    expect(mail[0].msg.subject).toBe('2 mentions and 2 things to act on in Marketing requests');
    for (const n of [3, 4, 5, 6]) expect(mail[0].msg.html).toContain(`Thing ${n}`);
    expect(mail[0].msg.html).toContain('Remy Requester');
    expect(mail[0].key).toMatch(/^mrq-summary-/);
    expect((await queued(BOSS)).slice(-4).every((q: any) => q.sent_as === 'summary')).toBe(true);
    expect((await flushEmailQueue(E, { force: true })).emails).toBe(0);
  });

  it('a failed send is kept and retried on the next run, with the same idempotency key', async () => {
    await ask(7);
    resendFails = true;
    expect(await flushEmailQueue(E, { force: true })).toMatchObject({ emails: 0, failed: 1 });
    const [row] = (await queued(BOSS)).slice(-1);
    expect(row).toMatchObject({ sent_at: null, attempts: 1 });
    resendFails = false;
    expect((await flushEmailQueue(E, { force: true })).emails).toBe(1);
    expect(to(BOSS)).toHaveLength(1);
    expect(to(BOSS)[0].key).toMatch(/^mrq-email-\d+$/);
  });

  it('deactivated people get nothing', async () => {
    expect((await call(OWNER, 'PUT', `/api/admin/people/${FAN}`, { active: false })).status).toBe(200);
    await notify(E, undefined, [FAN], { kind: 'mention', actor: REQ, request: { id: 0, ref: 'MR-9100', title: 'X' }, text: 'Hi' });
    await flushEmailQueue(E, { force: true });
    expect(to(FAN)).toHaveLength(0);
    await call(OWNER, 'PUT', `/api/admin/people/${FAN}`, { active: true });
  });
});

// ------------------------------------------------------------------ settings
describe('Settings → Email and alerts', () => {
  it('calm defaults: mentions and asks on, the daily summary off; the old switch still answers', async () => {
    const me = (await call(FAN, 'GET', '/api/me')).me;
    expect(me.email_prefs).toEqual({ mentions: true, asks: true, summary: false, summary_hour: 16, time_zone: null, mutes: [] });
    expect(me.email_updates).toBe(true);
  });

  it('saves the choices and refuses a bad hour or time zone', async () => {
    const d = await call(FAN, 'PATCH', '/api/me', {
      email_prefs: { mentions: false, summary: true, summary_hour: 8, time_zone: 'Europe/London', mutes: ['progress', 'asks', 'nope'] },
    });
    expect(d.me.email_prefs).toEqual({
      mentions: false,
      asks: true,
      summary: true,
      summary_hour: 8,
      time_zone: 'Europe/London',
      mutes: ['progress'],
    });
    expect((await call(FAN, 'PATCH', '/api/me', { email_prefs: { summary_hour: 25 } })).status).toBe(400);
    expect((await call(FAN, 'PATCH', '/api/me', { email_prefs: { time_zone: 'Mars/Base' } })).status).toBe(400);
  });

  it('mentions switched off: no email, still in the bell', async () => {
    await call(FAN, 'PATCH', '/api/me', { email_prefs: { mentions: false } });
    await notify(E, undefined, [FAN], { kind: 'mention', actor: REQ, request: { id: 0, ref: 'MR-9200', title: 'X' }, text: 'Hi Fay' });
    await flushEmailQueue(E, { force: true });
    expect(to(FAN)).toHaveLength(0);
    expect((await call(FAN, 'GET', '/api/notifications')).items[0]).toMatchObject({ kind: 'mention', text: 'Hi Fay' });
    await call(FAN, 'PATCH', '/api/me', { email_prefs: { mentions: true } });
  });

  it('a muted bell group hides its plain updates (and from the count), never the ones that need you to act', async () => {
    await call(FAN, 'PATCH', '/api/me', { email_prefs: { mutes: ['progress'] } });
    const rq = { id: 0, ref: '', title: 'X' };
    await notify(E, undefined, [FAN], { kind: 'on_hold', actor: REQ, request: rq, text: 'Paused (muted)' });
    await notify(E, undefined, [FAN], { kind: 'delivered', actor: REQ, request: rq, text: 'Please review (asks you)', actionNeeded: true });
    const bell = await call(FAN, 'GET', '/api/notifications');
    expect(bell.items.map((n: any) => n.text)).not.toContain('Paused (muted)');
    expect(bell.items.map((n: any) => n.text)).toContain('Please review (asks you)');
    await call(FAN, 'PATCH', '/api/me', { email_prefs: { mutes: [] } });
    expect((await call(FAN, 'GET', '/api/notifications')).items.map((n: any) => n.text)).toContain('Paused (muted)');
  });

  it('the daily summary: only for people who switch it on, once a day, listing what wasn’t emailed', async () => {
    await call(MAKER, 'PATCH', '/api/me', { email_prefs: { summary: false } });
    await call(FAN, 'PATCH', '/api/me', { email_prefs: { summary: true, summary_hour: 0, time_zone: 'America/New_York' } });
    await E.DB.prepare('UPDATE notifications SET read_at = ? WHERE email = ?').bind(new Date().toISOString(), FAN).run();
    const rq = { id: 0, ref: '', title: 'X' };
    await notify(E, undefined, [FAN, MAKER], { kind: 'started', actor: REQ, request: rq, text: 'Work started on the flyer.' });
    await notify(E, undefined, [FAN], { kind: 'mention', actor: REQ, request: rq, text: 'Mentioned (emailed, not in the summary)' });
    expect(await sendDailySummaries(E)).toBe(1); // hour 0: due now, for Fay only
    const mail = to(FAN).find((s) => s.msg.subject.startsWith('Your daily summary'))!;
    expect(mail.msg.subject).toBe('Your daily summary: 1 update in Marketing requests');
    expect(mail.msg.html).toContain('Work started on the flyer.');
    expect(mail.msg.html).not.toContain('Mentioned (emailed');
    expect(to(MAKER)).toHaveLength(0);
    expect(await sendDailySummaries(E)).toBe(0); // once a day
    // The old "Email me updates" off also means no summary.
    await call(FAN, 'PATCH', '/api/me', { email_updates: false });
    expect((await call(FAN, 'GET', '/api/me')).me.email_prefs.summary).toBe(false);
    expect(await sendDailySummaries(E, { force: true })).toBe(0);
  });
});
