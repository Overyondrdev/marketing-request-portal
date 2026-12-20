// The email queue and the daily summary (the platform's email rule, owner 20 Dec 2026; README "Emails").
//
//   - enqueueEmails: every email waits here first, for people who may get it (asks: everyone active; mentions: people
//     who haven't switched them off). Asks to act go at once, always; a mention waits MENTION_DELAY_MINUTES, and if this
//     person had an email about the same item (request) in the last ITEM_GAP_MINUTES, until the hour is up (or until
//     the next ask on that item, which it rides along with). The same ask (identical notification) is never queued twice.
//   - flushPeople (right after an ask) and flushEmailQueue (the 5-minute cron) send what is due: one email per item
//     (other waiting updates on that item go in the same email, "Also on this request"); BUNDLE_THRESHOLD (3) or more
//     mentions become one email listing them; at most MENTION_DAILY_CAP mention emails a person a day (Eastern day),
//     the rest are marked 'capped' and go in the daily summary (they are in the bell anyway).
//     A run claims the rows first (so two runs never send the same email), marks each email's rows sent once Resend
//     accepts it, and on a failure lets the rest go back to waiting for the next run (Resend's idempotency key, made
//     from the row ids, stops a repeat if the first try did get through). Rows still failing after 3 days stop (logged).
//   - sendDailySummaries (the hourly cron): people who switched the daily summary on get one email a day, at or after
//     their chosen hour in their time zone, only on working days 8:00–18:00 Eastern, listing the unread bell
//     notifications (and capped mentions) since the last one. Nothing to say: no email.
// Staging: the same, into the Outbox (src/lib/staging.ts), with the 5-minute cron and the staging tools to run it now.

import {
  BUNDLE_THRESHOLD,
  ITEM_GAP_MINUTES,
  MENTION_DAILY_CAP,
  MENTION_DELAY_MINUTES,
  emailRule,
  inWorkHours,
  kindsIn,
  parseMutes,
  workDay,
} from '../../public/js/shared/alerts.js';
import { localParts, validTimezone } from '../../public/js/shared/final-review.js';
import { now } from './http';
import {
  emailEnabled,
  emailFace,
  footerParts,
  noteUrl,
  renderEmail,
  requestUrl,
  sendMessages,
  type Also,
  type From,
  type Message,
  type Note,
} from './notify';
import { directoryPhotos } from './profile';
import { processConfig } from './requests';
import { quietly, retry } from './resilience';
import { isStaging } from './staging';
import { listHeaders } from './unsubscribe';
import { nameFromEmail, namesFor } from './users';

/** wrangler.jsonc: the 5-minute cron that sends the queue (production and staging). */
export const EMAIL_QUEUE_CRON = '*/5 * * * *';
const CLAIM_MINUTES = 5; // a claim older than this is from a run that died: the rows wait again
const GIVE_UP_DAYS = 3;
const SENT = "('single','summary')"; // rows that went in an email (not 'skipped' or 'capped')

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const iso = (ms: number) => new Date(ms).toISOString();
const marks = (n: number) => Array.from({ length: n }, () => '?').join(',');

/** What an email is about, for "one email per item per person per hour": the request, or the page it links to. */
export const itemKey = (n: Note) => n.request.ref || n.link || '';

/**
 * Queue an ask-to-act or mention email for each person who may get it. Returns the people with an email due now (an ask
 * with no email on that item in the last hour), for the caller to send at once (flushPeople).
 */
