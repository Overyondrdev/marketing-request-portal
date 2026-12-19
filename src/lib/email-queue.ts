// The email queue and the daily summary (owner, 19 Dec 2026; README "Emails").
//
//   - enqueueEmails: a mention or ask-to-act email (public/js/shared/alerts.js) is not sent at once: it waits here, for
//     people who want that kind of email (Settings → Email and alerts) and are not deactivated.
//   - flushEmailQueue (the 5-minute cron): once a person's oldest waiting email is SUMMARY_WINDOW_MINUTES old, everything
//     waiting for them goes: one or two as their own emails, SUMMARY_THRESHOLD (3) or more as ONE summary email.
//     A run claims the rows first (so two runs never send the same email), marks them sent after Resend accepts them,
//     and on a failure lets them go back to waiting for the next run (Resend's idempotency key, made from the row ids,
//     stops a repeat if the first try did get through). Rows that still fail after 3 days are marked failed (logged).
//   - sendDailySummaries (the hourly cron): people who switched the daily summary on get one email a day, at their
//     chosen hour in their time zone, listing the unread bell notifications that weren't emailed (only when there are
//     some).
// Staging: the same, into the Outbox (src/lib/staging.ts), with the 5-minute cron and the staging tools to run it now.

import { SUMMARY_THRESHOLD, SUMMARY_WINDOW_MINUTES, emailRule, kindsIn, parseMutes } from '../../public/js/shared/alerts.js';
import { localParts, validTimezone } from '../../public/js/shared/final-review.js';
import { now } from './http';
import { emailEnabled, emailFace, noteUrl, renderEmail, requestUrl, sendMessages, type Message, type Note } from './notify';
import { directoryPhotos } from './profile';
import { processConfig } from './requests';
import { quietly, retry } from './resilience';
import { isStaging } from './staging';
import { nameFromEmail, namesFor } from './users';

/** wrangler.jsonc: the 5-minute cron that sends the queue (production and staging). */
export const EMAIL_QUEUE_CRON = '*/5 * * * *';
const CLAIM_MINUTES = 5; // a claim older than this is from a run that died: the rows wait again
const GIVE_UP_DAYS = 3;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Queue a mention or ask-to-act email for each person who wants it. Never sends; the cron does. */
export async function enqueueEmails(env: Env, people: string[], n: Note, rule: 'mention' | 'act') {
  if (!people.length) return;
  const col = rule === 'mention' ? 'email_mentions' : 'email_asks';
  // People with no row yet (asked before they ever signed in) get the defaults: on.
  const { results } = await env.DB.prepare(
    `SELECT email FROM users WHERE email IN (${people.map(() => '?').join(',')}) AND (active = 0 OR ${col} = 0)`,
  )
    .bind(...people)
    .all<{ email: string }>();
  const off = new Set(results.map((r) => r.email));
  const to = people.filter((e) => !off.has(e));
  if (!to.length) return;
  const note = JSON.stringify({ ...n, quote: n.quote?.slice(0, 1500), slack: undefined });
  const ts = now();
  await env.DB.batch(
    to.map((email) =>
      env.DB.prepare('INSERT INTO email_queue (email, kind, rule, note, created_at) VALUES (?, ?, ?, ?, ?)').bind(
        email,
        n.kind,
        rule,
        note,
        ts,
      ),
    ),
  );
}

interface Row {
  id: number;
  email: string;
  kind: string;
  rule: string;
  note: string;
  created_at: string;
}

async function sha(s: string) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return [...d]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
}

/**
 * Send what has waited long enough. `force` sends everything waiting now (the staging tools and tests). Returns how many
 * emails went (a summary counts once) and how many people they went to.
 */
