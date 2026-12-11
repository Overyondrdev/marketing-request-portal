// Staging only: the owner's ROLE BAR and WALKTHROUGH, so the owner can see each role's flow without a second Google
// account. Nothing here runs unless STAGING = "1": every function is reached only from stagingRoute() (which is a
// plain 404 in production) or withRibbon() (applied only on staging), and the bar's script is served from
// /__staging/rolebar.js, never from public/ (scripts/check-staging.mjs fails the build if public/ ever mentions it).
//
// How it works: an owner signed in with their own Yondr account (OWNER_EMAILS on the staging Worker) clicks
// Requester, Approver or Worker. That sets the same 2-hour staging test session "Try it as someone else" uses
// (yondr_test_session, signed with the staging-only key), for a fictional person: Sam Requester, Morgan Manager or
// Dana Designer. Their real session is untouched, so "Back to me" (or the 2 hours running out) returns to it.
// End-to-end tests stand in for the owner with a CI-key-only cookie for the fictional owner (yondr_test_owner).

import { TEST_PEOPLE } from './test-people.js';
import { verifySession, readCookie } from './yondr-session.js';

export const ROLE_PEOPLE: Record<string, { email: string; name: string; label: string; what: string }> = {
  requester: { email: TEST_PEOPLE.sam.email, name: TEST_PEOPLE.sam.name, label: 'Requester', what: 'asks marketing for work' },
  approver: { email: TEST_PEOPLE.morgan.email, name: TEST_PEOPLE.morgan.name, label: 'Approver', what: 'approves their team’s requests' },
  worker: { email: TEST_PEOPLE.dana.email, name: TEST_PEOPLE.dana.name, label: 'Worker', what: 'marketing: gets assigned the work' },
};
export const OWNER_STAND_IN_COOKIE = 'yondr_test_owner';

/** The fictional owner's stand-in session (end-to-end tests only; minted with a CI key), or null. */
export async function ownerStandIn(request: Request, env: Env): Promise<string | null> {
  if (env.STAGING !== '1' || !env.STAGING_TEST_JWK) return null;
  const token = readCookie(request, OWNER_STAND_IN_COOKIE);
  if (!token) return null;
  const user = await verifySession(token, {
    YONDR_AUTH_PUBLIC_JWK: env.STAGING_TEST_JWK,
    ALLOWED_EMAIL_DOMAINS: env.ALLOWED_EMAIL_DOMAINS,
  });
  return user && user.email === TEST_PEOPLE.owner.email ? user.email : null;
}

/** The walkthrough: each role's flow as numbered steps that land on the right screen with the demo data. */
export async function walkthrough(env: Env) {
  const { results: reqs } = await env.DB.prepare('SELECT ref, title, status FROM requests').all<{
    ref: string;
    title: string;
    status: string;
  }>();
  const { results: projects } = await env.DB.prepare('SELECT ref, name FROM projects').all<{ ref: string; name: string }>();
  const req = (title: string, fallback = '/') => {
    const r = reqs.find((x) => x.title === title);
    return r ? `/requests/${r.ref}` : fallback;
  };
  const edit = (to: string) => (to.startsWith('/requests/') ? to + '/edit' : '/');
  const proj = (name: string) => {
    const p = projects.find((x) => x.name === name);
    return p ? `/projects/${p.ref}` : '/projects';
  };
  return {
    requester: [
      ['Home: what you need, your projects and “Your work”', '/'],
      ['Start a brief: type what you need, pick the suggestion', '/new'],
      ['Finish and submit a draft (part of the Back-to-school project)', edit(req('Short explainer for the district website'))],
      ['Track it: a project with its requests and timeline', proj('Back-to-school 2027')],
      ['Answer a question marketing asked you', req('LinkedIn posts for the spring webinar') + '#your-move'],
      ['Ask for an update on a quiet request', req('Email copy for the back-to-school nurture')],
      ['Review the work: accept it or ask for changes', req('Parent FAQ handout for open house')],
    ],
    approver: [
      ['Home: “Approve or decline” waiting on you', '/'],
      ['Open a request and approve it', req('Case study: first-year results at a pilot district')],
      ['Open another and decline it (say why)', req('Webinar slides for district leaders')],
      ['See them move on: your decided approvals', '/approvals?view=decided'],
    ],
    worker: [
      ['Your work and the work queue', '/queue'],
      ['Pick up a request assigned to you: Start work, with an estimate', req('Partner summit dinner')],
      ['Ask the requester a question (Ask a question, in the conversation)', req('ASCD Annual booth kit')],
      ['Reply to a follow-up: “Post an update”', req('Testimonial video from a high school principal')],
      ['Upload a draft (Deliverables) and Send for review', req('ASCD Annual booth kit')],
      ['Done: what you sent for review or delivered', '/requests?scope=assigned&stage=review'],
    ],
  } as Record<string, [string, string][]>;
}