export async function enqueueEmails(env: Env, people: string[], n: Note, rule: 'mention' | 'act'): Promise<string[]> {
  if (!people.length) return [];
  // Asks can't be switched off; mentions can. Deactivated people get nothing. No row yet (asked before they ever
  // signed in): the defaults, on.
  const { results } = await env.DB.prepare(
    `SELECT email FROM users WHERE email IN (${marks(people.length)}) AND (active = 0${rule === 'mention' ? ' OR email_mentions = 0' : ''})`,
  )
    .bind(...people)
    .all<{ email: string }>();
  const off = new Set(results.map((r) => r.email));
  let to = people.filter((e) => !off.has(e));
  if (!to.length) return [];
  const note = JSON.stringify({ ...n, quote: n.quote?.slice(0, 1500), slack: undefined });
  const item = itemKey(n);
  const at = Date.now();
  const last: Record<string, string> = {};
  if (item) {
    // The same ask is never sent twice: an identical one waiting, or sent in the last day, isn't queued again.
    if (rule === 'act') {
      const { results: dup } = await env.DB.prepare(
        `SELECT DISTINCT email FROM email_queue WHERE item = ? AND kind = ? AND note = ? AND email IN (${marks(to.length)})
          AND failed_at IS NULL AND (sent_at IS NULL OR (sent_at > ? AND sent_as IN ${SENT}))`,
      )
        .bind(item, n.kind, note, ...to, iso(at - 864e5))
        .all<{ email: string }>();
      const seen = new Set(dup.map((d) => d.email));
      to = to.filter((e) => !seen.has(e));
      if (!to.length) return [];
    }
    const { results: prev } = await env.DB.prepare(
      `SELECT email, MAX(sent_at) AS last FROM email_queue WHERE item = ? AND email IN (${marks(to.length)}) AND sent_as IN ${SENT}
        AND sent_at > ? GROUP BY email`,
    )
      .bind(item, ...to, iso(at - ITEM_GAP_MINUTES * 60_000))
      .all<{ email: string; last: string }>();
    for (const p of prev) last[p.email] = p.last;
  }
  const base = at + (rule === 'mention' ? MENTION_DELAY_MINUTES * 60_000 : 0);
  const ts = iso(at);
  const rows = to.map((email) => {
    // Asks always go right away; only mentions wait for the hour since the last email on this item.
    const gap = rule === 'mention' && last[email] ? Date.parse(last[email]) + ITEM_GAP_MINUTES * 60_000 : 0;
    return { email, after: iso(Math.max(base, gap)) };
  });
  await env.DB.batch(
    rows.map((r) =>
      env.DB.prepare('INSERT INTO email_queue (email, kind, rule, note, created_at, item, send_after) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(
        r.email,
        n.kind,
        rule,
        note,
        ts,
        item || null,
        r.after,
      ),
    ),
  );
  return rows.filter((r) => r.after <= ts).map((r) => r.email);
}

interface Row {
  id: number;
  email: string;
  kind: string;
  rule: string;
  note: string;
  item: string | null;
  created_at: string;
}

async function sha(s: string) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return [...d]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
}

type Result = { emails: number; summaries: number; people: number; failed: number };

/** Send what is due for these people now (right after an ask to act). */
export async function flushPeople(env: Env, people: string[]) {
  const at = new Date();
  const stale = iso(at.getTime() - CLAIM_MINUTES * 60_000);
  for (const email of [...new Set(people)])
    await flushPerson(env, email, at, stale, false).catch((e) => console.error('email queue', String((e as Error)?.message || e)));
}

/**
 * Send what is due. `force` sends everything waiting now, whatever its wait (the staging tools and tests). Returns how
 * many emails went (a mention bundle counts once) and how many people they went to.
 */
export async function flushEmailQueue(env: Env, opts: { at?: Date; force?: boolean } = {}) {
  const out: Result = { emails: 0, summaries: 0, people: 0, failed: 0 };
  if (!emailEnabled(env) && !isStaging(env)) return out;
  const at = opts.at || new Date();
  const ts = at.toISOString();
  const stale = iso(at.getTime() - CLAIM_MINUTES * 60_000);
  // Rows queued before send_after existed (PR #39, staging only) wait the mention delay from created_at.
  const { results: waiting } = await env.DB.prepare(
    `SELECT email, MIN(COALESCE(send_after, created_at)) AS first FROM email_queue
      WHERE sent_at IS NULL AND failed_at IS NULL AND (claimed_at IS NULL OR claimed_at < ?)
        ${opts.force ? '' : 'AND ((send_after IS NOT NULL AND send_after <= ?) OR (send_after IS NULL AND created_at <= ?))'}
      GROUP BY email ORDER BY first LIMIT 200`,
  )
    .bind(stale, ...(opts.force ? [] : [ts, iso(at.getTime() - MENTION_DELAY_MINUTES * 60_000)]))
    .all<{ email: string; first: string }>();
  for (const w of waiting) {
    try {
      const r = await flushPerson(env, w.email, at, stale, !!opts.force);
      out.emails += r.emails;
      out.summaries += r.summaries;
      out.people += r.emails ? 1 : 0;
      out.failed += r.failed ? 1 : 0;
    } catch (e) {
      out.failed++;
      console.error('email queue', String((e as Error)?.message || e));
    }
  }
  if (out.emails || out.failed)
    console.log(`email queue: ${out.emails} sent (${out.summaries} mention bundles) to ${out.people}, ${out.failed} failed`);
  return out;
}

