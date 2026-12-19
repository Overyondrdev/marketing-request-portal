// Notifications: the in-app inbox (the bell) for everyone, plus email (Resend) and optional Slack.
//   - Which notifications are emailed is one map, public/js/shared/alerts.js (README "Emails"): direct @mentions and
//     being asked to act (approve, answer a question) are emailed; the final review's daily email goes as it is;
//     everything else is bell only, plus the optional daily summary email (src/lib/email-queue.ts).
//   - Mention and ask-to-act emails wait in the email queue for a few minutes, so three or more for one person become one
//     summary (src/lib/email-queue.ts, flushed by the 5-minute cron). Each person's choices: Settings → Email and alerts.
//   - Email goes out when EMAIL_ENABLED is "on" and the RESEND_API_KEY secret is set.
//   - Slack: set the SLACK_WEBHOOK_URL secret to post new and overdue work to the marketing channel.
// Sending never blocks or fails the action that caused it: it runs in ctx.waitUntil and errors are logged.
// Staging twin (STAGING = "1"): nothing is sent. Each email is written to the staging Outbox instead (src/lib/staging.ts),
// and Slack is skipped.

import { now } from './http';
import { nameFromEmail } from './users';
import { captureEmails, isStaging } from './staging';
import { quietly } from './resilience';
import { emailRule, kindsIn, parseMutes } from '../../public/js/shared/alerts.js';
import { enqueueEmails } from './email-queue';

export interface Note {
  kind: string;
  actor: string;
  request: { id: number; ref: string; title: string; type_name?: string };
  text: string; // one sentence, shown in the bell and as the email's lead
  actionNeeded?: boolean; // the recipient has to do something
  subject?: string;
  detail?: { label: string; value: string }[]; // extra rows in the email
  quote?: string; // a comment or note to show in the email
  cta?: string; // button label
  slack?: boolean;
  link?: string; // where the bell and email lead when it isn't one request (e.g. /projects/PJ-101)
  items?: DigestItem[]; // a list of requests in the email (the final review's daily email), each with its own links
  footer?: string; // why they get this email, when it isn't "part of this request"
  anchor?: string; // an element id on the request page the email links to (e.g. c-12, a comment)
}

/** Who wrote the quote in an email (the commenter): name and Google photo (or initials). */
export interface From {
  name: string;
  photo?: string;
}