export async function flushEmailQueue(env: Env, opts: { at?: Date; force?: boolean } = {}) {
  const out = { emails: 0, summaries: 0, people: 0, failed: 0 };
  if (!emailEnabled(env) && !isStaging(env)) return out;
  const at = opts.at || new Date();
  const due = new Date(at.getTime() - SUMMARY_WINDOW_MINUTES * 60_000).toISOString();
  const stale = new Date(at.getTime() - CLAIM_MINUTES * 60_000).toISOString();
  const { results: waiting } = await env.DB.prepare(
    `SELECT email, MIN(created_at) AS first FROM email_queue
      WHERE sent_at IS NULL AND failed_at IS NULL AND (claimed_at IS NULL OR claimed_at < ?)
      GROUP BY email ORDER BY first LIMIT 200`,
  )
    .bind(stale)
    .all<{ email: string; first: string }>();
  for (const w of waiting) {
    if (!opts.force && w.first > due) continue; // still inside the window: more may come
    try {
      const r = await flushPerson(env, w.email, at, stale);
      out.emails += r.emails;
      out.summaries += r.summary ? 1 : 0;
      out.people += r.emails ? 1 : 0;
      out.failed += r.failed ? 1 : 0;
    } catch (e) {
      out.failed++;
      console.error('email queue', String((e as Error)?.message || e));
    }
  }
  if (out.emails || out.failed)
    console.log(`email queue: ${out.emails} sent (${out.summaries} summaries) to ${out.people}, ${out.failed} failed`);
  return out;
}

async function flushPerson(env: Env, email: string, at: Date, stale: string) {
  const claim = crypto.randomUUID();
  const ts = at.toISOString();
  // Claim everything waiting for this person: another run (or a retry) can't take the same rows.
  await env.DB.prepare(
    `UPDATE email_queue SET claim = ?, claimed_at = ? WHERE email = ? AND sent_at IS NULL AND failed_at IS NULL
      AND (claimed_at IS NULL OR claimed_at < ?)`,
  )
    .bind(claim, ts, email, stale)
    .run();
  const { results: rows } = await env.DB.prepare(
    'SELECT id, email, kind, rule, note, created_at FROM email_queue WHERE claim = ? ORDER BY id',
  )
    .bind(claim)
    .all<Row>();
  if (!rows.length) return { emails: 0, summary: false, failed: false };
  const done = (as: string) =>
    retry(
      () => env.DB.prepare('UPDATE email_queue SET sent_at = ?, sent_as = ?, claim = NULL WHERE claim = ?').bind(now(), as, claim).run(),
      { label: 'email queue sent' },
    );
  // Deactivated since (or turned that kind of email off since): nothing goes.
  const person = await env.DB.prepare('SELECT active, email_mentions, email_asks FROM users WHERE email = ?')
    .bind(email)
    .first<{ active: number; email_mentions: number; email_asks: number }>();
  if (person && !person.active) {
    await done('skipped');
    return { emails: 0, summary: false, failed: false };
  }
  const wanted = rows.filter((r) => !person || (r.rule === 'mention' ? person.email_mentions : person.email_asks));
  if (!wanted.length) {
    await done('skipped');
    return { emails: 0, summary: false, failed: false };
  }
  if (wanted.length < rows.length) {
    const drop = rows.filter((r) => !wanted.includes(r)).map((r) => r.id);
    await env.DB.prepare(
      `UPDATE email_queue SET sent_at = ?, sent_as = 'skipped', claim = NULL WHERE id IN (${drop.map(() => '?').join(',')})`,
    )
      .bind(now(), ...drop)
      .run();
  }
  const notes = wanted.map((r) => ({ row: r, note: JSON.parse(r.note) as Note }));
  const actors = [...new Set(notes.map((x) => x.note.actor).filter((a) => a && a.includes('@')))];
  const names = await namesFor(env, [email, ...actors]);
  const photos = await directoryPhotos(env, actors);
  const from = (n: Note) =>
    n.actor && n.actor.includes('@') ? { name: names[n.actor] || nameFromEmail(n.actor), photo: photos[n.actor] } : undefined;
  const summary = notes.length >= SUMMARY_THRESHOLD;
  const messages: Message[] = summary
    ? [
        {
          to: email,
          toName: names[email] || nameFromEmail(email),
          ...renderSummary(
            env,
            notes.map((x) => ({ note: x.note, from: from(x.note) })),
          ),
          key: `mrq-summary-${await sha(wanted.map((r) => r.id).join(','))}`,
        },
      ]
    : notes.map(({ row, note }) => {
        const f = from(note);
        return {
          to: email,
          toName: names[email] || nameFromEmail(email),
          ...(f ? { replyTo: { email: note.actor, name: f.name } } : {}),
          subject: note.subject || `${note.request.ref}: ${note.request.title || 'Marketing request'}`,
          ...renderEmail(env, note, f),
          key: `mrq-email-${row.id}`,
        };
      });
  try {
    await sendMessages(env, summary ? 'summary' : notes[0].row.kind, messages);
  } catch (e) {
    const msg = String((e as Error)?.message || e).slice(0, 500);
    const giveUp = new Date(at.getTime() - GIVE_UP_DAYS * 864e5).toISOString();
    // Back to waiting for the next run; only rows that have failed for days stop (and are logged).
    await quietly('email queue retry', () =>
      env.DB.prepare(
        `UPDATE email_queue SET claim = NULL, claimed_at = NULL, attempts = attempts + 1, last_error = ?,
          failed_at = CASE WHEN created_at < ? THEN ? ELSE NULL END WHERE claim = ?`,
      )
        .bind(msg, giveUp, now(), claim)
        .run(),
    );
    console.error('email queue send failed', msg);
    return { emails: 0, summary: false, failed: true };
  }
  await done(summary ? 'summary' : 'single');
  return { emails: messages.length, summary, failed: false };
}