/** Mention emails this person got today (Eastern day), counted per email. */
async function mentionEmailsToday(env: Env, email: string, at: Date) {
  const { results } = await env.DB.prepare(
    `SELECT sent_key, MIN(sent_at) AS sent_at FROM email_queue WHERE email = ? AND rule = 'mention' AND sent_as IN ${SENT}
      AND sent_at > ? AND sent_key IS NOT NULL GROUP BY sent_key`,
  )
    .bind(email, iso(at.getTime() - 30 * 3600e3))
    .all<{ sent_key: string; sent_at: string }>();
  const today = workDay(at);
  return results.filter((r) => workDay(r.sent_at) === today).length;
}

interface Outgoing {
  rows: Row[];
  as: 'single' | 'summary' | 'capped';
  message?: Message;
}

async function flushPerson(env: Env, email: string, at: Date, stale: string, force: boolean) {
  const none = { emails: 0, summaries: 0, failed: false };
  const claim = crypto.randomUUID();
  const ts = at.toISOString();
  // Claim what is due for this person (another run can't take the same rows), then the rest waiting on the same items:
  // they go in the same email ("later updates wait for the next email").
  await env.DB.prepare(
    `UPDATE email_queue SET claim = ?, claimed_at = ? WHERE email = ? AND sent_at IS NULL AND failed_at IS NULL
      AND (claimed_at IS NULL OR claimed_at < ?)
      ${force ? '' : 'AND ((send_after IS NOT NULL AND send_after <= ?) OR (send_after IS NULL AND created_at <= ?))'}`,
  )
    .bind(claim, ts, email, stale, ...(force ? [] : [ts, iso(at.getTime() - MENTION_DELAY_MINUTES * 60_000)]))
    .run();
  await env.DB.prepare(
    `UPDATE email_queue SET claim = ?, claimed_at = ? WHERE email = ? AND sent_at IS NULL AND failed_at IS NULL
      AND (claimed_at IS NULL OR claimed_at < ?) AND item IN (SELECT item FROM email_queue WHERE claim = ? AND item IS NOT NULL)`,
  )
    .bind(claim, ts, email, stale, claim)
    .run();
  const { results: claimed } = await env.DB.prepare(
    'SELECT id, email, kind, rule, note, item, created_at FROM email_queue WHERE claim = ? ORDER BY id',
  )
    .bind(claim)
    .all<Row>();
  if (!claimed.length) return none;
  const close = (ids: number[], as: string, key: string | null) =>
    ids.length
      ? retry(
          () =>
            env.DB.prepare(
              `UPDATE email_queue SET sent_at = ?, sent_as = ?, sent_key = ?, claim = NULL WHERE claim = ? AND id IN (${marks(ids.length)})`,
            )
              .bind(now(), as, key, claim, ...ids)
              .run(),
          { label: 'email queue sent' },
        )
      : null;
  // Deactivated since: nothing goes. Mentions switched off since: those don't go. Asks always go.
  const person = await env.DB.prepare('SELECT active, email_mentions FROM users WHERE email = ?')
    .bind(email)
    .first<{ active: number; email_mentions: number }>();
  const skip = claimed.filter((r) => (person && !person.active) || (r.rule === 'mention' && person && !person.email_mentions));
  await close(
    skip.map((r) => r.id),
    'skipped',
    null,
  );
  let rows = claimed.filter((r) => !skip.includes(r));
  if (!rows.length) return none;

  // At most one email per item per person per hour: mentions on an item that had one in the last hour wait until the
  // hour is up. Asks are exempt: they always go right away, and whatever waits on that item rides along with them.
  if (!force) {
    const askItems = new Set(rows.filter((r) => r.rule === 'act' && r.item).map((r) => r.item));
    const items = [...new Set(rows.map((r) => r.item).filter((i): i is string => !!i && !askItems.has(i)))];
    if (items.length) {
      const { results: prev } = await env.DB.prepare(
        `SELECT item, MAX(sent_at) AS last FROM email_queue WHERE email = ? AND item IN (${marks(items.length)}) AND sent_as IN ${SENT}
          AND sent_at > ? GROUP BY item`,
      )
        .bind(email, ...items, iso(at.getTime() - ITEM_GAP_MINUTES * 60_000))
        .all<{ item: string; last: string }>();
      for (const p of prev) {
        const held = rows.filter((r) => r.item === p.item).map((r) => r.id);
        await env.DB.prepare(
          `UPDATE email_queue SET claim = NULL, claimed_at = NULL, send_after = ? WHERE claim = ? AND id IN (${marks(held.length)})`,
        )
          .bind(iso(Date.parse(p.last) + ITEM_GAP_MINUTES * 60_000), claim, ...held)
          .run();
      }
      const waitIds = new Set(prev.map((p) => p.item));
      rows = rows.filter((r) => !r.item || !waitIds.has(r.item));
      if (!rows.length) return none;
    }
  }

  const notes = new Map(rows.map((r) => [r.id, JSON.parse(r.note) as Note]));
  const actors = [...new Set([...notes.values()].map((n) => n.actor).filter((a) => a && a.includes('@')))];
  const names = await namesFor(env, [email, ...actors]);
  const photos = await directoryPhotos(env, actors);
  const toName = names[email] || nameFromEmail(email);
  const from = (n: Note): From | undefined =>
    n.actor && n.actor.includes('@') ? { name: names[n.actor] || nameFromEmail(n.actor), photo: photos[n.actor] } : undefined;

  // One group per item (a row with no item is its own group).
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const key = r.item || `row-${r.id}`;
    groups.set(key, [...(groups.get(key) || []), r]);
  }
  const asks = [...groups.values()].filter((g) => g.some((r) => r.rule === 'act'));
  const mentionGroups = [...groups.values()].filter((g) => !asks.includes(g));
  const mentionRows = mentionGroups.flat();

  const one = async (group: Row[], optional: string | null): Promise<Message> => {
    // The ask (or the first mention) leads; the rest of what is waiting on this item goes under it.
    const lead = group.find((r) => r.rule === 'act') || group[0];
    const n = notes.get(lead.id)!;
    const f = from(n);
    const also: Also[] = group.filter((r) => r !== lead).map((r) => ({ from: from(notes.get(r.id)!), ...pick(notes.get(r.id)!) }));
    return {
      to: email,
      toName,
      ...(f ? { replyTo: { email: n.actor, name: f.name } } : {}),
      subject: n.subject || `${n.request.ref}: ${n.request.title || 'Marketing request'}`,
      ...renderEmail(env, n, f, also),
      key: group.length === 1 ? `mrq-email-${lead.id}` : `mrq-email-${await sha(group.map((r) => r.id).join(','))}`,
      headers: await listHeaders(env, email, optional),
    };
  };

  const out: Outgoing[] = [];
  for (const g of asks) out.push({ rows: g, as: 'single', message: await one(g, null) });
  let allowance = mentionRows.length ? MENTION_DAILY_CAP - (await mentionEmailsToday(env, email, at)) : 0;
  if (mentionRows.length >= BUNDLE_THRESHOLD) {
    if (allowance > 0) {
      out.push({
        rows: mentionRows,
        as: 'summary',
        message: {
          to: email,
          toName,
          ...renderSummary(
            env,
            mentionRows.map((r) => ({ note: notes.get(r.id)!, from: from(notes.get(r.id)!) })),
          ),
          key: `mrq-summary-${await sha(mentionRows.map((r) => r.id).join(','))}`,
          headers: await listHeaders(env, email, 'mentions'),
        },
      });
    } else out.push({ rows: mentionRows, as: 'capped' });
  } else
    for (const g of mentionGroups) {
      if (allowance-- > 0) out.push({ rows: g, as: 'single', message: await one(g, 'mentions') });
      else out.push({ rows: g, as: 'capped' });
    }

  let emails = 0;
  let summaries = 0;
  for (const o of out) {
    const ids = o.rows.map((r) => r.id);
    if (!o.message) {
      // Over today's mention cap: in the bell already, and in the next daily summary for people who have it.
      await close(ids, 'capped', 'capped');
      continue;
    }
    try {
      await sendMessages(env, o.as === 'summary' ? 'mention_bundle' : o.rows.find((r) => r.rule === 'act')?.kind || o.rows[0].kind, [
        o.message,
      ]);
    } catch (e) {
      const msg = String((e as Error)?.message || e).slice(0, 500);
      const giveUp = iso(at.getTime() - GIVE_UP_DAYS * 864e5);
      // Back to waiting for the next run (this email and the ones after it); only rows failing for days stop (logged).
      await quietly('email queue retry', () =>
        env.DB.prepare(
          `UPDATE email_queue SET claim = NULL, claimed_at = NULL, attempts = attempts + 1, last_error = ?,
            failed_at = CASE WHEN created_at < ? THEN ? ELSE NULL END WHERE claim = ?`,
        )
          .bind(msg, giveUp, now(), claim)
          .run(),
      );
      console.error('email queue send failed', msg);
      return { emails, summaries, failed: true };
    }
    await close(ids, o.as, o.message.key);
    emails++;
    if (o.as === 'summary') summaries++;
  }
  return { emails, summaries, failed: false };
}