/** One request in a list email (src/lib/final-review.ts). Links are paths on this portal; photo is a Google photo URL. */
export interface DigestItem {
  ref: string;
  title: string;
  requester: string;
  photo?: string;
  manager: string;
  type: string;
  due: string;
  summary: string;
  links: { label: string; path: string; primary?: boolean }[];
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function requestUrl(env: Env, ref: string) {
  return ref ? `${env.APP_URL || ''}/requests/${ref}` : `${env.APP_URL || ''}/`;
}

export const RESEND_API = 'https://api.resend.com/emails/batch';
export const emailEnabled = (env: Env) => env.EMAIL_ENABLED === 'on' && !!env.RESEND_API_KEY;

/** Never throws: notifications follow a change that is already saved, so a failure is logged and the change stands. */
export async function notify(env: Env, ctx: ExecutionContext | undefined, to: (string | null | undefined)[], n: Note) {
  await quietly(`notify ${n.kind}`, () => deliver(env, ctx, to, n));
}

async function deliver(env: Env, ctx: ExecutionContext | undefined, to: (string | null | undefined)[], n: Note) {
  const people = [...new Set(to.filter((e): e is string => !!e && e !== n.actor && e !== 'marketing'))];
  const ts = now();
  if (people.length) {
    await quietly('bell', () =>
      env.DB.batch(
        people
          .slice(0, 100)
          .map((email) =>
            env.DB.prepare(
              'INSERT INTO notifications (email, request_id, kind, actor_email, text, action_needed, created_at, link) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            ).bind(email, n.request.id || null, n.kind, n.actor, n.text.slice(0, 500), n.actionNeeded ? 1 : 0, ts, n.link || null),
          ),
      ),
    );
  }
  const work: Promise<unknown>[] = [];
  // Email (README "Emails"): mentions and asks to act wait in the queue (one summary when there are many); the final
  // review's daily email goes at once; everything else is bell only.
  const rule = emailRule(n.kind);
  if (people.length && rule !== 'bell' && (emailEnabled(env) || isStaging(env)))
    work.push(rule === 'digest' ? sendEmails(env, people, n) : enqueueEmails(env, people, n, rule));
  if (n.slack && env.SLACK_WEBHOOK_URL && !isStaging(env)) work.push(postSlack(env, n));
  if (!work.length) return;
  const all = Promise.allSettled(work).then((r) => r.forEach((x) => x.status === 'rejected' && console.error('notify', x.reason)));
  if (ctx) ctx.waitUntil(all);
  else await all;
}

async function sendEmails(env: Env, people: string[], n: Note) {
  // The emails sent at once (the final review's daily email, which its reader asked for). Deactivated people get none.
  const { results } = await env.DB.prepare(`SELECT email FROM users WHERE email IN (${people.map(() => '?').join(',')}) AND active = 0`)
    .bind(...people)
    .all<{ email: string }>();
  const off = new Set(results.map((r) => r.email));
  const recipients = people.filter((e) => !off.has(e));
  const { results: named } = await env.DB.prepare(
    `SELECT email, name FROM users WHERE email IN (${[n.actor, ...recipients].map(() => '?').join(',')})`,
  )
    .bind(n.actor, ...recipients)
    .all<{ email: string; name: string | null }>();
  const names = Object.fromEntries(named.map((r) => [r.email, r.name || nameFromEmail(r.email)]));
  const subject = n.subject || `${n.request.ref}: ${n.request.title || 'Marketing request'}`;
  const { html, text } = renderEmail(env, n);
  if (!recipients.length) return;
  const fromName = (env.MAIL_FROM_NAME || 'Yondr Marketing Requests').replace(/["<>]/g, '');
  const address = (email: string) => `${(names[email] || nameFromEmail(email)).replace(/["<>]/g, '')} <${email}>`;
  if (isStaging(env))
    return captureEmails(
      env,
      n.kind,
      recipients.map((email) => ({ to: email, reply_to: n.actor && n.actor.includes('@') ? n.actor : undefined, subject, html, text })),
    );
  // One message per person, so nobody sees who else was told and replies stay private. Resend's batch endpoint
  // sends up to 100 messages in one call.
  for (let i = 0; i < recipients.length; i += 100) {
    const batch = recipients.slice(i, i + 100).map((email) => ({
      from: `${fromName} <${env.MAIL_FROM}>`,
      to: [address(email)],
      ...(n.actor && n.actor.includes('@') ? { reply_to: [address(n.actor)] } : {}),
      subject,
      html,
      text,
      tags: [{ name: 'kind', value: n.kind.replace(/[^\w-]/g, '_') }],
    }));
    const res = await fetch(RESEND_API, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY}`,
        'content-type': 'application/json',
        // Resend ignores a repeat with the same key (e.g. a retried Worker), so nobody gets the email twice.
        'idempotency-key': `${n.request.ref || 'none'}-${n.kind}-${Date.now()}-${i}`.slice(0, 256),
      },
      body: JSON.stringify(batch),
    });
    if (!res.ok) console.error('resend', res.status, (await res.text()).slice(0, 500));
  }
}

/** One email to one person, for sendMessages. `key` makes a retry harmless (Resend ignores a repeat for 24 hours). */
export interface Message {
  to: string;
  toName: string;
  replyTo?: { email: string; name: string };
  subject: string;
  html: string;
  text: string;
  key: string;
}

/**
 * Send emails (the email queue and the daily summary). Staging: into the Outbox. Throws if Resend refuses, so the caller
 * keeps them for the next run. One Resend call per message, each with its own idempotency key.
 */
export async function sendMessages(env: Env, kind: string, messages: Message[]) {
  if (!messages.length) return;
  if (isStaging(env))
    return captureEmails(
      env,
      kind,
      messages.map((m) => ({ to: m.to, reply_to: m.replyTo?.email, subject: m.subject, html: m.html, text: m.text })),
    );
  const fromName = (env.MAIL_FROM_NAME || 'Yondr Marketing Requests').replace(/["<>]/g, '');
  const address = (name: string, email: string) => `${name.replace(/["<>]/g, '')} <${email}>`;
  for (const m of messages) {
    const res = await fetch(RESEND_API, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY}`,
        'content-type': 'application/json',
        'idempotency-key': m.key.slice(0, 256),
      },
      body: JSON.stringify([
        {
          from: `${fromName} <${env.MAIL_FROM}>`,
          to: [address(m.toName, m.to)],
          ...(m.replyTo ? { reply_to: [address(m.replyTo.name, m.replyTo.email)] } : {}),
          subject: m.subject,
          html: m.html,
          text: m.text,
          tags: [{ name: 'kind', value: kind.replace(/[^\w-]/g, '_') }],
        },
      ]),
    });
    if (!res.ok) throw new Error(`resend ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
}

export const FOOTER = "You get this because you're part of this request. Change this in Settings → Email and alerts.";

/** Where a notification leads: its own link, or the request (at the comment, when there is one). */
export function noteUrl(env: Env, n: Note) {
  return (n.link ? `${env.APP_URL || ''}${n.link}` : requestUrl(env, n.request.ref)) + (n.anchor && !n.link ? `#${n.anchor}` : '');
}

/** The commenter's photo (Google's photo host only) or their initials, as a round avatar for email. */
export function emailFace(name: string, photo?: string, size = 36) {
  return photo && PHOTO.test(photo)
    ? `<img src="${esc(photo)}" width="${size}" height="${size}" alt="" style="display:block;width:${size}px;height:${size}px;border-radius:50%">`
    : `<div style="width:${size}px;height:${size}px;border-radius:50%;background:#E7ECDF;color:#1C300B;font-size:${Math.round(size * 0.36)}px;font-weight:700;line-height:${size}px;text-align:center">${esc(initials(name))}</div>`;
}

/** The quote with who wrote it: their avatar and name above the words (comments, questions, mentions). */
function quoteBlock(n: Note, from?: From) {
  if (!n.quote) return '';
  const words = `<blockquote style="margin:0 0 20px;padding:12px 16px;background:#F4F9D1;border-left:3px solid #9DAE7E;border-radius:8px;font-size:15px;line-height:1.5;white-space:pre-wrap">${esc(n.quote.slice(0, 1500))}</blockquote>`;
  if (!from) return words;
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 8px"><tr><td width="46" valign="middle">${emailFace(from.name, from.photo)}</td><td valign="middle" style="font-size:15px;line-height:1.4"><strong>${esc(from.name)}</strong></td></tr></table>
${words}`;
}

export function renderEmail(env: Env, n: Note, from?: From): { html: string; text: string } {
  const url = noteUrl(env, n);
  const rows = [...(n.request.type_name ? [{ label: 'Request', value: n.request.type_name }] : []), ...(n.detail || [])].filter(
    (r) => r.value,
  );
  const cta = n.cta || (n.actionNeeded ? 'Open the request' : 'View the request');
  const html = `<!doctype html><html><body style="margin:0;background:#FAFBF7;font-family:'Inter Tight',Arial,sans-serif;color:#1E1E1E">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAFBF7;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #E7ECDF;border-radius:16px;overflow:hidden">
<tr><td style="background:#1C300B;padding:18px 28px;color:#F4F9D1;font-size:12px;letter-spacing:.14em;text-transform:uppercase;font-weight:600">Yondr · Marketing requests</td></tr>
<tr><td style="padding:28px">
${n.request.ref ? `<p style="margin:0 0 6px;font-size:13px;color:#4F6B35;font-weight:600">${esc(n.request.ref)}</p>` : ''}
<h1 style="margin:0 0 16px;font-family:Fraunces,Georgia,serif;font-weight:500;font-size:24px;line-height:1.25;color:#1C300B">${esc(n.request.title || 'Marketing request')}</h1>
<p style="margin:0 0 20px;font-size:16px;line-height:1.5">${esc(n.text)}</p>
${quoteBlock(n, from)}
${
  rows.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 24px;font-size:14px;line-height:1.5">${rows
        .map(
          (r) =>
            `<tr><td style="padding:3px 16px 3px 0;color:#4F6B35;white-space:nowrap;vertical-align:top">${esc(r.label)}</td><td style="padding:3px 0;white-space:pre-wrap">${esc(r.value.slice(0, 600))}</td></tr>`,
        )
        .join('')}</table>`
    : ''
}
${n.items?.length ? renderItems(env, n.items) : ''}
<a href="${esc(url)}" style="display:inline-block;background:${n.actionNeeded ? '#DAFF6B' : '#1C300B'};color:${n.actionNeeded ? '#1C300B' : '#F4F9D1'};text-decoration:none;font-weight:700;font-size:15px;padding:13px 22px;border-radius:999px">${esc(cta)}</a>
</td></tr>
<tr><td style="padding:16px 28px;border-top:1px solid #E7ECDF;font-size:12px;color:#4F6B35">${esc(n.footer || FOOTER)}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [
    `${n.request.ref}: ${n.request.title || 'Marketing request'}`,
    '',
    n.text,
    ...(n.quote ? ['', ...(from ? [`${from.name}:`] : []), n.quote] : []),
    '',
    ...rows.map((r) => `${r.label}: ${r.value}`),
    ...(n.items || []).flatMap((i) => [
      '',
      `${i.ref}: ${i.title}`,
      `Requested by ${i.requester} · approved by ${i.manager} · ${i.type}${i.due ? ` · due ${i.due}` : ''}`,
      ...(i.summary ? [i.summary] : []),
      ...i.links.map((l) => `${l.label}: ${env.APP_URL || ''}${l.path}`),
    ]),
    '',
    `${cta}: ${url}`,
    '',
    n.footer || FOOTER,
  ].join('\n');
  return { html, text };
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('') || '?';
const PHOTO = /^https:\/\/lh3\.googleusercontent\.com\//;

/** The requests in a list email: a card each, with the requester's photo (or initials) and its links. */
function renderItems(env: Env, items: DigestItem[]) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;border-collapse:separate;border-spacing:0 10px">${items
    .map((i) => {
      const face = emailFace(i.requester, i.photo);
      const links = i.links
        .map(
          (l) =>
            `<a href="${esc(`${env.APP_URL || ''}${l.path}`)}" style="display:inline-block;margin:0 8px 0 0;padding:8px 16px;border-radius:999px;font-size:14px;font-weight:700;text-decoration:none;${l.primary ? 'background:#1C300B;color:#F4F9D1' : 'background:#ffffff;color:#1C300B;border:1.5px solid #1C300B'}">${esc(l.label)}</a>`,
        )
        .join('');
      return `<tr><td style="border:1px solid #E7ECDF;border-radius:12px;padding:16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td width="48" valign="top">${face}</td><td valign="top">
<p style="margin:0 0 2px;font-size:12px;color:#4F6B35;font-weight:600">${esc(i.ref)} · ${esc(i.type)}</p>
<p style="margin:0 0 6px;font-family:Fraunces,Georgia,serif;font-size:18px;line-height:1.3;color:#1C300B">${esc(i.title)}</p>
<p style="margin:0 0 8px;font-size:14px;line-height:1.5;color:#1E1E1E">Requested by <strong>${esc(i.requester)}</strong> · approved by ${esc(i.manager)}${i.due ? ` · due ${esc(i.due)}` : ''}</p>
${i.summary ? `<p style="margin:0 0 12px;font-size:14px;line-height:1.5;color:#3C4A2E">${esc(i.summary.slice(0, 280))}</p>` : ''}
${links}
</td></tr></table></td></tr>`;
    })
    .join('')}</table>`;
}

async function postSlack(env: Env, n: Note) {
  const url = n.link ? `${env.APP_URL || ''}${n.link}` : requestUrl(env, n.request.ref);
  await fetch(env.SLACK_WEBHOOK_URL!, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: `${n.text} <${url}|${n.request.ref}: ${n.request.title.replace(/[<>|]/g, '')}>` }),
  });
}

// ------------------------------------------------------------------ the bell
/** The bell's filter for muted groups (Settings → Email and alerts): plain updates in them are hidden; asks never. */
export function muteFilter(mutes: string[] = [], col = 'n.') {
  const kinds = kindsIn(parseMutes(mutes));
  return kinds.length
    ? { sql: ` AND (${col}action_needed = 1 OR ${col}kind NOT IN (${kinds.map(() => '?').join(',')}))`, args: kinds }
    : { sql: '', args: [] as string[] };
}

export async function inbox(env: Env, email: string, mutes: string[] = []) {
  const f = muteFilter(mutes);
  const g = muteFilter(mutes, '');
  const [items, unread] = await env.DB.batch([
    env.DB.prepare(
      `SELECT n.id, n.kind, n.text, n.actor_email, n.action_needed, n.created_at, n.read_at, n.link, r.ref, r.title, p.name AS project_name
       FROM notifications n LEFT JOIN requests r ON r.id = n.request_id LEFT JOIN projects p ON p.id = r.project_id
       WHERE n.email = ?${f.sql} ORDER BY n.id DESC LIMIT 50`,
    ).bind(email, ...f.args),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE email = ? AND read_at IS NULL${g.sql}`).bind(email, ...g.args),
  ]);
  return { items: items.results, unread: (unread.results[0] as any)?.n || 0 };
}

export async function markRead(env: Env, email: string, b: { all?: boolean; id?: number; ref?: string }) {
  const ts = now();
  if (b.all) await env.DB.prepare('UPDATE notifications SET read_at = ? WHERE email = ? AND read_at IS NULL').bind(ts, email).run();
  else if (Number.isInteger(b.id))
    await env.DB.prepare('UPDATE notifications SET read_at = ? WHERE email = ? AND id = ?').bind(ts, email, b.id).run();
  else if (b.ref)
    await env.DB.prepare(
      'UPDATE notifications SET read_at = ? WHERE email = ? AND read_at IS NULL AND request_id = (SELECT id FROM requests WHERE ref = ?)',
    )
      .bind(ts, email, b.ref)
      .run();
}
