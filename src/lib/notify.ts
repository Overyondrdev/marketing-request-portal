// Notifications: the in-app inbox (the bell) for everyone, plus email (Resend) and optional Slack.
//   - Which notifications are emailed is one map, public/js/shared/alerts.js, following the platform's email rule
//     (owner, 20 Dec 2026; README "Emails"): asks to act are emailed right away and can't be switched off; @mentions after
//     10 minutes (three or more in one email; can be switched off); everything else is bell only, plus the optional daily
//     summary. Never about your own action; at most one email per item per person per hour.
//   - Every email goes through the email queue (src/lib/email-queue.ts): asks are sent from it at once, mentions when
//     their wait is over (the 5-minute cron). Each email has a "why you got this" line, an Email settings link and
//     List-Unsubscribe headers (src/lib/unsubscribe.ts).
//   - Email goes out when EMAIL_ENABLED is "on" and the RESEND_API_KEY secret is set.
//   - Slack: set the SLACK_WEBHOOK_URL secret to post new and overdue work to the marketing channel.
// Sending never blocks or fails the action that caused it: it runs in ctx.waitUntil and errors are logged.
// Staging twin (STAGING = "1"): nothing is sent. Each email is written to the staging Outbox instead (src/lib/staging.ts),
// and Slack is skipped.

import { now } from './http';
import { captureEmails, isStaging } from './staging';
import { quietly } from './resilience';
import { emailRule, kindsIn, parseMutes, whyLine } from '../../public/js/shared/alerts.js';
import { enqueueEmails, flushPeople } from './email-queue';
import { settingsUrl } from './unsubscribe';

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
  footer?: string; // why they get this email, when the kind's own reason (alerts.js whyLine) doesn't say it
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
  // Email (README "Emails"): asks to act and mentions go in the queue; asks are sent from it right away (unless this
  // item had an email in the last hour), mentions after their wait (the 5-minute cron). Everything else: bell only.
  const rule = emailRule(n.kind);
  if (people.length && rule !== 'bell' && (emailEnabled(env) || isStaging(env)))
    work.push(
      enqueueEmails(env, people, n, rule as 'act' | 'mention').then((due) => (rule === 'act' && due.length ? flushPeople(env, due) : null)),
    );
  if (n.slack && env.SLACK_WEBHOOK_URL && !isStaging(env)) work.push(postSlack(env, n));
  if (!work.length) return;
  const all = Promise.allSettled(work).then((r) => r.forEach((x) => x.status === 'rejected' && console.error('notify', x.reason)));
  if (ctx) ctx.waitUntil(all);
  else await all;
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
  headers?: Record<string, string>; // List-Unsubscribe (src/lib/unsubscribe.ts)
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
      messages.map((m) => ({ to: m.to, reply_to: m.replyTo?.email, subject: m.subject, html: m.html, text: m.text, headers: m.headers })),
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
          ...(m.headers ? { headers: m.headers } : {}),
          tags: [{ name: 'kind', value: kind.replace(/[^\w-]/g, '_') }],
        },
      ]),
    });
    if (!res.ok) throw new Error(`resend ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
}

/** The footer of every email: why it was sent, and the way to Email settings (HTML and plain text). */
export function footerParts(env: Env, why: string) {
  const url = settingsUrl(env);
  return {
    html: `${esc(why)} <a href="${esc(url)}" style="color:#1C300B;font-weight:600">Email settings</a>`,
    text: `${why}\nEmail settings: ${url}`,
  };
}

/** Another update on the same item that goes in the same email (at most one email per item per person per hour). */
export interface Also {
  from?: From;
  text: string;
  quote?: string;
}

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

export function renderEmail(env: Env, n: Note, from?: From, also: Also[] = []): { html: string; text: string } {
  const url = noteUrl(env, n);
  const foot = footerParts(env, n.footer || whyLine(n.kind, from?.name));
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
${also.length ? renderAlso(also) : ''}
<a href="${esc(url)}" style="display:inline-block;background:${n.actionNeeded ? '#DAFF6B' : '#1C300B'};color:${n.actionNeeded ? '#1C300B' : '#F4F9D1'};text-decoration:none;font-weight:700;font-size:15px;padding:13px 22px;border-radius:999px">${esc(cta)}</a>
</td></tr>
<tr><td style="padding:16px 28px;border-top:1px solid #E7ECDF;font-size:12px;color:#4F6B35">${foot.html}</td></tr>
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
    ...(also.length
      ? [
          '',
          'Also on this request:',
          ...also.map((a) => `- ${a.from ? `${a.from.name}: ` : ''}${a.text}${a.quote ? ` "${a.quote.slice(0, 280)}"` : ''}`),
        ]
      : []),
    '',
    `${cta}: ${url}`,
    '',
    foot.text,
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

/** Other updates on the same request since its last email, under the main one. */
function renderAlso(also: Also[]) {
  return `<p style="margin:0 0 8px;font-size:13px;color:#4F6B35;font-weight:600">Also on this request</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px">${also
    .map(
      (a) =>
        `<tr><td style="padding:6px 0;border-bottom:1px solid #E7ECDF;font-size:14px;line-height:1.45">${a.from ? `<strong>${esc(a.from.name)}</strong> · ` : ''}${esc(a.text)}${a.quote ? `<br><span style="color:#3C4A2E;white-space:pre-wrap">${esc(a.quote.slice(0, 280))}${a.quote.length > 280 ? '…' : ''}</span>` : ''}</td></tr>`,
    )
    .join('')}</table>`;
}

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