const pick = (n: Note) => ({ text: n.text, ...(n.quote ? { quote: n.quote } : {}) });

/** One email listing several mentions (BUNDLE_THRESHOLD or more waiting): each with who (avatar), what they said, a link. */
export function renderSummary(env: Env, items: { note: Note; from?: From }[]) {
  const count = items.length;
  const titles = [...new Set(items.map((x) => x.note.request.title || x.note.request.ref).filter(Boolean))];
  const subject = `${count} mentions for you: ${titles.slice(0, 2).join(', ')}${titles.length > 2 ? ` and ${titles.length - 2} more` : ''}`;
  const lead = `You were mentioned ${count} times in the last few minutes. Here they are in one email.`;
  const why = `You’re getting this because people mentioned you ${count} times close together, so they’re in one email.`;
  const foot = footerParts(env, why);
  const cards = items
    .map(({ note, from }) => {
      const url = noteUrl(env, note);
      const who = from?.name || 'Marketing requests';
      return `<tr><td style="border:1px solid #E7ECDF;border-radius:12px;padding:16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td width="48" valign="top">${emailFace(who, from?.photo)}</td><td valign="top">
<p style="margin:0 0 2px;font-size:12px;color:#4F6B35;font-weight:600">${esc(note.request.ref || '')}${note.request.ref ? ' · ' : ''}${esc(note.request.title || '')}</p>
<p style="margin:0 0 6px;font-size:15px;line-height:1.45;color:#1E1E1E">${byline(from?.name || '', note.text, true)}</p>
${note.quote ? `<p style="margin:0 0 10px;padding:8px 12px;background:#F4F9D1;border-radius:8px;font-size:14px;line-height:1.5;color:#3C4A2E;white-space:pre-wrap">${esc(note.quote.slice(0, 280))}${note.quote.length > 280 ? '…' : ''}</p>` : ''}
<a href="${esc(url)}" style="display:inline-block;padding:8px 16px;border-radius:999px;font-size:14px;font-weight:700;text-decoration:none;background:#1C300B;color:#F4F9D1">${esc(emailRule(note.kind) === 'mention' ? 'Reply' : note.cta || 'Open')}</a>
</td></tr></table></td></tr>`;
    })
    .join('');
  const html = shell(
    `<h1 style="margin:0 0 16px;font-family:Fraunces,Georgia,serif;font-weight:500;font-size:24px;line-height:1.25;color:#1C300B">${esc(subject)}</h1>
<p style="margin:0 0 12px;font-size:16px;line-height:1.5">${esc(lead)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 4px;border-collapse:separate;border-spacing:0 10px">${cards}</table>`,
    foot.html,
  );
  const text = [
    subject,
    '',
    lead,
    ...items.flatMap(({ note, from }) => [
      '',
      `${note.request.ref ? `${note.request.ref}: ${note.request.title} · ` : ''}${byline(from?.name || '', note.text)}`,
      ...(note.quote ? [note.quote.slice(0, 280)] : []),
      noteUrl(env, note),
    ]),
    '',
    foot.text,
  ].join('\n');
  return { subject, html, text };
}