/** The role bar's script (served at /__staging/rolebar.js on staging only). Inserts the bar for owners. */
export const ROLEBAR_JS = `// Staging only (src/lib/staging-roles.ts): the owner's role bar.
(async () => {
  let d;
  try {
    const r = await fetch('/__staging/roles.json', { credentials: 'same-origin', headers: { accept: 'application/json' } });
    if (!r.ok) return;
    d = await r.json();
  } catch { return; }
  if (!d.owner) return;
  // Avatars as everywhere in the portal (the app's own avatar(): initials, or the person's Google photo once the
  // sign-in has it; the fictional people have none). Without them the bar still works.
  let av = () => '';
  try {
    const [ui, ph] = await Promise.all([import('/js/lib/ui.js'), import('/js/lib/photos.js')]);
    av = (email, name) => String(ui.avatar(email, name, 'xs'));
    ph.loadPhotos();
  } catch {}
  const css = document.createElement('style');
  css.textContent = \`
.stg-rolebar{position:relative;z-index:80;display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:8px 56px 8px 16px;background:#F4F9D1;border-bottom:2px solid #1C300B;color:#1C300B;font:600 14px/1.3 var(--font-text,Arial,sans-serif)}
.stg-rolebar .rb-tag{font:700 11px/1 var(--font-text,Arial,sans-serif);letter-spacing:.14em;text-transform:uppercase;background:#B3261E;color:#fff;border-radius:999px;padding:5px 9px}
.stg-rolebar .rb-btns{display:flex;flex-wrap:wrap;gap:6px}
.stg-rolebar button,.stg-rolebar a.rb-link{font:var(--weight-button,700) 14px/1 var(--font-button,Arial,sans-serif);height:36px;padding:0 14px;border-radius:999px;border:1.5px solid #1C300B;background:#fff;color:#1C300B;cursor:pointer;display:inline-flex;align-items:center;gap:6px;text-decoration:none;white-space:nowrap}
.stg-rolebar button[aria-pressed=true]{background:#1C300B;color:#DAFF6B}
.stg-rolebar button:focus-visible,.stg-rolebar a.rb-link:focus-visible{outline:3px solid #1C300B;outline-offset:2px}
.stg-rolebar .rb-now{min-width:0;flex:1 1 220px;font-weight:600}
.stg-rolebar .rb-now strong{font-weight:700}
.stg-rolebar .avatar{vertical-align:middle;margin-right:2px}
.stg-rolebar .rb-end{display:flex;gap:6px;flex-wrap:wrap}
@media (max-width:640px){.stg-rolebar{padding:8px 44px 8px 12px}.stg-rolebar .rb-now{flex-basis:100%;order:-1}.stg-rolebar button,.stg-rolebar a.rb-link{height:34px;padding:0 11px;font-size:13px}}
\`;
  document.head.append(css);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const acting = d.roles.find((r) => r.email === d.acting);
  const bar = document.createElement('div');
  bar.className = 'stg-rolebar';
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', 'Staging: view as a role');
  bar.innerHTML =
    '<span class="rb-tag">Staging</span>' +
    '<span class="rb-now" aria-live="polite">' +
    (acting
      ? 'You’re viewing as <strong>' + esc(acting.label) + '</strong>: ' + av(acting.email, acting.name) + esc(acting.name) + ' (' + esc(acting.what) + ')'
      : d.acting
        ? 'You’re viewing as ' + av(d.acting, '') + '<strong>' + esc(d.acting) + '</strong>'
        : 'You’re viewing as ' + av(d.me, '') + '<strong>yourself</strong> (' + esc(d.me) + ')') +
    '</span>' +
    '<span class="rb-btns" role="group" aria-label="View as">' +
    d.roles.map((r) => '<button type="button" data-role="' + r.id + '" aria-pressed="' + (r.email === d.acting) + '">' + av(r.email, r.name) + esc(r.label) + '</button>').join('') +
    '</span><span class="rb-end">' +
    (d.acting ? '<button type="button" data-role="me">' + av(d.me, '') + 'Back to me</button>' : '') +
    '<a class="rb-link" href="/__staging/flows" target="_self">Walkthrough</a></span>';
  document.body.prepend(bar);
  bar.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-role]');
    if (!b) return;
    bar.querySelectorAll('button').forEach((x) => (x.disabled = true));
    const res = await fetch('/__staging/act', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'mrp' },
      body: JSON.stringify({ role: b.dataset.role }),
    });
    if (!res.ok) { bar.querySelectorAll('button').forEach((x) => (x.disabled = false)); alert('That didn’t work. Reload and try again.'); return; }
    // The same screen if this person may see it (a request or a project), otherwise their Home.
    let to = '/';
    const m = location.pathname.match(/^\\/(requests|projects)\\/((?:MR|PJ)-\\d+)/i);
    if (m) {
      const ok = await fetch('/api/' + m[1] + '/' + m[2], { credentials: 'same-origin' }).then((x) => x.ok).catch(() => false);
      if (ok) to = '/' + m[1] + '/' + m[2];
    }
    location.assign(to);
  });
})();
`;
