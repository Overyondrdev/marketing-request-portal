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
//   - Each person's choices (Settings → Email settings, alerts.js emailChoices): asks right away or twice a day (the
//     queue holds them for the next 9:00/14:00 Eastern working-day slot and sends them together); mentions right away,
//     hourly (the queue holds them for the hour since the last mention email, then one email listing them), daily or
//     weekly (not queued: sendRoundups), or off.
//   - sendRoundups (the hourly cron): daily and weekly roundups of mentions and/or everything else, at the person's hour
//     (8:00–18:00 Eastern), weekly on their day, only on working days unless they said otherwise. Never empty.
// Staging: the same, into the Outbox (src/lib/staging.ts), with the 5-minute cron and the staging tools to run it now.

import {
  BUNDLE_THRESHOLD,
  ITEM_GAP_MINUTES,
  MENTION_DAILY_CAP,
  MENTION_DELAY_MINUTES,
  emailChoices,
  emailRule,
  nextAsksSlot,
  roundupDue,
  kindsIn,
  parseMutes,
  workDay,
} from '../../public/js/shared/alerts.js';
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
  // Each person's choices (Settings → Email settings). Asks are never off; mentions may be off, or in a daily/weekly
  // roundup (sendRoundups reads them from the bell then, so nothing is queued here). Deactivated people get nothing. No
  // row yet (asked before they ever signed in): the defaults.
  const { results } = await env.DB.prepare(`SELECT * FROM users WHERE email IN (${marks(people.length)})`)
    .bind(...people)
    .all<any>();
  const rowsBy = Object.fromEntries(results.map((r) => [r.email, r]));
  const choice = (e: string) => emailChoices(rowsBy[e] || {});
  let to = people.filter((e) => {
    if (rowsBy[e] && !rowsBy[e].active) return false;
    return rule === 'act' || ['now', 'hourly'].includes(choice(e).mentions_mode);
  });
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
  // Hourly mention roundup: at most one mention email an hour, so a mention waits for the hour since the last one.
  const hourly = rule === 'mention' ? to.filter((e) => choice(e).mentions_mode === 'hourly') : [];
  const lastMention: Record<string, string> = {};
  if (hourly.length) {
    const { results: lm } = await env.DB.prepare(
      `SELECT email, MAX(sent_at) AS last FROM email_queue WHERE rule = 'mention' AND sent_as IN ${SENT} AND email IN (${marks(hourly.length)})
        AND sent_at > ? GROUP BY email`,
    )
      .bind(...hourly, iso(at - 60 * 60_000))
      .all<{ email: string; last: string }>();
    for (const r of lm) lastMention[r.email] = r.last;
  }
  const rows = to.map((email) => {
    const c = choice(email);
    // Asks: right away (never held by the hour), or the next twice-a-day slot for people who chose that.
    if (rule === 'act') return { email, after: c.asks_mode === 'twice' ? nextAsksSlot(at).toISOString() : ts };
    if (c.mentions_mode === 'hourly')
      return { email, after: iso(Math.max(at, lastMention[email] ? Date.parse(lastMention[email]) + 60 * 60_000 : 0)) };
    // Mentions right away: after the wait, and the hour since the last email on this item.
    const gap = last[email] ? Date.parse(last[email]) + ITEM_GAP_MINUTES * 60_000 : 0;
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
  // Deactivated since: nothing goes. Mentions switched off (or moved to a daily/weekly roundup) since: those don't go
  // here (the roundup reads them from the bell). Asks always go.
  const person = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<any>();
  const choices = emailChoices(person || {});
  const mentionsHere = ['now', 'hourly'].includes(choices.mentions_mode);
  const skip = claimed.filter((r) => (person && !person.active) || (r.rule === 'mention' && !mentionsHere));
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

  const list = async (rs: Row[], kind: 'mentions' | 'asks', why?: string): Promise<Message> => ({
    to: email,
    toName,
    ...renderSummary(
      env,
      rs.map((r) => ({ note: notes.get(r.id)!, from: from(notes.get(r.id)!) })),
      kind,
      why,
    ),
    key: `mrq-summary-${await sha(rs.map((r) => r.id).join(','))}`,
    headers: await listHeaders(env, email, kind === 'mentions' ? 'mentions' : null),
  });

  const out: Outgoing[] = [];
  // Asks: one email each; for people who chose "twice a day", the asks due at the slot go together in one email.
  if (choices.asks_mode === 'twice' && asks.length > 1)
    out.push({ rows: asks.flat(), as: 'summary', message: await list(asks.flat(), 'asks') });
  else for (const g of asks) out.push({ rows: g, as: 'single', message: await one(g, null) });
  let allowance = mentionRows.length ? MENTION_DAILY_CAP - (await mentionEmailsToday(env, email, at)) : 0;
  if (mentionRows.length && choices.mentions_mode === 'hourly') {
    // Hourly roundup: one email listing the mentions since the last (the queue held them for the hour).
    out.push({
      rows: mentionRows,
      as: 'summary',
      message: await list(mentionRows, 'mentions', 'You’re getting this because you chose an hourly roundup of mentions.'),
    });
  } else if (mentionRows.length >= BUNDLE_THRESHOLD) {
    if (allowance > 0) {
      out.push({
        rows: mentionRows,
        as: 'summary',
        message: await list(mentionRows, 'mentions'),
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
      await sendMessages(
        env,
        o.as === 'summary'
          ? o.rows.some((r) => r.rule === 'act')
            ? 'asks_bundle'
            : 'mention_bundle'
          : o.rows.find((r) => r.rule === 'act')?.kind || o.rows[0].kind,
        [o.message],
      );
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
export function renderSummary(env: Env, items: { note: Note; from?: From }[], kind: 'mentions' | 'asks' = 'mentions', whyText?: string) {
  const count = items.length;
  const titles = [...new Set(items.map((x) => x.note.request.title || x.note.request.ref).filter(Boolean))];
  const list = `${titles.slice(0, 2).join(', ')}${titles.length > 2 ? ` and ${titles.length - 2} more` : ''}`;
  const subject =
    kind === 'asks' ? `${count} things waiting for you: ${list}` : `${count} mention${count === 1 ? '' : 's'} for you: ${list}`;
  const lead =
    kind === 'asks'
      ? `${count} things are waiting for you to act on. Here they are together, as you chose.`
      : count === 1
        ? 'You were mentioned once since the last email.'
        : `You were mentioned ${count} times. Here they are in one email.`;
  const why =
    whyText ||
    (kind === 'asks'
      ? 'You’re getting this because you were asked to act, and you chose to get these twice a day.'
      : `You’re getting this because people mentioned you ${count} times close together, so they’re in one email.`);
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

// ------------------------------------------------------------------ roundups (daily and weekly)

/**
 * Daily and weekly roundups (hourly cron; Settings → Email settings). For each person on a roundup, the kinds that are
 * due now (alerts.js roundupDue: their hour, Eastern; weekly on their day; "only on working days"): mentions (unread
 * mention notifications since the last mention roundup) and everything else (unread bell notifications, plus mentions
 * held back by the daily cap, since the last roundup of it). One email with what is due; never empty. `force` ignores
 * the time and the once-a-day check (staging tools, tests). Returns how many went.
 */
export async function sendRoundups(env: Env, opts: { at?: Date; force?: boolean; only?: string } = {}) {
  if (!emailEnabled(env) && !isStaging(env)) return 0;
  const at = opts.at || new Date();
  const { results: people } = await env.DB.prepare(
    `SELECT * FROM users WHERE active = 1 AND (email_mentions_mode IN ('daily','weekly') OR email_other_mode IN ('daily','weekly')
       OR (email_other_mode IS NULL AND email_summary = 1 AND email_updates = 1)) ${opts.only ? 'AND email = ?' : ''} LIMIT 1000`,
  )
    .bind(...(opts.only ? [opts.only] : []))
    .all<any>();
  let sent = 0;
  for (const p of people) {
    try {
      const c = emailChoices(p);
      const due = (mode: string, last: string | null) =>
        ['daily', 'weekly'].includes(mode) && (opts.force || roundupDue(at, mode, c, last));
      const mentionsDue = due(c.mentions_mode, p.mentions_roundup_sent_at);
      const otherDue = due(c.other_mode, p.email_summary_sent_at);
      if (!mentionsDue && !otherDue) continue;
      const window = (mode: string) => (mode === 'weekly' ? 7 : 1) * 864e5;
      const mSince = p.mentions_roundup_sent_at || iso(at.getTime() - window(c.mentions_mode));
      const oSince = p.email_summary_sent_at || iso(at.getTime() - window(c.other_mode));
      const unread = async (since: string) =>
        (
          await env.DB.prepare(
            `SELECT n.kind, n.text, n.actor_email, n.action_needed, n.created_at, n.link, r.ref, r.title FROM notifications n
              LEFT JOIN requests r ON r.id = n.request_id WHERE n.email = ? AND n.read_at IS NULL AND n.created_at > ? ORDER BY n.id LIMIT 300`,
          )
            .bind(p.email, since)
            .all<any>()
        ).results;
      const mentions = mentionsDue ? (await unread(mSince)).filter((x) => x.kind === 'mention') : [];
      let other: any[] = [];
      if (otherDue) {
        const muted = new Set(kindsIn(parseMutes(p.alert_mutes)));
        // Unknown kinds are 'bell' too (emailRule); muted groups only drop plain updates.
        const bell = (await unread(oSince)).filter((x) => emailRule(x.kind) === 'bell' && (x.action_needed || !muted.has(x.kind)));
        // Mentions over the day's cap (email_queue 'capped') wait for this roundup, unless mentions have their own.
        const { results: capped } = mentionsDue
          ? { results: [] as { note: string; created_at: string }[] }
          : await env.DB.prepare(
              "SELECT note, created_at FROM email_queue WHERE email = ? AND sent_as = 'capped' AND sent_at > ? ORDER BY id LIMIT 100",
            )
              .bind(p.email, oSince)
              .all<{ note: string; created_at: string }>();
        const held = capped.map((x) => {
          const n = JSON.parse(x.note) as Note;
          return { kind: n.kind, text: n.text, actor_email: n.actor, link: n.link, ref: n.request.ref, title: n.request.title };
        });
        other = [...held, ...bell];
      }
      if (!mentions.length && !other.length) continue; // never empty
      // Claim (null-safe compare with what we read), so two runs never both send it.
      const stamp = at.toISOString();
      const sets = [...(mentions.length ? ['mentions_roundup_sent_at = ?'] : []), ...(other.length ? ['email_summary_sent_at = ?'] : [])];
      const conds = [
        ...(mentions.length ? ['mentions_roundup_sent_at IS ?'] : []),
        ...(other.length ? ['email_summary_sent_at IS ?'] : []),
      ];
      const claimed = await env.DB.prepare(`UPDATE users SET ${sets.join(', ')} WHERE email = ? AND ${conds.join(' AND ')}`)
        .bind(
          ...sets.map(() => stamp),
          p.email,
          ...(mentions.length ? [p.mentions_roundup_sent_at ?? null] : []),
          ...(other.length ? [p.email_summary_sent_at ?? null] : []),
        )
        .run();
      if (!claimed.meta.changes) continue;
      const all = [...mentions, ...other];
      const names = await namesFor(env, [p.email, ...all.map((x) => x.actor_email)]);
      const photos = await directoryPhotos(env, [...new Set(all.map((x) => x.actor_email).filter((a: string) => a && a.includes('@')))]);
      const weekly = (mentions.length ? c.mentions_mode === 'weekly' : true) && (other.length ? c.other_mode === 'weekly' : true);
      const msg = renderRoundup(env, { mentions, other }, names, photos, weekly ? 'weekly' : 'daily');
      const kind = mentions.length && other.length ? 'roundup' : mentions.length ? 'mentions' : 'summary';
      try {
        await sendMessages(env, weekly ? 'weekly_roundup' : 'daily_summary', [
          {
            to: p.email,
            toName: p.name || names[p.email] || nameFromEmail(p.email),
            ...msg,
            key: `mrq-roundup-${p.email}-${stamp}`,
            headers: await listHeaders(env, p.email, kind),
          },
        ]);
        sent++;
      } catch (e) {
        // Not sent: put the stamps back so a later hour tries again.
        await quietly('roundup unclaim', () =>
          env.DB.prepare(
            'UPDATE users SET mentions_roundup_sent_at = CASE WHEN mentions_roundup_sent_at = ? THEN ? ELSE mentions_roundup_sent_at END, email_summary_sent_at = CASE WHEN email_summary_sent_at = ? THEN ? ELSE email_summary_sent_at END WHERE email = ?',
          )
            .bind(stamp, p.mentions_roundup_sent_at ?? null, stamp, p.email_summary_sent_at ?? null, p.email)
            .run(),
        );
        console.error('roundup failed', String((e as Error)?.message || e));
      }
    } catch (e) {
      console.error('roundup', String((e as Error)?.message || e));
    }
  }
  if (sent) console.log(`roundups: ${sent} sent`);
  return sent;
}
/** Older name. */
export const sendDailySummaries = sendRoundups;

function renderRoundup(
  env: Env,
  parts: { mentions: any[]; other: any[] },
  names: Record<string, string>,
  photos: Record<string, string>,
  period: 'daily' | 'weekly',
) {
  const appUrl = env.APP_URL || '';
  const m = parts.mentions.length;
  const o = parts.other.length;
  const why =
    m && o
      ? `You’re getting this because you chose a ${period} roundup.`
      : m
        ? `You’re getting this because you chose a ${period} roundup of mentions.`
        : `You’re getting this because you chose a ${period} roundup of everything else.`;
  const foot = footerParts(env, why);
  const counts = [...(m ? [`${m} mention${m === 1 ? '' : 's'}`] : []), ...(o ? [`${o} update${o === 1 ? '' : 's'}`] : [])].join(' and ');
  const subject = `Your ${period} roundup: ${counts} in Marketing requests`;
  const url = (x: any) => (x.link ? `${appUrl}${x.link}` : requestUrl(env, x.ref || ''));
  const who = (x: any) => (x.actor_email && x.actor_email.includes('@') ? names[x.actor_email] || nameFromEmail(x.actor_email) : '');
  const rows = (items: any[]) =>
    items
      .slice(0, 50)
      .map((x) => {
        const name = who(x);
        return `<tr><td width="44" valign="top" style="padding:10px 0">${emailFace(name || 'Yondr', photos[x.actor_email], 32)}</td><td valign="top" style="padding:10px 0;border-bottom:1px solid #E7ECDF">
<p style="margin:0 0 2px;font-size:12px;color:#4F6B35;font-weight:600">${esc(x.ref || '')}${x.ref ? ' · ' : ''}${esc(x.title || '')}</p>
<p style="margin:0;font-size:14px;line-height:1.45"><a href="${esc(url(x))}" style="color:#1C300B;text-decoration:none">${byline(name, x.text, true)}</a></p></td></tr>`;
      })
      .join('');
  const more = (items: any[]) =>
    items.length > 50 ? `<p style="margin:0 0 16px;font-size:14px">And ${items.length - 50} more in the portal.</p>` : '';
  const section = (title: string, items: any[]) =>
    items.length
      ? `<h2 style="margin:16px 0 4px;font-size:15px;color:#1C300B">${esc(title)}</h2>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 12px">${rows(items)}</table>${more(items)}`
      : '';
  const html = shell(
    `<h1 style="margin:0 0 16px;font-family:Fraunces,Georgia,serif;font-weight:500;font-size:24px;line-height:1.25;color:#1C300B">${esc(subject)}</h1>
<p style="margin:0 0 12px;font-size:16px;line-height:1.5">What happened on your requests that you haven’t seen in the bell yet.</p>
${section('Mentions', parts.mentions)}${section('Updates', parts.other)}
<a href="${esc(`${appUrl}/`)}" style="display:inline-block;background:#1C300B;color:#F4F9D1;text-decoration:none;font-weight:700;font-size:15px;padding:13px 22px;border-radius:999px">Open Marketing requests</a>`,
    foot.html,
  );
  const lines = (title: string, items: any[]) =>
    items.length
      ? [
          '',
          `${title}:`,
          ...items.slice(0, 50).map((x) => `${x.ref ? `${x.ref}: ` : ''}${byline(who(x), x.text)}\n${url(x)}`),
          ...(items.length > 50 ? [`And ${items.length - 50} more in the portal.`] : []),
        ]
      : [];
  const text = [
    subject,
    ...lines('Mentions', parts.mentions),
    ...lines('Updates', parts.other),
    '',
    `Open Marketing requests: ${appUrl}/`,
    '',
    foot.text,
  ].join('\n');
  return { subject, html, text };
}