/** "Sam Requester commented." stays as it is (name in bold); otherwise "Sam Requester · <what happened>". */
function byline(name: string, text: string, html = false) {
  const n = html ? `<strong>${esc(name)}</strong>` : name;
  if (!name) return html ? esc(text) : text;
  if (text.startsWith(`${name} `)) return `${n} ${html ? esc(text.slice(name.length + 1)) : text.slice(name.length + 1)}`;
  return `${n} · ${html ? esc(text) : text}`;
}

/** The email frame around a list email; `footer` is HTML (footerParts). */
function shell(body: string, footer: string) {
  return `<!doctype html><html><body style="margin:0;background:#FAFBF7;font-family:'Inter Tight',Arial,sans-serif;color:#1E1E1E">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAFBF7;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #E7ECDF;border-radius:16px;overflow:hidden">
<tr><td style="background:#1C300B;padding:18px 28px;color:#F4F9D1;font-size:12px;letter-spacing:.14em;text-transform:uppercase;font-weight:600">Yondr · Marketing requests</td></tr>
<tr><td style="padding:28px">
${body}
</td></tr>
<tr><td style="padding:16px 28px;border-top:1px solid #E7ECDF;font-size:12px;color:#4F6B35">${footer}</td></tr>
</table></td></tr></table></body></html>`;
}

