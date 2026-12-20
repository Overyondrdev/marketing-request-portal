// The platform's email rule (owner, 20 Dec 2026; handbook 06 "Emails to people"; README "Emails"): asks to act right away
// and never switched off; mentions after 10 minutes, bundled, capped at 10 a day; never your own action; one email per
// item per hour; reminders capped at two in working hours; the daily summary; List-Unsubscribe and the one-click link.
import { env, exports } from 'cloudflare:workers';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  KINDS,
  emailRule,
  alertGroup,
  findMentions,
  whyLine,
  inWorkHours,
  BUNDLE_THRESHOLD,
  MENTION_DELAY_MINUTES,
  MENTION_DAILY_CAP,
  REMINDER_DAYS,
} from '../public/js/shared/alerts.js';
import { flushEmailQueue, sendDailySummaries } from '../src/lib/email-queue';
import { notify, renderEmail } from '../src/lib/notify';
import { unsubscribeUrl } from '../src/lib/unsubscribe';
import { reminders } from '../src/cron';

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
  E.DB.prepare('SELECT kind, rule, sent_at, sent_as, attempts, send_after FROM email_queue WHERE email = ? ORDER BY id')
    .bind(email)
    .all<any>()
    .then((x) => x.results);
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
// A Wednesday at 10:00 Eastern (working hours) and a Saturday, for the reminder and summary clocks.
const WORKING = new Date('2026-12-09T15:00:00Z');
const SATURDAY = new Date('2026-12-12T15:00:00Z');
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
  it('asks to act and mentions are emailed; status changes, comments and other reminders are bell only', () => {
    for (const kind of [
      'approval_requested',
      'question',
      'delivered',
      'changes_requested',
      'release_uploaded',
      'release_changes',
      'release_form_asked',
      'ask_reminder',
      'final_review_digest',
    ])
      expect(emailRule(kind)).toBe('act');
    expect(emailRule('mention')).toBe('mention');
    for (const kind of ['started', 'approved', 'on_hold', 'delivered_info', 'assigned', 'comment', 'reminder', 'ask_overdue', 'overdue'])
      expect(emailRule(kind)).toBe('bell');
    expect(emailRule('something_new')).toBe('bell'); // calm by default
    expect(alertGroup('comment')).toBe('comments');
    expect(BUNDLE_THRESHOLD).toBe(3);
    expect(MENTION_DELAY_MINUTES).toBe(10);
    expect(MENTION_DAILY_CAP).toBe(10);
    expect(REMINDER_DAYS).toEqual([2, 5]);
    expect(whyLine('approval_requested', 'Dana')).toBe('You’re getting this because Dana asked you to approve it.');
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

  it('working hours: weekdays 8:00–18:00 Eastern only', () => {
    expect(inWorkHours(WORKING)).toBe(true);
    expect(inWorkHours(SATURDAY)).toBe(false);
    expect(inWorkHours(new Date('2026-12-09T12:59:00Z'))).toBe(false); // 7:59 am EST
    expect(inWorkHours(new Date('2026-12-09T23:00:00Z'))).toBe(false); // 6 pm EST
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

// ------------------------------------------------------------------ asks to act
describe('asks to act', () => {
  it('an approval request is emailed to the approver right away, with why, settings and List-Unsubscribe; a status change is not', async () => {
    const ref = await submitted('Queue deck');
    // No cron needed: it went at once.
    const mail = to(BOSS);
    expect(mail).toHaveLength(1);
    expect(mail[0].msg.subject).toBe(`Approval needed: Queue deck (${ref})`);
    expect(mail[0].msg.reply_to[0]).toContain(REQ);
    expect(mail[0].msg.text).toContain('You’re getting this because Remy Requester asked you to approve it.');
    expect(mail[0].msg.text).toMatch(/Email settings: https?:\/\/.*\/settings#email/);
    expect(mail[0].msg.html).toContain('/settings#email');
    // Asks can't be switched off: the header only opens Settings, no one-click POST.
    expect(mail[0].msg.headers['List-Unsubscribe']).toMatch(/^<.*\/settings#email>$/);
    expect(mail[0].msg.headers['List-Unsubscribe-Post']).toBeUndefined();
    // Approve: the requester is told in the bell, by no email.
    sent.length = 0;
    await call(BOSS, 'POST', `/api/requests/${ref}/actions/approve`, {});
    await waitUntilDone();
    await flushEmailQueue(E, { force: true });
    expect(to(REQ)).toHaveLength(0);
    const bell = await call(REQ, 'GET', '/api/notifications');
    expect(bell.items.some((n: any) => n.ref === ref && n.kind === 'approved')).toBe(true);
  });

  it('asks can’t be switched off', async () => {
    const d = await call(BOSS, 'PATCH', '/api/me', { email_prefs: { asks: false } });
    expect(d.me.email_prefs.asks).toBe(true);
    await E.DB.prepare('UPDATE users SET email_asks = 0 WHERE email = ?').bind(BOSS).run(); // even an old stored "off"
    await notify(E, undefined, [BOSS], {
      kind: 'approval_requested',
      actor: REQ,
      request: { id: 0, ref: 'MR-9300', title: 'Locked on' },
      text: 'Approve, please.',
      actionNeeded: true,
    });
    expect(to(BOSS)).toHaveLength(1);
    await E.DB.prepare('UPDATE users SET email_asks = 1 WHERE email = ?').bind(BOSS).run();
  });

  it('never an email about your own action', async () => {
    await notify(E, undefined, [BOSS, MAKER], {
      kind: 'approval_requested',
      actor: BOSS,
      request: { id: 0, ref: 'MR-9310', title: 'Mine' },
      text: 'x',
      actionNeeded: true,
    });
    expect(to(BOSS)).toHaveLength(0);
    expect(to(MAKER)).toHaveLength(1);
  });

  it('a question asked of someone is emailed to them right away', async () => {
    const ref = await submitted('Question deck');
    sent.length = 0;
    await call(MAKER, 'POST', `/api/requests/${ref}/comments`, { kind: 'question', to_email: REQ, body: 'Which logo?' });
    await waitUntilDone();
    const [mail] = to(REQ);
    expect(mail.msg.subject).toBe(`Question about Question deck (${ref})`);
    expect(mail.msg.html).toContain('Mo Maker');
    expect(mail.msg.html).toContain('Which logo?');
    expect(mail.msg.text).toContain('You’re getting this because Mo Maker asked you a question about it.');
  });

  it('the same ask is never sent twice', async () => {
    const n = {
      kind: 'approval_requested',
      actor: REQ,
      request: { id: 0, ref: 'MR-9320', title: 'Twice' },
      text: 'Approve this.',
      actionNeeded: true,
    };
    await notify(E, undefined, [MAKER], n);
    await notify(E, undefined, [MAKER], n);
    await flushEmailQueue(E, { at: later(180) });
    expect(to(MAKER)).toHaveLength(1);
    const rows = await E.DB.prepare("SELECT COUNT(*) AS n FROM email_queue WHERE email = ? AND item = 'MR-9320'").bind(MAKER).first<any>();
    expect(rows.n).toBe(1);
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

// ------------------------------------------------------------------ one email per item per hour
describe('at most one email per item per person per hour', () => {
  const rq = { id: 0, ref: 'MR-9400', title: 'Hourly' };
  it('updates on the same request wait for the hour; an ask goes right away, carrying what waited with it', async () => {
    await notify(E, undefined, [MAKER], {
      kind: 'changes_requested',
      actor: REQ,
      request: rq,
      text: 'Round 2 changes.',
      actionNeeded: true,
    });
    expect(to(MAKER)).toHaveLength(1);
    // Within the hour: a mention on the same request waits (past its 10 minutes, still held by the hour).
    await notify(E, undefined, [MAKER], { kind: 'mention', actor: BOSS, request: rq, text: 'Bo mentioned you.', quote: 'See this' });
    expect((await flushEmailQueue(E, { at: later(30) })).emails).toBe(0);
    expect(to(MAKER)).toHaveLength(1);
    // An ask within the hour is NOT held: it goes at once, the waiting mention under "Also on this request".
    await notify(E, undefined, [MAKER], { kind: 'question', actor: REQ, request: rq, text: 'Remy has a question.', actionNeeded: true });
    expect(to(MAKER)).toHaveLength(2);
    const mail = to(MAKER)[1].msg;
    expect(mail.text).toContain('Remy has a question.');
    expect(mail.text).toContain('Also on this request:');
    expect(mail.text).toContain('Bo mentioned you.');
    expect((await flushEmailQueue(E, { at: later(90) })).emails).toBe(0); // nothing left waiting
    // A mention alone after the hour goes on its own.
    await notify(E, undefined, [MAKER], { kind: 'mention', actor: BOSS, request: rq, text: 'Bo again.' });
    expect((await flushEmailQueue(E, { at: later(30) })).emails).toBe(0);
    expect((await flushEmailQueue(E, { at: later(61) })).emails).toBe(1);
  });
});

// ------------------------------------------------------------------ mentions
describe('mentions', () => {
  const mention = (n: number, who = BOSS) =>
    notify(E, undefined, [who], {
      kind: 'mention',
      actor: REQ,
      request: { id: 0, ref: `MR-${9000 + n}`, title: `Item ${n}` },
      text: `Thing ${n}`,
      quote: `Comment ${n}`,
    });

  it('a comment without a mention is bell only; an @mention is emailed after 10 minutes with who wrote it and a reply link', async () => {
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
    expect((await flushEmailQueue(E)).emails).toBe(0); // the 10-minute wait
    // Bo had the approval email about this request minutes ago: the mention waits for the hour since then.
    expect((await flushEmailQueue(E, { at: later(MENTION_DELAY_MINUTES + 1) })).emails).toBe(0);
    expect((await flushEmailQueue(E, { at: later(61) })).emails).toBe(1);
    const [mail] = to(BOSS);
    expect(mail.msg.subject).toBe(`Remy Requester mentioned you: Mention deck (${ref})`);
    expect(mail.msg.html).toContain('>RR</div>'); // their initials (no Google photo in the directory)
    expect(mail.msg.html).toContain('Can you look at slide 3, @Bo Boss?');
    expect(mail.msg.html).toContain(`/requests/${ref}#c-${comment.id}`);
    expect(mail.msg.text).toContain('Remy Requester:');
    expect(mail.msg.text).toContain('Reply: https://');
    expect(mail.msg.text).toContain('You’re getting this because Remy Requester mentioned you.');
    // Optional: a one-click unsubscribe (RFC 8058) for mentions.
    expect(mail.msg.headers['List-Unsubscribe']).toMatch(/^<https?:\/\/.*\/api\/email\/unsubscribe\?e=.*&k=mentions&s=[\w-]+>$/);
    expect(mail.msg.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(to(FAN)).toHaveLength(0);
  });

  it('one or two go on their own after the wait; never twice', async () => {
    await mention(1);
    await mention(2);
    expect((await flushEmailQueue(E)).emails).toBe(0);
    const r = await flushEmailQueue(E, { at: later(MENTION_DELAY_MINUTES + 1) });
    expect(r).toMatchObject({ emails: 2, summaries: 0 });
    expect(to(BOSS).map((s) => s.msg.subject)).toEqual(['MR-9001: Item 1', 'MR-9002: Item 2']);
    expect((await flushEmailQueue(E, { at: later(MENTION_DELAY_MINUTES + 1), force: true })).emails).toBe(0);
    expect(to(BOSS)).toHaveLength(2);
  });

  it('three or more waiting become ONE email listing them', async () => {
    for (const n of [3, 4, 5, 6]) await mention(n);
    const r = await flushEmailQueue(E, { at: later(MENTION_DELAY_MINUTES + 1) });
    expect(r).toMatchObject({ emails: 1, summaries: 1 });
    const mail = to(BOSS);
    expect(mail).toHaveLength(1);
    expect(mail[0].msg.subject).toBe('4 mentions for you: Item 3, Item 4 and 2 more');
    for (const n of [3, 4, 5, 6]) expect(mail[0].msg.html).toContain(`Thing ${n}`);
    expect(mail[0].msg.html).toContain('Remy Requester');
    expect(mail[0].msg.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(mail[0].key).toMatch(/^mrq-summary-/);
    expect((await queued(BOSS)).slice(-4).every((q: any) => q.sent_as === 'summary')).toBe(true);
  });

  it('at most 10 mention emails a day: the rest wait for the daily summary (and stay in the bell)', async () => {
    const ts = new Date().toISOString();
    await E.DB.batch(
      Array.from({ length: MENTION_DAILY_CAP }, (_, i) =>
        E.DB.prepare(
          "INSERT INTO email_queue (email, kind, rule, note, created_at, sent_at, sent_as, sent_key) VALUES (?, 'mention', 'mention', '{}', ?, ?, 'single', ?)",
        ).bind(FAN, ts, ts, `cap-test-${i}`),
      ),
    );
    await call(FAN, 'PATCH', '/api/me', { email_prefs: { summary: true, summary_hour: 8, time_zone: 'America/New_York' } });
    await mention(50, FAN);
    await flushEmailQueue(E, { force: true });
    expect(to(FAN)).toHaveLength(0);
    expect((await queued(FAN)).at(-1)).toMatchObject({ sent_as: 'capped' });
    expect((await call(FAN, 'GET', '/api/notifications')).items[0]).toMatchObject({ kind: 'mention', text: 'Thing 50' });
    expect(await sendDailySummaries(E, { force: true, only: FAN })).toBe(1);
    expect(to(FAN)[0].msg.html).toContain('Thing 50');
    await call(FAN, 'PATCH', '/api/me', { email_prefs: { summary: false } });
  });

  it('a failed send is kept and retried on the next run, with the same idempotency key', async () => {
    await mention(7);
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
    await notify(E, undefined, [FAN], { kind: 'question', actor: REQ, request: { id: 0, ref: 'MR-9101', title: 'X' }, text: 'Q' });
    await flushEmailQueue(E, { force: true });
    expect(to(FAN)).toHaveLength(0);
    await call(OWNER, 'PUT', `/api/admin/people/${FAN}`, { active: true });
  });

  it('mentions switched off: no email, still in the bell', async () => {
    await call(FAN, 'PATCH', '/api/me', { email_prefs: { mentions: false } });
    await notify(E, undefined, [FAN], { kind: 'mention', actor: REQ, request: { id: 0, ref: 'MR-9200', title: 'X' }, text: 'Hi Fay' });
    await flushEmailQueue(E, { force: true });
    expect(to(FAN)).toHaveLength(0);
    expect((await call(FAN, 'GET', '/api/notifications')).items[0]).toMatchObject({ kind: 'mention', text: 'Hi Fay' });
    await call(FAN, 'PATCH', '/api/me', { email_prefs: { mentions: true } });
  });
});

// ------------------------------------------------------------------ reminders
describe('reminders for asks: at most two, in working hours, then one bell note to the asker', () => {
  it('approval waiting: reminder after 2 and 5 working days, then a bell note to the requester, then nothing', async () => {
    const ref = await submitted('Slow approval');
    const r = await E.DB.prepare('SELECT id FROM requests WHERE ref = ?').bind(ref).first<{ id: number }>();
    // It has waited since Tuesday 1 December.
    await E.DB.prepare('UPDATE events SET created_at = ? WHERE request_id = ?').bind('2026-12-01T15:00:00Z', r!.id).run();
    await E.DB.prepare('UPDATE requests SET submitted_at = ?, updated_at = ? WHERE id = ?')
      .bind('2026-12-01T15:00:00Z', '2026-12-01T15:00:00Z', r!.id)
      .run();
    const ctx = { waitUntil: (p: Promise<unknown>) => p, passThroughOnException() {} } as any;
    const mine = () => to(BOSS).filter((s) => s.msg.subject.includes(ref) && /reminder/i.test(s.msg.subject));
    const run = async (iso: string) => {
      // The emails about this request went "back then" (so the hour-per-item limit doesn't hold the next one).
      await E.DB.prepare('UPDATE email_queue SET sent_at = ? WHERE item = ? AND sent_at IS NOT NULL')
        .bind('2026-12-01T16:00:00Z', ref)
        .run();
      await reminders(E, ctx, new Date(iso));
      await waitUntilDone();
    };
    sent.length = 0;
    await run('2026-12-02T15:00:00Z'); // 1 working day: nothing
    expect(mine()).toHaveLength(0);
    await run('2026-12-05T15:00:00Z'); // Saturday: no reminder emails
    expect(mine()).toHaveLength(0);
    await run('2026-12-07T03:00:00Z'); // Sunday 10 pm Eastern: outside working hours
    expect(mine()).toHaveLength(0);
    await run('2026-12-03T15:00:00Z'); // Thursday, 2 working days: reminder 1
    await run('2026-12-03T19:30:00Z'); // the same day again: no repeat
    expect(mine().map((s) => s.msg.subject)).toEqual([`Reminder: approval needed for Slow approval (${ref})`]);
    await run('2026-12-07T15:00:00Z'); // 4 working days: nothing new
    expect(mine()).toHaveLength(1);
    await run('2026-12-08T15:00:00Z'); // 5 working days: the second and last
    expect(mine()).toHaveLength(2);
    expect(mine()[1].msg.subject).toBe(`Second reminder: approval needed for Slow approval (${ref})`);
    await run('2026-12-09T15:00:00Z'); // 6: the requester hears (bell only), the approver gets no more emails
    await run('2026-12-15T15:00:00Z');
    await run('2026-12-22T15:00:00Z');
    expect(mine()).toHaveLength(2);
    const bell = await call(REQ, 'GET', '/api/notifications');
    expect(bell.items.filter((n: any) => n.ref === ref && n.kind === 'ask_overdue')).toHaveLength(1);
    expect(to(REQ).filter((s) => s.msg.subject.includes(ref))).toHaveLength(0);
  });
});

// ------------------------------------------------------------------ the daily summary
describe('the daily summary', () => {
  it('off by default; only for people who switch it on, in working hours, once a day, never empty', async () => {
    expect((await call(MAKER, 'GET', '/api/me')).me.email_prefs.summary).toBe(false);
    await call(FAN, 'PATCH', '/api/me', { email_prefs: { summary: true, summary_hour: 8, time_zone: 'America/New_York' } });
    await E.DB.prepare('UPDATE notifications SET read_at = ? WHERE email = ?').bind(new Date().toISOString(), FAN).run();
    await E.DB.prepare('UPDATE users SET email_summary_sent_at = NULL WHERE email = ?').bind(FAN).run();
    await E.DB.prepare("UPDATE email_queue SET sent_at = '2020-01-01T00:00:00Z' WHERE email = ? AND sent_as = 'capped'").bind(FAN).run();
    expect(await sendDailySummaries(E, { force: true, only: FAN })).toBe(0); // nothing to say: no email
    const rq = { id: 0, ref: '', title: 'X' };
    await notify(E, undefined, [FAN, MAKER], { kind: 'started', actor: REQ, request: rq, text: 'Work started on the flyer.' });
    await notify(E, undefined, [FAN], { kind: 'mention', actor: REQ, request: rq, text: 'Mentioned (emailed, not in the summary)' });
    expect(await sendDailySummaries(E, { at: SATURDAY })).toBe(0); // not at the weekend
    expect(await sendDailySummaries(E, { at: new Date() })).toBe(inWorkHours(new Date()) ? 1 : 0);
    if (!inWorkHours(new Date())) {
      await E.DB.prepare('UPDATE notifications SET created_at = ? WHERE email = ? AND read_at IS NULL')
        .bind('2026-12-09T14:00:00Z', FAN)
        .run();
      expect(await sendDailySummaries(E, { at: WORKING })).toBe(1);
    }
    const mail = to(FAN).find((s) => s.msg.subject.startsWith('Your daily summary'))!;
    expect(mail.msg.subject).toBe('Your daily summary: 1 update in Marketing requests');
    expect(mail.msg.html).toContain('Work started on the flyer.');
    expect(mail.msg.html).not.toContain('Mentioned (emailed');
    expect(mail.msg.text).toContain('You’re getting this because you switched on the daily summary.');
    expect(mail.msg.headers['List-Unsubscribe']).toContain('k=summary');
    expect(mail.msg.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(to(MAKER)).toHaveLength(0);
    // The old "Email me updates" off also means no summary.
    await call(FAN, 'PATCH', '/api/me', { email_updates: false });
    expect((await call(FAN, 'GET', '/api/me')).me.email_prefs.summary).toBe(false);
    expect(await sendDailySummaries(E, { force: true })).toBe(0);
    await call(FAN, 'PATCH', '/api/me', { email_updates: true, email_prefs: { summary: false } });
  });
});

// ------------------------------------------------------------------ one-click unsubscribe
describe('one-click unsubscribe (List-Unsubscribe-Post)', () => {
  const hit = (url: string, method = 'POST') =>
    worker.fetch(
      new Request(url.replace(/^https?:\/\/[^/]+/, 'https://requests.example'), {
        method,
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: method === 'POST' ? 'List-Unsubscribe=One-Click' : undefined,
      }),
    );
  const mentionsOn = async () => (await call(FAN, 'GET', '/api/me')).me.email_prefs.mentions;

  it('a signed link turns that one optional email off; GET only asks; a bad signature changes nothing', async () => {
    await call(FAN, 'PATCH', '/api/me', { email_prefs: { mentions: true } });
    const url = (await unsubscribeUrl(E, FAN, 'mentions'))!;
    expect(url).toContain('/api/email/unsubscribe?');
    // GET (a link scanner): a page with a button, nothing changes.
    const page = await hit(url, 'GET');
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Stop these emails');
    expect(await mentionsOn()).toBe(true);
    // Tampered: another person, or another kind, with the same signature.
    expect((await hit(url.replace(encodeURIComponent(FAN), encodeURIComponent(BOSS)))).status).toBe(403);
    expect((await hit(url.replace('k=mentions', 'k=summary'))).status).toBe(403);
    expect((await hit(url.replace(/s=[\w-]+/, 's=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'))).status).toBe(403);
    expect(await mentionsOn()).toBe(true);
    // The mail app's one-click POST (no cookies, no CSRF header).
    const ok = await hit(url);
    expect(ok.status).toBe(200);
    expect(await mentionsOn()).toBe(false);
    // Asks have no one-click link.
    expect(await unsubscribeUrl(E, FAN, 'asks')).toBeNull();
    await call(FAN, 'PATCH', '/api/me', { email_prefs: { mentions: true } });
  });
});

// ------------------------------------------------------------------ settings
describe('Settings → Email settings', () => {
  it('defaults: asks always on, mentions on, the daily summary off', async () => {
    const me = (await call('dee.default@overyondr.com', 'GET', '/api/me')).me;
    expect(me.email_prefs).toEqual({ mentions: true, asks: true, summary: false, summary_hour: 16, time_zone: null, mutes: [] });
    expect(me.email_updates).toBe(true);
  });

  it('saves the choices and refuses an hour outside working hours or a bad time zone', async () => {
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
    expect((await call(FAN, 'PATCH', '/api/me', { email_prefs: { summary_hour: 7 } })).status).toBe(400);
    expect((await call(FAN, 'PATCH', '/api/me', { email_prefs: { summary_hour: 25 } })).status).toBe(400);
    expect((await call(FAN, 'PATCH', '/api/me', { email_prefs: { time_zone: 'Mars/Base' } })).status).toBe(400);
    await call(FAN, 'PATCH', '/api/me', { email_prefs: { mentions: true, summary: false, mutes: [] } });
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
});
