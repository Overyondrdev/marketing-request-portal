// One-click unsubscribe and the Email settings link in every email (README "Emails"; handbook 06 "Emails to people").
//
//   - Every email carries `List-Unsubscribe`. For optional kinds (mentions, the daily summary) it is a signed https link
//     here plus `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058): the mail app POSTs to it and that kind of
//     email is switched off for that person. Asks to act can't be switched off, so their header only opens Settings.
//   - The link needs no sign-in (mail apps POST without cookies): the HMAC signature over the person and the kind is the
//     only thing that lets it change anything, and all it can do is switch that one optional email off. GET never
//     changes anything (link scanners open links): it shows a page with a button that POSTs. A bad token: 400. A plain
//     visit with no token: a redirect to Email settings.
//   - The key: UNSUBSCRIBE_SECRET if set, else the RESEND_API_KEY (production) or the staging test-session key
//     (staging), each with its own prefix. Rotating that key only makes old links show "this link has expired".
//   - Kinds: 'mentions' (mentions → Off), 'summary' (everything else → Off), 'roundup' (a roundup email with both).

import { OPTIONAL_EMAILS } from '../../public/js/shared/alerts.js';

export const UNSUBSCRIBE_PATH = '/api/email/unsubscribe';
const enc = new TextEncoder();

function secret(env: Env) {
  return env.UNSUBSCRIBE_SECRET || env.RESEND_API_KEY || env.STAGING_TEST_PRIVATE_JWK || '';
}

async function hmacKey(env: Env) {
  const s = secret(env);
  if (!s) return null;
  return crypto.subtle.importKey('raw', enc.encode(`mrq-unsubscribe-v1:${s}`), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
}

const b64url = (b: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(b)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const fromB64url = (s: string) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const message = (email: string, kind: string) => enc.encode(`${email.toLowerCase()}\n${kind}`);

/** The signed one-click link for an optional kind ('mentions' | 'summary'), or null when there is no key. */
export async function unsubscribeUrl(env: Env, email: string, kind: string) {
  const key = await hmacKey(env);
  if (!key || !OPTIONAL_EMAILS.includes(kind)) return null;
  const sig = b64url(await crypto.subtle.sign('HMAC', key, message(email, kind)));
  const q = new URLSearchParams({ e: email.toLowerCase(), k: kind, s: sig });
  return `${env.APP_URL || ''}${UNSUBSCRIBE_PATH}?${q}`;
}

/** Is this a valid signature for that person and kind? Constant time (crypto.subtle.verify). */
export async function verifyUnsubscribe(env: Env, email: string, kind: string, sig: string) {
  const key = await hmacKey(env);
  if (!key || !email || !OPTIONAL_EMAILS.includes(kind) || !/^[\w-]{20,100}$/.test(sig)) return false;
  try {
    return await crypto.subtle.verify('HMAC', key, fromB64url(sig), message(email, kind));
  } catch {
    return false;
  }
}

export const settingsUrl = (env: Env) => `${env.APP_URL || ''}/settings#email`;

/**
 * The List-Unsubscribe headers for one email. `optional`: the setting it can turn off ('mentions' | 'summary'), or null
 * for asks to act (the header then only opens Email settings, and there is no one-click POST).
 */
export async function listHeaders(env: Env, email: string, optional: string | null): Promise<Record<string, string>> {
  const settings = settingsUrl(env);
  const one = optional ? await unsubscribeUrl(env, email, optional) : null;
  if (!one) return { 'List-Unsubscribe': `<${settings}>` };
  return { 'List-Unsubscribe': `<${one}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' };
}

const LABEL: Record<string, string> = {
  mentions: 'emails when someone @mentions you',
  summary: 'roundup emails of everything else',
  roundup: 'these roundup emails',
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function page(env: Env, title: string, body: string, status = 200) {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} · Yondr</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#FAFBF7;color:#1E1E1E;font:16px/1.5 Arial,sans-serif;padding:24px">
<main style="max-width:440px;background:#fff;border:1px solid #E7ECDF;border-radius:16px;padding:28px">
<h1 style="font:500 24px/1.25 Georgia,serif;margin:0 0 12px;color:#1C300B">${esc(title)}</h1>${body}
<p style="margin:20px 0 0;font-size:14px"><a href="${esc(settingsUrl(env))}" style="color:#1C300B;font-weight:700">Open Email settings</a></p></main></body></html>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
  );
}

/**
 * GET: a page with one button (nothing changes). POST (the mail app's one-click, or that button): switch the optional
 * email off for that person. No sign-in and no CSRF header: the signature is the authority, and it can only turn one
 * optional email off.
 */
export async function handleUnsubscribe(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const email = (url.searchParams.get('e') || '').toLowerCase();
  const kind = url.searchParams.get('k') || '';
  const sig = url.searchParams.get('s') || '';
  if (!['GET', 'HEAD', 'POST'].includes(request.method)) return new Response('Method not allowed', { status: 405 });
  // A plain visit (no token, e.g. an ask's link): Email settings, where the person signs in as usual.
  if (request.method !== 'POST' && !url.search) return new Response(null, { status: 302, headers: { location: settingsUrl(env) } });
  if (!(await verifyUnsubscribe(env, email, kind, sig)))
    return page(env, 'This link has expired', '<p style="margin:0">Change which emails you get in Email settings instead.</p>', 400);
  if (request.method !== 'POST')
    return page(
      env,
      'Stop these emails?',
      `<p style="margin:0 0 16px">Stop ${esc(LABEL[kind])} for <strong>${esc(email)}</strong>. You’ll still see everything in the bell, and emails asking you to act keep coming.</p>
<form method="post" action="${esc(url.pathname + url.search)}"><input type="hidden" name="List-Unsubscribe" value="One-Click">
<button type="submit" style="background:#1C300B;color:#F4F9D1;border:0;border-radius:999px;padding:12px 20px;font-weight:700;font-size:15px;cursor:pointer">Stop these emails</button></form>`,
    );
  // That kind to Off (the older columns too, so nothing maps it back on). 'roundup' (a roundup email with both): the
  // roundup of everything else off, and mentions off when they were in a daily or weekly roundup.
  const sql =
    kind === 'mentions'
      ? "UPDATE users SET email_mentions_mode = 'off', email_mentions = 0 WHERE email = ?"
      : kind === 'summary'
        ? "UPDATE users SET email_other_mode = 'off', email_summary = 0 WHERE email = ?"
        : `UPDATE users SET email_other_mode = 'off', email_summary = 0,
             email_mentions_mode = CASE WHEN email_mentions_mode IN ('daily','weekly') THEN 'off' ELSE email_mentions_mode END WHERE email = ?`;
  await env.DB.prepare(sql).bind(email).run();
  console.log(`email: one-click unsubscribe from ${kind}`);
  return page(
    env,
    'Done',
    `<p style="margin:0">You won’t get ${esc(LABEL[kind])} any more. Turn them back on in Email settings whenever you like.</p>`,
  );
}