// ------------------------------------------------------------------ the daily summary

const DAILY_WHY = 'You’re getting this because you switched on the daily summary.';

/**
 * The daily summary (hourly cron): for each person who switched it on, once a day at (or after) their hour, only on
 * working days 8:00–18:00 Eastern: the unread bell notifications that weren't emailed, and mentions held back by the
 * daily cap, since their last summary (at most the last 24 hours the first time). Nothing to say: no email. `force`
 * ignores the hour, the working hours and today's summary (staging tools, tests). Returns how many went.
 */
export async function sendDailySummaries(env: Env, opts: { at?: Date; force?: boolean; only?: string } = {}) {
  if (!emailEnabled(env) && !isStaging(env)) return 0;
  const at = opts.at || new Date();
  if (!opts.force && !inWorkHours(at)) return 0;
  const fallbackTz = (await processConfig(env)).final_review_timezone || 'America/New_York';
  const { results: people } = await env.DB.prepare(
    `SELECT email, name, email_summary_hour, time_zone, email_summary_sent_at, alert_mutes FROM users
      WHERE active = 1 AND email_summary = 1 AND email_updates = 1 ${opts.only ? 'AND email = ?' : ''} LIMIT 1000`,
  )
    .bind(...(opts.only ? [opts.only] : []))
    .all<any>();
  let sent = 0;
  for (const p of people) {
    try {
      const tz = validTimezone(p.time_zone) ? p.time_zone : fallbackTz;
      const local = localParts(at, tz);
      const sentToday = p.email_summary_sent_at && localParts(p.email_summary_sent_at, tz).ymd === local.ymd;
      if (!opts.force && (local.hour < Number(p.email_summary_hour ?? 16) || sentToday)) continue;
      const since = p.email_summary_sent_at || new Date(at.getTime() - 864e5).toISOString();
      const muted = new Set(kindsIn(parseMutes(p.alert_mutes)));
      const { results: notes } = await env.DB.prepare(
        `SELECT n.kind, n.text, n.actor_email, n.action_needed, n.created_at, n.link, r.ref, r.title FROM notifications n
          LEFT JOIN requests r ON r.id = n.request_id WHERE n.email = ? AND n.read_at IS NULL AND n.created_at > ? ORDER BY n.id LIMIT 200`,
      )
        .bind(p.email, since)
        .all<any>();
      // Unknown kinds are 'bell' too (emailRule); muted groups only drop plain updates.
      const bell = notes.filter((x) => emailRule(x.kind) === 'bell' && (x.action_needed || !muted.has(x.kind)));
      // Mentions over the day's cap (email_queue 'capped'): they wait for this summary.
      const { results: capped } = await env.DB.prepare(
        "SELECT note, created_at FROM email_queue WHERE email = ? AND sent_as = 'capped' AND sent_at > ? ORDER BY id LIMIT 100",
      )
        .bind(p.email, since)
        .all<{ note: string; created_at: string }>();
      const held = capped.map((c) => {
        const n = JSON.parse(c.note) as Note;
        return {
          kind: n.kind,
          text: n.text,
          actor_email: n.actor,
          link: n.link,
          ref: n.request.ref,
          title: n.request.title,
          created_at: c.created_at,
        };
      });
      const items = [...held, ...bell];
      if (!items.length) continue;
      // Claim today's summary (null-safe compare with what we read), so two runs never both send it.
      const claimed = await env.DB.prepare('UPDATE users SET email_summary_sent_at = ? WHERE email = ? AND email_summary_sent_at IS ?')
        .bind(at.toISOString(), p.email, p.email_summary_sent_at ?? null)
        .run();
      if (!claimed.meta.changes) continue;
      const names = await namesFor(env, [p.email, ...items.map((x) => x.actor_email)]);
      const photos = await directoryPhotos(env, [...new Set(items.map((x) => x.actor_email).filter((a: string) => a && a.includes('@')))]);
      const msg = renderDaily(env, items.slice(0, 50), names, photos, items.length);
      try {
        await sendMessages(env, 'daily_summary', [
          {
            to: p.email,
            toName: p.name || names[p.email] || nameFromEmail(p.email),
            ...msg,
            key: `mrq-daily-${p.email}-${local.ymd}`,
            headers: await listHeaders(env, p.email, 'summary'),
          },
        ]);
        sent++;
      } catch (e) {
        // Not sent: forget the claim so a later hour today tries again.
        await quietly('daily summary unclaim', () =>
          env.DB.prepare('UPDATE users SET email_summary_sent_at = ? WHERE email = ? AND email_summary_sent_at = ?')
            .bind(p.email_summary_sent_at ?? null, p.email, at.toISOString())
            .run(),
        );
        console.error('daily summary failed', String((e as Error)?.message || e));
      }
    } catch (e) {
      console.error('daily summary', String((e as Error)?.message || e));
    }
  }
  if (sent) console.log(`daily summaries: ${sent} sent`);
  return sent;
}

