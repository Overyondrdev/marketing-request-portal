// The staging twin (https://staging-requests.overyondrdev.com, `wrangler deploy --env staging`). Everything here is OFF
// unless the Worker runs with STAGING = "1", which only the `staging` environment in wrangler.jsonc sets
// (scripts/check-staging.mjs fails the build if the production config ever gets it). In production every /__staging/
// path is a plain 404 and the test sign-in below never runs.
//
// What staging adds:
//   - A test sign-in for the fictional people in ./test-people.js: a `yondr_test_session` cookie (this host only), signed
//     with a staging-only key pair. It's verified by the unchanged ./yondr-session.js, given the staging PUBLIC key
//     (STAGING_TEST_JWK) instead of the real one. Production has no STAGING_TEST_JWK, so it can't accept one, and the
//     test key's kid never matches the real key's.
//   - Test sign-ins are handed out by POST /__staging/test-login to (a) the end-to-end tests, holding a CI key (the
//     GitHub secret STAGING_TEST_SESSION_KEY; only its SHA-256 is stored here), or (b) an owner signed in for real,
//     who wants to try the portal as another role.
//   - POST /__staging/reset (CI key): empties the staging database and file bucket, then recreates the test people.
//     The database then holds the end-to-end tests' data (body { demo: true }: the demo's, as `npm run seed:staging`
//     and "Reset the demo"). Yondr Tasks' twin is told which (tasksScope): the tests' projects go to its tests'
//     database, and after a demo seed it gets the link ids we still have, so its demo keeps one project per request.
//   - Email never leaves staging: notify() writes each message to the Outbox (/__staging/outbox) instead of Resend.
//   - A "STAGING · test data" ribbon on every page.

import { owners } from './users';
import { TEST_EMAILS, TEST_PEOPLE, TEST_ROUTING } from './test-people.js';
import { loginUrl, readCookie, verifySession, yondrUser, SESSION_AUDIENCE, SESSION_ISSUER } from './yondr-session.js';
import { OWNER_STAND_IN_COOKIE, ROLE_PEOPLE, ROLEBAR_JS, ownerStandIn, walkthrough } from './staging-roles';
import { seedDemo } from './demo-seed.js';
import { syncTasksDemo } from './tasks';

export const TEST_COOKIE = 'yondr_test_session';
const TEST_SESSION_SECONDS = 2 * 3600;
const KEY_HEADER = 'x-staging-key';

export const isStaging = (env: Pick<Env, 'STAGING'>) => env.STAGING === '1';

// ------------------------------------------------------------------ test sign-in

/** The fictional test person signed in on staging, or null (always null in production). */
export async function stagingTestUser(request: Request, env: Env): Promise<{ email: string } | null> {
  if (!isStaging(env) || !env.STAGING_TEST_JWK) return null;
  const token = readCookie(request, TEST_COOKIE);
  // No one being acted as: the end-to-end tests' stand-in for a real owner (CI key only), if any.
  if (!token) {
    const owner = await ownerStandIn(request, env);
    return owner ? { email: owner } : null;
  }
  // The same verification as a real session, against the staging test key instead of the Yondr sign-in's key.
  const user = await verifySession(token, {
    YONDR_AUTH_PUBLIC_JWK: env.STAGING_TEST_JWK,
    ALLOWED_EMAIL_DOMAINS: env.ALLOWED_EMAIL_DOMAINS,
  });
  return user && TEST_EMAILS.includes(user.email) ? { email: user.email } : null;
}