/** One summary email: each mention or ask, with who it's from (avatar), what they said, and a link. */
export function renderSummary(env: Env, items: { note: Note; from?: { name: string; photo?: string } }[]) {
  const mentions = items.filter((x) => emailRule(x.note.kind) === 'mention').length;
  const asks = items.length - mentions;
  const parts = [
    ...(mentions ? [`${mentions} mention${mentions === 1 ? '' : 's'}`] : []),
    ...(asks ? [`${asks} thing${asks === 1 ? '' : 's'} to act on`] : []),
  ];
  const subject = `${parts.join(' and ')} in Marketing requests`;
  const lead = `Here ${items.length === 1 ? 'is' : 'are'} ${parts.join(' and ')} from the last few minutes, in one email.`;
  const appUrl = env.APP_URL || '';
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
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px;border-collapse:separate;border-spacing:0 10px">${cards}</table>
<a href="${esc(`${appUrl}/`)}" style="display:inline-block;background:#1C300B;color:#F4F9D1;text-decoration:none;font-weight:700;font-size:15px;padding:13px 22px;border-radius:999px">Open Marketing requests</a>`,
    "You get this because several emails for you came close together, so they're in one. Change this in Settings → Email and alerts.",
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
    "You get this because several emails for you came close together, so they're in one. Change this in Settings → Email and alerts.",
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

function shell(body: string, footer: string) {
  return `<!doctype html><html><body style="margin:0;background:#FAFBF7;font-family:'Inter Tight',Arial,sans-serif;color:#1E1E1E">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAFBF7;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #E7ECDF;border-radius:16px;overflow:hidden">
<tr><td style="background:#1C300B;padding:18px 28px;color:#F4F9D1;font-size:12px;letter-spacing:.14em;text-transform:uppercase;font-weight:600">Yondr · Marketing requests</td></tr>
<tr><td style="padding:28px">
${body}
</td></tr>
<tr><td style="padding:16px 28px;border-top:1px solid #E7ECDF;font-size:12px;color:#4F6B35">${esc(footer)}</td></tr>
</table></td></tr></table></body></html>`;
}

// ------------------------------------------------------------------ the daily summary

const DAILY_FOOTER = 'You get this because you switched on the daily summary. Change this in Settings → Email and alerts.';

/**
 * The daily summary (hourly cron): for each person who switched it on, once a day at (or after) their hour, the unread
 * bell notifications that weren't emailed since their last summary (at most the last 24 hours the first time). Nothing to
 * say: no email. `force` ignores the hour and today's summary (staging tools, tests). Returns how many went.
 */
export async function sendDailySummaries(env: Env, opts: { at?: Date; force?: boolean; only?: string } = {}) {
  if (!emailEnabled(env) && !isStaging(env)) return 0;
  const at = opts.at || new Date();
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
      const items = notes.filter((x) => emailRule(x.kind) === 'bell' && (x.action_needed || !muted.has(x.kind)));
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
          { to: p.email, toName: p.name || names[p.email] || nameFromEmail(p.email), ...msg, key: `mrq-daily-${p.email}-${local.ymd}` },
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
    DAILY_FOOTER,
  );
  const text = [
    subject,
    '',
    ...items.map((x) => `${x.ref ? `${x.ref}: ` : ''}${byline(who(x), x.text)}\n${url(x)}`),
    ...(total > items.length ? [`And ${total - items.length} more in the portal.`] : []),
    '',
    `Open Marketing requests: ${appUrl}/`,
    '',
    DAILY_FOOTER,
  ].join('\n');
  return { subject, html, text };
}