function renderDaily(env: Env, items: any[], names: Record<string, string>, photos: Record<string, string>, total: number) {
  const appUrl = env.APP_URL || '';
  const foot = footerParts(env, DAILY_WHY);
  const subject = `Your daily summary: ${total} update${total === 1 ? '' : 's'} in Marketing requests`;
  const url = (x: any) => (x.link ? `${appUrl}${x.link}` : requestUrl(env, x.ref || ''));
  const who = (x: any) => (x.actor_email && x.actor_email.includes('@') ? names[x.actor_email] || nameFromEmail(x.actor_email) : '');
  const rows = items
    .map((x) => {
      const name = who(x);
      return `<tr><td width="44" valign="top" style="padding:10px 0">${emailFace(name || 'Yondr', photos[x.actor_email], 32)}</td><td valign="top" style="padding:10px 0;border-bottom:1px solid #E7ECDF">
<p style="margin:0 0 2px;font-size:12px;color:#4F6B35;font-weight:600">${esc(x.ref || '')}${x.ref ? ' · ' : ''}${esc(x.title || '')}</p>
<p style="margin:0;font-size:14px;line-height:1.45"><a href="${esc(url(x))}" style="color:#1C300B;text-decoration:none">${byline(name, x.text, true)}</a></p></td></tr>`;
    })
    .join('');
  const more = total > items.length ? `<p style="margin:0 0 16px;font-size:14px">And ${total - items.length} more in the portal.</p>` : '';
  const html = shell(
    `<h1 style="margin:0 0 16px;font-family:Fraunces,Georgia,serif;font-weight:500;font-size:24px;line-height:1.25;color:#1C300B">${esc(subject)}</h1>
<p style="margin:0 0 12px;font-size:16px;line-height:1.5">What happened on your requests that you haven’t seen in the bell yet.</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px">${rows}</table>${more}
<a href="${esc(`${appUrl}/`)}" style="display:inline-block;background:#1C300B;color:#F4F9D1;text-decoration:none;font-weight:700;font-size:15px;padding:13px 22px;border-radius:999px">Open Marketing requests</a>`,
    foot.html,
  );
  const text = [
    subject,
    '',
    ...items.map((x) => `${x.ref ? `${x.ref}: ` : ''}${byline(who(x), x.text)}\n${url(x)}`),
    ...(total > items.length ? [`And ${total - items.length} more in the portal.`] : []),
    '',
    `Open Marketing requests: ${appUrl}/`,
    '',
    foot.text,
  ].join('\n');
  return { subject, html, text };
}