const b64u = (b: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(b)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const enc = (o: unknown) => b64u(new TextEncoder().encode(JSON.stringify(o)));

/** A session token for a test person, signed with the staging-only private key (Worker secret STAGING_TEST_PRIVATE_JWK). */
export async function mintTestSession(env: Env, email: string): Promise<string> {
  if (!isStaging(env) || !env.STAGING_TEST_PRIVATE_JWK || !env.STAGING_TEST_JWK) throw new Error('test sign-in is not set up');
  const pub = JSON.parse(env.STAGING_TEST_JWK);
  const priv = JSON.parse(env.STAGING_TEST_PRIVATE_JWK);
  const key = await crypto.subtle.importKey(
    'jwk',
    { kty: priv.kty, crv: priv.crv, x: priv.x, y: priv.y, d: priv.d },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const person = Object.values(TEST_PEOPLE).find((p) => p.email === email);
  const now = Math.floor(Date.now() / 1000);
  const h = enc({ alg: 'ES256', typ: 'JWT', kid: pub.kid });
  const p = enc({
    typ: 'session',
    iss: SESSION_ISSUER,
    aud: SESSION_AUDIENCE,
    email,
    name: person?.name || null,
    staging_test: true,
    iat: now,
    nbf: now,
    exp: now + TEST_SESSION_SECONDS,
  });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}

const sha256 = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

/** Is this request carrying a valid (unrevoked) CI key? */
async function hasCiKey(request: Request, env: Env): Promise<boolean> {
  const key = request.headers.get(KEY_HEADER) || '';
  if (key.length < 32) return false;
  const hash = await sha256(key);
  const row = await env.DB.prepare('SELECT hash FROM staging_test_keys WHERE hash = ? AND revoked_at IS NULL').bind(hash).first();
  if (!row) return false;
  await env.DB.prepare('UPDATE staging_test_keys SET last_used_at = ? WHERE hash = ?').bind(new Date().toISOString(), hash).run();
  return true;
}

/** An owner signed in with their real Yondr account (never a test session). */
async function realOwner(request: Request, env: Env): Promise<string | null> {
  const user = await yondrUser(request, env);
  return user && owners(env).includes(user.email) ? user.email : null;
}

const sameOrigin = (request: Request, url: URL) => {
  const origin = request.headers.get('origin');
  return !!origin && new URL(origin).host === url.host;
};

// ------------------------------------------------------------------ staging-only tables (never in production)

let tablesReady = false;
export async function stagingTables(env: Env) {
  if (tablesReady) return;
  await env.DB.batch([
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS staging_test_keys (hash TEXT PRIMARY KEY, label TEXT NOT NULL, created_by TEXT NOT NULL,
        created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT)`,
    ),
    // What the database holds now: 'tasks_scope' = 'demo' or 'e2e' (tasksScope).
    env.DB.prepare('CREATE TABLE IF NOT EXISTS staging_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)'),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS staging_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, kind TEXT,
        to_email TEXT NOT NULL, reply_to TEXT, subject TEXT NOT NULL, text TEXT NOT NULL, html TEXT NOT NULL)`,
    ),
  ]);
  // The headers each email would have carried (List-Unsubscribe; README "Emails"), added later: once per database.
  const cols = await env.DB.prepare("SELECT name FROM pragma_table_info('staging_outbox')").all<{ name: string }>();
  if (!cols.results.some((c) => c.name === 'headers')) await env.DB.prepare('ALTER TABLE staging_outbox ADD COLUMN headers TEXT').run();
  tablesReady = true;
}

/** Staging: keep the email in the Outbox instead of sending it. */
export async function captureEmails(
  env: Env,
  kind: string,
  messages: { to: string; reply_to?: string; subject: string; html: string; text: string; headers?: Record<string, string> }[],
) {
  if (!messages.length) return;
  await stagingTables(env);
  const ts = new Date().toISOString();
  await env.DB.batch(
    messages.map((m) =>
      env.DB.prepare(
        'INSERT INTO staging_outbox (created_at, kind, to_email, reply_to, subject, text, html, headers) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(ts, kind, m.to, m.reply_to || null, m.subject, m.text, m.html, m.headers ? JSON.stringify(m.headers) : null),
    ),
  );
}

// ------------------------------------------------------------------ reset

/**
 * Staging: does the database hold the demo or the end-to-end tests' data? Calls to Yondr Tasks' twin say so
 * (x-staging-scope), so the tests' projects land in its tests' database, never in the demo people review there.
 * 'demo' until a CI reset says otherwise. Production: null (never sent).
 */
export async function tasksScope(env: Env): Promise<'demo' | 'e2e' | null> {
  if (!isStaging(env)) return null;
  await stagingTables(env);
  const row = await env.DB.prepare("SELECT value FROM staging_state WHERE key = 'tasks_scope'").first<{ value: string }>();
  return row?.value === 'e2e' ? 'e2e' : 'demo';
}

/** Empty every portal table (not the CI keys) and the file bucket, then recreate the test people and routing. */
export async function resetStaging(env: Env, { scope = 'demo' }: { scope?: 'demo' | 'e2e' } = {}) {
  if (!isStaging(env)) throw new Error('not staging');
  await stagingTables(env);
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT IN ('d1_migrations', 'staging_test_keys')",
  ).all<{ name: string }>();
  await env.DB.batch([
    env.DB.prepare('PRAGMA defer_foreign_keys = on'),
    // request_steps (migration 0020) has no ON DELETE CASCADE: empty it before the requests it points to.
    ...results
      .sort((a, b) => Number(b.name === 'request_steps') - Number(a.name === 'request_steps'))
      .map((t) => env.DB.prepare(`DELETE FROM "${t.name.replace(/"/g, '')}"`)),
    env.DB.prepare("DELETE FROM sqlite_sequence WHERE name <> 'staging_test_keys'"),
  ]);
  let cursor: string | undefined;
  do {
    const page = await env.FILES.list({ cursor, limit: 1000 });
    if (page.objects.length) await env.FILES.delete(page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const ts = new Date().toISOString();
  await env.DB.batch([
    ...Object.values(TEST_PEOPLE).map((p) =>
      env.DB.prepare(
        // The fictional people's departments stand in for what the staff directory says (department_source
        // 'directory'): pre-filled, still each person's to change (public/js/shared/departments.js).
        `INSERT INTO users (email, name, title, department, department_source, manager_email, role, is_approver, added_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'directory', ?, ?, ?, 'staging-reset', ?, ?)`,
      ).bind(p.email, p.name, p.title, p.department, p.manager || null, p.role, p.is_approver ? 1 : 0, ts, ts),
    ),
    ...Object.entries(TEST_ROUTING).map(([type, who]) =>
      env.DB.prepare('INSERT INTO type_settings (type_id, default_assignee, updated_by, updated_at) VALUES (?, ?, ?, ?)').bind(
        type,
        who,
        'staging-reset',
        ts,
      ),
    ),
    env.DB.prepare("INSERT OR REPLACE INTO staging_state (key, value) VALUES ('tasks_scope', ?)").bind(scope),
  ]);
  return { people: TEST_EMAILS.length, scope };
}

/** Move a request's history back `days` days (and set its due date), so it looks quiet or overdue. Staging only. */
export async function ageRequest(env: Env, ref: string, daysIn: number, dueDate?: string) {
  if (!isStaging(env)) return false;
  const days = Math.max(0, Math.min(60, Math.round(daysIn)));
  const r = await env.DB.prepare('SELECT id FROM requests WHERE ref = ?').bind(ref.toUpperCase()).first<{ id: number }>();
  if (!r) return false;
  const shift = (col: string) =>
    `${col} = CASE WHEN ${col} IS NULL THEN NULL ELSE strftime('%Y-%m-%dT%H:%M:%fZ', ${col}, '-${days} days') END`;
  const cols = [
    'created_at',
    'updated_at',
    'submitted_at',
    'first_submitted_at',
    'brief_started_at',
    'approved_at',
    'decided_at',
    'started_at',
    'assigned_at',
  ];
  await env.DB.batch([
    env.DB.prepare(`UPDATE events SET ${shift('created_at')} WHERE request_id = ?`).bind(r.id),
    env.DB.prepare(`UPDATE comments SET ${shift('created_at')} WHERE request_id = ?`).bind(r.id),
    env.DB.prepare(`UPDATE requests SET ${cols.map(shift).join(', ')} WHERE id = ?`).bind(r.id),
    ...(/^\d{4}-\d{2}-\d{2}$/.test(dueDate || '')
      ? [env.DB.prepare('UPDATE requests SET due_date = ? WHERE id = ?').bind(dueDate, r.id)]
      : []),
  ]);
  return true;
}

/** Empty staging and fill it with the demo data, through the portal's own API (as each fictional person). */
export async function resetDemo(env: Env, origin: string, dispatch: (r: Request) => Promise<Response>) {
  await resetStaging(env);
  const sessions = new Map<string, string>();
  const call = async (who: string, method: string, path: string, body?: unknown, file?: { type: string; data: Uint8Array }) => {
    if (!sessions.has(who)) sessions.set(who, await mintTestSession(env, who));
    const res = await dispatch(
      new Request(origin + path, {
        method,
        headers: {
          cookie: `${TEST_COOKIE}=${sessions.get(who)}`,
          'x-requested-with': 'mrp',
          origin,
          'content-type': file ? file.type : 'application/json',
          ...(file ? { 'content-length': String(file.data.byteLength) } : {}),
        },
        body: file ? file.data : body ? JSON.stringify(body) : undefined,
      }),
    );
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${method} ${path} as ${who}: ${res.status} ${JSON.stringify(data).slice(0, 200)}`);
    return data;
  };
  const out = await seedDemo({ call, age: (ref: string, b: any) => ageRequest(env, ref, b.days, b.due_date), parallel: true });
  await syncTasksDemo(env);
  return out;
}

// The owner of the role bar: a real owner signed in with their own account, or the tests' stand-in (CI key only).
async function barOwner(request: Request, env: Env): Promise<string | null> {
  return (await realOwner(request, env)) || (await ownerStandIn(request, env));
}

// ------------------------------------------------------------------ pages and endpoints

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });

function page(title: string, body: string, status = 200, headers: Record<string, string> = {}) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>${esc(title)} · Staging · Marketing requests</title>
<style>
body{margin:0;background:#FAFBF7;color:#1E1E1E;font:16px/1.5 'Inter Tight',Arial,sans-serif}
main{max-width:880px;margin:0 auto;padding:24px 16px 96px}
h1{font:500 30px/1.2 Fraunces,Georgia,serif;color:#1C300B;margin:8px 0 12px}
h2{font:500 21px/1.3 Fraunces,Georgia,serif;color:#1C300B;margin:28px 0 8px}
a{color:#1C300B}
.card{background:#fff;border:1px solid #E7ECDF;border-radius:12px;padding:14px 16px;margin:10px 0;overflow-wrap:anywhere}
.muted{color:#4F6B35;font-size:14px}
button{font:600 15px/1 'Inter Tight',Arial,sans-serif;background:#1C300B;color:#F4F9D1;border:0;border-radius:999px;padding:11px 18px;cursor:pointer}
button.alt{background:#DAFF6B;color:#1C300B}
button:focus-visible,a:focus-visible,input:focus-visible{outline:3px solid #9DAE7E;outline-offset:2px}
input{font:inherit;padding:9px 12px;border:1px solid #9DAE7E;border-radius:8px;max-width:100%}
pre{white-space:pre-wrap;font:14px/1.5 ui-monospace,Menlo,monospace;margin:8px 0 0}
code.key{display:block;padding:12px;background:#F4F9D1;border-radius:8px;font-size:15px;user-select:all;overflow-wrap:anywhere}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
form{margin:0}
</style></head><body>${RIBBON}<main><p class="muted"><a href="/">← Marketing requests (staging)</a> · <a href="/__staging/">Staging tools</a> · <a href="/__staging/outbox">Outbox</a></p>${body}</main></body></html>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, no-transform', ...headers } },
  );
}

/** The ribbon on every staging page, so nobody mistakes it for the live portal. */
export const RIBBON =
  '<div role="note" aria-label="Staging" style="position:fixed;z-index:2147483646;left:50%;bottom:10px;transform:translateX(-50%);max-width:calc(100% - 24px);box-sizing:border-box;background:#B3261E;color:#fff;font:700 13px/1.3 Arial,sans-serif;letter-spacing:.04em;padding:7px 14px;border-radius:999px;box-shadow:0 2px 10px rgba(0,0,0,.25);text-align:center">STAGING · test data, not the live portal · <a href="/__staging/outbox" style="color:#fff">Outbox</a> · <a href="/__staging/" style="color:#fff">Staging tools</a></div>';

/** The feedback tool's staging twin: staging pages load its widget, so nothing from staging reaches live feedback. */
export const STAGING_FEEDBACK = 'https://staging-feedback.overyondrdev.com';

/** Add the ribbon to an HTML response (staging only). */
export async function withRibbon(res: Response): Promise<Response> {
  if (!(res.headers.get('content-type') || '').includes('text/html') || !res.body) return res;
  const html = await res.text();
  if (html.includes('aria-label="Staging"')) return new Response(html, res);
  // The owner's role bar (src/lib/staging-roles.ts) loads on every staging page; it shows itself only to owners.
  const out = html
    .replace(/<title>/i, '<title>[STAGING] ')
    .replace(/<body([^>]*)>/i, (m) => m + RIBBON)
    .replace(/<\/head>/i, '<script type="module" src="/__staging/rolebar.js"></script></head>')
    // The feedback widget from the feedback tool's staging twin (the CSP allows it on staging: secure() in lib/http.ts).
    .replace('https://feedback.overyondrdev.com/widget.js', `${STAGING_FEEDBACK}/widget.js`);
  const headers = new Headers(res.headers);
  headers.delete('etag');
  headers.delete('content-length');
  // no-transform: Cloudflare then leaves the page as it is and doesn't add its Web Analytics beacon (a zone setting for
  // overyondrdev.com), which the CSP blocks: one console error on every staging page, nothing measured.
  const cc = headers.get('cache-control');
  headers.set('cache-control', cc ? (/no-transform/i.test(cc) ? cc : `${cc}, no-transform`) : 'no-cache, no-transform');
  return new Response(out, { status: res.status, headers });
}

const testCookie = (value: string, maxAge: number) => `${TEST_COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;

/**
 * Every /__staging/ path. `signedIn` is who identify() found (test or real person), or null.
 * Returns 404 in production.
 */
export async function stagingRoute(
  request: Request,
  env: Env,
  url: URL,
  signedIn: string | null,
  dispatch?: (r: Request) => Promise<Response>,
): Promise<Response> {
  if (!isStaging(env)) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  await stagingTables(env);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method;

  // ---- CI endpoints (CI key in the X-Staging-Key header) and the owner's "act as" form.
  if (path === '/__staging/test-login' && method === 'POST') {
    const form = (request.headers.get('content-type') || '').includes('application/x-www-form-urlencoded');
    const b: any = form ? Object.fromEntries(await request.formData()) : await request.json().catch(() => ({}));
    const as = String(b.as || '')
      .trim()
      .toLowerCase();
    const allowed = (await hasCiKey(request, env)) || (sameOrigin(request, url) && !!(await realOwner(request, env)));
    if (!allowed) return json({ error: 'A CI key (X-Staging-Key) or an owner signed in with their own account is required.' }, 403);
    // End-to-end tests only (CI key): stand in for a real owner signed in with their own account, for the role bar.
    if (b.as_owner && (await hasCiKey(request, env))) {
      const c = `${OWNER_STAND_IN_COOKIE}=${await mintTestSession(env, TEST_PEOPLE.owner.email)}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${TEST_SESSION_SECONDS}`;
      return json({ ok: true, owner: TEST_PEOPLE.owner.email }, 200, { 'set-cookie': c });
    }
    if (!TEST_EMAILS.includes(as)) return json({ error: 'Not a staging test person.', people: TEST_EMAILS }, 400);
    const cookie = testCookie(await mintTestSession(env, as), TEST_SESSION_SECONDS);
    if (form) return new Response(null, { status: 303, headers: { location: '/', 'set-cookie': cookie, 'cache-control': 'no-store' } });
    return json({ ok: true, email: as, expires_in: TEST_SESSION_SECONDS }, 200, { 'set-cookie': cookie });
  }
  if (path === '/__staging/test-logout' && method === 'POST') {
    if (!sameOrigin(request, url) && !(await hasCiKey(request, env))) return json({ error: 'Request blocked.' }, 403);
    return new Response(null, {
      status: 303,
      headers: { location: '/__staging/', 'set-cookie': testCookie('', 0), 'cache-control': 'no-store' },
    });
  }
  if (path === '/__staging/reset' && method === 'POST') {
    if (!(await hasCiKey(request, env))) return json({ error: 'A CI key (X-Staging-Key) is required.' }, 403);
    // The end-to-end tests' reset (no body) vs the demo seed's ({ demo: true }, scripts/seed.mjs): see tasksScope.
    const b: any = await request.json().catch(() => ({}));
    const out = await resetStaging(env, { scope: b?.demo === true ? 'demo' : 'e2e' });
    // The tests' reset: Yondr Tasks' twin drops the previous runs' projects from its tests' database too (syncTasksDemo).
    const tasks = out.scope === 'e2e' ? await syncTasksDemo(env) : undefined;
    return json({ ok: true, ...out, ...(tasks ? { tasks } : {}) });
  }
  // After `npm run seed:staging`: Yondr Tasks' twin keeps the projects of the requests we have, and drops the rest.
  if (path === '/__staging/tasks-sync' && method === 'POST') {
    if (!(await hasCiKey(request, env))) return json({ error: 'A CI key (X-Staging-Key) is required.' }, 403);
    return json({ ok: true, ...(await syncTasksDemo(env)) });
  }
  // Sample data and tests: make a request look older ("No update for 6 days", overdue) by moving its history back.
  // { ref, days, due_date? }. Staging only, CI key only, fictional data only.
  if (path === '/__staging/age' && method === 'POST') {
    if (!(await hasCiKey(request, env))) return json({ error: 'A CI key (X-Staging-Key) is required.' }, 403);
    const b: any = await request.json().catch(() => ({}));
    const ok = await ageRequest(env, String(b.ref || ''), Number(b.days) || 0, b.due_date);
    return ok ? json({ ok: true }) : json({ error: 'No such request.' }, 404);
  }

  // Final review (src/lib/final-review.ts): staging has no cron, so tests and demos run it here. CI key only.
  //   { action: 'digest' } sends the daily email as at the send hour of the latest day with requests waiting;
  //   { action: 'close' } closes every veto window now (as if the next working morning had come). `at` overrides the time.
  if (path === '/__staging/final-review' && method === 'POST') {
    if (!(await hasCiKey(request, env))) return json({ error: 'A CI key (X-Staging-Key) is required.' }, 403);
    const b: any = await request.json().catch(() => ({}));
    const fr = await import('./final-review');
    const { finalReviewConfig, zonedTime } = await import('../../public/js/shared/final-review.js');
    const { processConfig } = await import('./requests');
    const cfg = finalReviewConfig(await processConfig(env));
    if (b.action === 'close') {
      const at = b.at ? new Date(String(b.at)) : new Date(Date.now() + 14 * 864e5);
      return json({ ok: true, closed: await fr.closeWindows(env, undefined, at) });
    }
    if (b.action === 'digest') {
      const row = await env.DB.prepare(
        "SELECT MAX(final_review_day) AS day FROM requests WHERE status = 'pending_approval' AND final_review = 'review'",
      ).first<{ day: string | null }>();
      if (!row?.day && !b.at) return json({ ok: true, sent: 0 });
      const at = b.at ? new Date(String(b.at)) : new Date(zonedTime(row!.day!, cfg.send_hour, cfg.timezone).getTime() + 5 * 60_000);
      // Re-sendable on staging: forget that today's email went (staging only, fictional people).
      await env.DB.prepare('DELETE FROM final_review_digests').run();
      return json({ ok: true, at: at.toISOString(), sent: await fr.sendDigests(env, undefined, cfg, at) });
    }
    return json({ error: 'action: digest or close' }, 400);
  }

  // The email queue (src/lib/email-queue.ts, README "Emails"): the 5-minute cron sends it on staging too; tests and demos
  // send it now here. CI key only. { action: 'flush' } sends everything waiting (as if the window had passed);
  // { action: 'summary', email? } sends the daily summary now (as if it were their hour), to everyone who has it on.
  if (path === '/__staging/emails' && method === 'POST') {
    if (!(await hasCiKey(request, env))) return json({ error: 'A CI key (X-Staging-Key) is required.' }, 403);
    const b: any = await request.json().catch(() => ({}));
    const q = await import('./email-queue');
    if (b.action === 'flush') return json({ ok: true, ...(await q.flushEmailQueue(env, { force: true })) });
    if (b.action === 'summary')
      return json({
        ok: true,
        sent: await q.sendDailySummaries(env, { force: true, only: b.email ? String(b.email).toLowerCase() : undefined }),
      });
    return json({ error: 'action: flush or summary' }, 400);
  }

  // ---- Everything else needs a sign-in (real or test), like the rest of the portal.
  if (!signedIn)
    return method === 'GET' && !path.endsWith('.json')
      ? new Response(null, { status: 302, headers: { location: loginUrl(request), 'cache-control': 'no-store' } })
      : json({ error: 'Please sign in.' }, 401);

  // ---- The owner's role bar and walkthrough (src/lib/staging-roles.ts).
  if (path === '/__staging/rolebar.js' && method === 'GET')
    return new Response(ROLEBAR_JS, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' } });
  if (path === '/__staging/roles.json' && method === 'GET') {
    const owner = await barOwner(request, env);
    if (!owner) return json({ owner: false });
    const acting = readCookie(request, TEST_COOKIE) ? signedIn : null;
    return json({
      owner: true,
      me: owner,
      acting: acting && acting !== owner ? acting : null,
      roles: Object.entries(ROLE_PEOPLE).map(([id, r]) => ({ id, ...r })),
    });
  }
  if ((path === '/__staging/act' || path === '/__staging/go') && method === 'POST') {
    const owner = await barOwner(request, env);
    const form = path === '/__staging/go';
    if (!owner || !sameOrigin(request, url) || (!form && request.headers.get('x-requested-with') !== 'mrp'))
      return json({ error: 'Only an owner, signed in with their own account, can switch roles.' }, 403);
    const b: any = form ? Object.fromEntries(await request.formData()) : await request.json().catch(() => ({}));
    const role = String(b.role || '');
    if (role !== 'me' && !ROLE_PEOPLE[role]) return json({ error: 'Unknown role.' }, 400);
    const cookie =
      role === 'me' ? testCookie('', 0) : testCookie(await mintTestSession(env, ROLE_PEOPLE[role].email), TEST_SESSION_SECONDS);
    if (!form) return json({ ok: true, email: role === 'me' ? owner : ROLE_PEOPLE[role].email }, 200, { 'set-cookie': cookie });
    const to = String(b.to || '/');
    const safe = to.startsWith('/') && !to.startsWith('//') ? to : '/';
    return new Response(null, { status: 303, headers: { location: safe, 'set-cookie': cookie, 'cache-control': 'no-store' } });
  }
  if (path === '/__staging/reset-demo' && method === 'POST') {
    if (!(await barOwner(request, env)) || !sameOrigin(request, url) || !dispatch)
      return json({ error: 'Only an owner, signed in with their own account, can reset the demo.' }, 403);
    const d = await resetDemo(env, url.origin, dispatch);
    return new Response(null, {
      status: 303,
      headers: { location: `/__staging/flows?reset=${d.count}`, 'set-cookie': testCookie('', 0), 'cache-control': 'no-store' },
    });
  }
  if (path === '/__staging/flows' && method === 'GET') {
    const owner = await barOwner(request, env);
    if (!owner)
      return page('Walkthrough', '<h1>Walkthrough</h1><p>Only owners, signed in with their own account, can use the walkthrough.</p>', 403);
    const flows = await walkthrough(env);
    const reset = url.searchParams.get('reset');
    const go = (role: string, label: string, to: string, n: number) =>
      `<li><form method="post" action="/__staging/go"><input type="hidden" name="role" value="${esc(role)}"><input type="hidden" name="to" value="${esc(to)}"><button type="submit" class="step"><span class="n">${n}</span>${esc(label)}</button></form></li>`;
    return page(
      'Walkthrough',
      `<style>.flows{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}.flows ol{list-style:none;margin:0;padding:0;display:grid;gap:6px}
button.step{width:100%;display:flex;gap:10px;align-items:center;text-align:left;background:#fff;color:#1C300B;border:1.5px solid #D3D6C8;border-radius:12px;padding:10px 12px;line-height:1.35}
button.step:hover{border-color:#1C300B}.n{flex:none;width:24px;height:24px;border-radius:50%;background:#DAFF6B;display:grid;place-items:center;font-size:13px}</style>
<h1>Walkthrough: each role’s flow</h1>
<p>Each step switches you to that role (a fictional person, for 2 hours) and opens the right screen with the demo data. Use the bar at the top to switch at any time, or <strong>Back to me</strong>.</p>
${reset ? `<p class="card">The demo was reset: ${esc(reset)} fresh sample requests.</p>` : ''}
<div class="flows">${Object.entries(ROLE_PEOPLE)
        .map(
          ([id, r]) =>
            `<section class="card" aria-labelledby="flow-${id}"><h2 id="flow-${id}">${esc(r.label)}</h2><p class="muted">${esc(r.name)}, who ${esc(r.what)}</p><ol>${flows[id].map(([label, to], i) => go(id, label, to, i + 1)).join('')}</ol></section>`,
        )
        .join('')}</div>
<h2>Start again</h2>
<p>Put every request back where the walkthrough expects it. This empties staging and creates the sample data again (it takes under a minute).</p>
<form method="post" action="/__staging/reset-demo"><button type="submit" class="alt">Reset the demo</button></form>`,
    );
  }

  if (path === '/__staging/outbox.json' && method === 'GET') {
    const to = url.searchParams.get('to');
    const { results } = await env.DB.prepare(
      `SELECT id, created_at, kind, to_email, reply_to, subject, text, headers FROM staging_outbox ${to ? 'WHERE to_email = ?' : ''} ORDER BY id DESC LIMIT 200`,
    )
      .bind(...(to ? [to.toLowerCase()] : []))
      .all();
    return json({ items: results });
  }
  const one = path.match(/^\/__staging\/outbox\/(\d+)$/);
  if (one && method === 'GET') {
    const row = await env.DB.prepare('SELECT html FROM staging_outbox WHERE id = ?').bind(Number(one[1])).first<{ html: string }>();
    if (!row) return new Response('Not found', { status: 404 });
    // The email exactly as it would have been sent, sandboxed: no scripts, no requests to the portal.
    return new Response(row.html, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
      },
    });
  }
  if (path === '/__staging/outbox/send-now' && method === 'POST') {
    if (!sameOrigin(request, url)) return json({ error: 'Request blocked.' }, 403);
    const q = await import('./email-queue');
    await q.flushEmailQueue(env, { force: true });
    if (url.searchParams.get('summary')) await q.sendDailySummaries(env, { force: true, only: signedIn });
    return new Response(null, { status: 303, headers: { location: '/__staging/outbox' } });
  }
  if (path === '/__staging/outbox' && method === 'GET') {
    const waiting = await env.DB.prepare('SELECT COUNT(*) AS n FROM email_queue WHERE sent_at IS NULL AND failed_at IS NULL')
      .first<{ n: number }>()
      .catch(() => ({ n: 0 }));
    const { results } = await env.DB.prepare(
      'SELECT id, created_at, kind, to_email, reply_to, subject, text FROM staging_outbox ORDER BY id DESC LIMIT 100',
    ).all<any>();
    return page(
      'Outbox',
      `<h1>Outbox</h1><p>Every email the staging portal would have sent. Nothing here was sent to anyone; the newest 100 are shown.
       The outbox is emptied when staging is reset.</p>
<div class="card"><p><strong>Waiting to send: ${waiting?.n || 0}.</strong> Asks to act go at once; mentions wait 10 minutes (three or more become one
email); a second email about the same request waits until an hour after the first. The 5-minute cron sends them here.</p>
<div class="row"><form method="post" action="/__staging/outbox/send-now"><button type="submit">Send what’s waiting now</button></form>
<form method="post" action="/__staging/outbox/send-now?summary=1"><button type="submit" class="alt">…and my daily summary</button></form></div></div>${
        results.length
          ? results
              .map(
                (m) => `<div class="card"><div class="muted">${esc(m.created_at.replace('T', ' ').slice(0, 19))} UTC · ${esc(m.kind)}</div>
<div><strong>To:</strong> ${esc(m.to_email)}${m.reply_to ? ` · <strong>Reply to:</strong> ${esc(m.reply_to)}` : ''}</div>
<div><strong>${esc(m.subject)}</strong> · <a href="/__staging/outbox/${m.id}">View the email</a></div><pre>${esc(m.text)}</pre></div>`,
              )
              .join('')
          : '<p class="card">No emails yet.</p>'
      }`,
    );
  }

  // ---- Owner tools: CI keys and "act as" (a real owner session only, never a test session).
  const owner = await realOwner(request, env);
  if (path === '/__staging/keys' && method === 'POST') {
    if (!owner || !sameOrigin(request, url)) return json({ error: 'Only an owner, signed in with their own account, can do this.' }, 403);
    const b = Object.fromEntries(await request.formData());
    if (b.revoke) {
      await env.DB.prepare('UPDATE staging_test_keys SET revoked_at = ? WHERE hash = ? AND revoked_at IS NULL')
        .bind(new Date().toISOString(), String(b.revoke))
        .run();
      return new Response(null, { status: 303, headers: { location: '/__staging/' } });
    }
    const raw = new Uint8Array(32);
    crypto.getRandomValues(raw);
    const key = 'stgkey_' + b64u(raw);
    const label = String(b.label || 'GitHub Actions').slice(0, 80);
    await env.DB.prepare('INSERT INTO staging_test_keys (hash, label, created_by, created_at) VALUES (?, ?, ?, ?)')
      .bind(await sha256(key), label, owner, new Date().toISOString())
      .run();
    return page(
      'New CI key',
      `<h1>Your new CI key</h1>
<p>Copy it now: it is shown <strong>only once</strong> and only its fingerprint is stored. Don't paste it into chat or email.</p>
<code class="key">${esc(key)}</code>
<h2>Add it to GitHub (one time)</h2>
<ol><li>Open <a href="https://github.com/Overyondrdev/marketing-request-portal/settings/secrets/actions/new" rel="noreferrer" target="_blank">github.com/Overyondrdev/marketing-request-portal → Settings → Secrets and variables → Actions → New repository secret</a>.</li>
<li>Name: <strong>STAGING_TEST_SESSION_KEY</strong></li><li>Secret: paste the key above, then <strong>Add secret</strong>.</li></ol>
<p>The end-to-end tests run against staging from then on. Revoke a key any time on the <a href="/__staging/">staging tools</a> page.</p>`,
    );
  }
  if (path === '/__staging' && method === 'GET') {
    const keys = owner
      ? (
          await env.DB.prepare(
            'SELECT hash, label, created_at, last_used_at FROM staging_test_keys WHERE revoked_at IS NULL ORDER BY created_at DESC',
          ).all<any>()
        ).results
      : [];
    const acting = !!(await stagingTestUser(request, env));
    return page(
      'Staging tools',
      `<h1>Staging: marketing requests</h1>
<p>This is the <strong>staging twin</strong> of the marketing request portal: the next version of the code, with fictional people and requests.
Try changes here before they go live. Nothing you do here touches the live portal, and no email is sent (it goes to the <a href="/__staging/outbox">Outbox</a>).</p>
<p class="muted">You are signed in as <strong>${esc(signedIn)}</strong>${acting ? ' (a staging test person)' : ''}.</p>
${acting ? `<form method="post" action="/__staging/test-logout"><button type="submit" class="alt">Stop acting as ${esc(signedIn)}</button></form>` : ''}
${
  owner
    ? `<h2>Try it as someone else</h2><p>Sign in as one of the fictional test people to see the portal as their role (for 2 hours, on staging only).</p>
<div class="row">${Object.values(TEST_PEOPLE)
        .map(
          (p) =>
            `<form method="post" action="/__staging/test-login"><input type="hidden" name="as" value="${esc(p.email)}"><button type="submit">${esc(p.name)} · ${esc(p.role === 'requester' && p.is_approver ? 'approver' : p.role)}</button></form>`,
        )
        .join('')}</div>
<h2>CI keys for the end-to-end tests</h2>
<p>The automatic tests sign in as the test people with a CI key, kept as the GitHub secret <strong>STAGING_TEST_SESSION_KEY</strong>.</p>
${keys
  .map(
    (k) =>
      `<div class="card row"><span><strong>${esc(k.label)}</strong> · created ${esc(k.created_at.slice(0, 10))} · last used ${esc(k.last_used_at ? k.last_used_at.replace('T', ' ').slice(0, 16) : 'never')}</span><form method="post" action="/__staging/keys"><input type="hidden" name="revoke" value="${esc(k.hash)}"><button type="submit" class="alt">Revoke</button></form></div>`,
  )
  .join('')}
<form method="post" action="/__staging/keys" class="row"><label for="label">Label</label><input id="label" name="label" value="GitHub Actions" maxlength="80"><button type="submit">Create a CI key</button></form>`
    : '<p class="muted">Owners signed in with their own account also see the test sign-in and CI key tools here.</p>'
}`,
    );
  }
  return json({ error: 'Not found' }, 404);
}
