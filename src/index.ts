// yondr-marketing-requests: the Worker. Every request is checked for a Yondr sign-in (src/lib/access.ts) before
// anything is served, including the app's static files. /api/* is the JSON API; everything else is the app.

import { act, create, get, home, list, patch, removeDraft, tasks, watch } from './api/requests';
import { changeComment, postComment } from './api/conversation';
import { addLibraryRef, checkDuplicate, download, fileDetails, removeFile, upload } from './api/files';
import { libraryThumb } from './lib/library';
import {
  askForForm,
  checkRelease,
  createTemplate,
  downloadRelease,
  downloadTemplate,
  listTemplates,
  patchRelease,
  releaseQueue,
  removeRelease,
  replaceTemplateFile,
  saveOpsContact,
  updateTemplate,
  uploadRelease,
} from './api/releases';
import { decideSuggestion, listSuggestions, suggestManager, withdrawSuggestion } from './api/managers';
import {
  decideVertical,
  getProfileRules,
  listVerticalSuggestions,
  runProfileSync,
  saveProfileRules,
  suggestVertical,
  withdrawVertical,
} from './api/verticals';
import { syncPlacements } from './lib/placement';
import { exportCsv, report } from './api/reports';
import { getProcess, people, saveProcess, savePerson, saveType, types } from './api/admin';
import { applyLines, previewLines } from './api/reporting-lines';
import { OPS_ORIGIN, OPS_ROLES_PATH, opsRoles } from './api/ops-roles';
import { catalogSettings, directory, saveProfile, whoami } from './api/me';
import { tourGet, tourSave } from './api/tour';
import { assistBrief, assistStatus } from './api/assist';
import { previewPlan } from './lib/plan';
import { addMember, createProject, getProject, listProjects, patchProject, removeMember, work } from './api/projects';
import { reminders } from './cron';
import { finalReviewRun, FINAL_REVIEW_CRON } from './lib/final-review';
import { EMAIL_QUEUE_CRON, flushEmailQueue, sendRoundups } from './lib/email-queue';
import { handleUnsubscribe, UNSUBSCRIBE_PATH } from './lib/unsubscribe';
import { finalReviewSettings } from './lib/requests';
import { identify } from './lib/access';
import { loginUrl, logoutUrl } from './lib/yondr-session.js';
import { HttpError, json, secure } from './lib/http';
import { inbox, markRead } from './lib/notify';
import { serveStatic } from './lib/static';
import { getTeam } from './api/team';
import { serveFont } from './lib/yondr-fonts.js';
import { signIn, type Me } from './lib/users';
import { isStaging, STAGING_FEEDBACK, stagingRoute, withRibbon } from './lib/staging';
import { retry } from './lib/resilience';
import { OPS_HEALTH_PATH, opsHealth } from './lib/ops-health';
import { sweepTasksState } from './lib/tasks';
import { HUB_PREFIX, hubFetch } from './lib/hub';

type Handler = (env: Env, ctx: ExecutionContext, me: Me, req: Request, url: URL, params: string[]) => Promise<Response> | Response;
const tourResponse = (r: { status: number; body: unknown }) => json(r.body, r.status);
const routes: [string, RegExp, Handler][] = [
  ['GET', /^\/api\/me$/, (env, _c, me) => whoami(env, me)],
  ['PATCH', /^\/api\/me$/, (env, _c, me, req) => saveProfile(env, me, req)],
  // The tour (src/api/tour.ts): which version this person has seen.
  ['GET', /^\/api\/tour$/, async (env, _c, me, _r, url) => tourResponse(await tourGet(env.DB, me.email, url))],
  [
    'POST',
    /^\/api\/tour$/,
    async (env, _c, me, req) => tourResponse(await tourSave(env.DB, me.email, (await req.json().catch(() => null)) as never)),
  ],
  ['POST', /^\/api\/me\/manager-suggestion$/, (env, ctx, me, req) => suggestManager(env, ctx, me, req)],
  ['DELETE', /^\/api\/me\/manager-suggestion$/, (env, _c, me) => withdrawSuggestion(env, me)],
  ['GET', /^\/api\/admin\/manager-suggestions$/, (env, _c, me) => listSuggestions(env, me)],
  ['POST', /^\/api\/admin\/manager-suggestions\/(\d+)$/, (env, ctx, me, req, _u, [id]) => decideSuggestion(env, ctx, me, Number(id), req)],
  ['POST', /^\/api\/me\/vertical-suggestion$/, (env, ctx, me, req) => suggestVertical(env, ctx, me, req)],
  ['DELETE', /^\/api\/me\/vertical-suggestion$/, (env, _c, me) => withdrawVertical(env, me)],
  ['GET', /^\/api\/admin\/vertical-suggestions$/, (env, _c, me) => listVerticalSuggestions(env, me)],
  ['POST', /^\/api\/admin\/vertical-suggestions\/(\d+)$/, (env, ctx, me, req, _u, [id]) => decideVertical(env, ctx, me, Number(id), req)],
  ['GET', /^\/api\/admin\/profile-rules$/, (env, _c, me) => getProfileRules(env, me)],
  ['PUT', /^\/api\/admin\/profile-rules$/, (env, _c, me, req) => saveProfileRules(env, me, req)],
  ['POST', /^\/api\/admin\/profile-rules\/sync$/, (env, _c, me, req) => runProfileSync(env, me, req)],
  ['GET', /^\/api\/people$/, (env) => directory(env)],
  ['GET', /^\/api\/catalog$/, (env) => catalogSettings(env)],
  ['GET', /^\/api\/home$/, (env, _c, me) => home(env, me)],
  ['GET', /^\/api\/assist$/, (env) => assistStatus(env)],
  ['GET', /^\/api\/work$/, (env, _c, me) => work(env, me)],
  ['GET', /^\/api\/projects$/, (env, _c, me, _r, url) => listProjects(env, me, url)],
  ['POST', /^\/api\/projects$/, (env, _c, me, req) => createProject(env, me, req)],
  ['GET', /^\/api\/projects\/(PJ-\d+)$/i, (env, _c, me, _r, _u, [ref]) => getProject(env, me, ref)],
  ['PATCH', /^\/api\/projects\/(PJ-\d+)$/i, (env, _c, me, req, _u, [ref]) => patchProject(env, me, ref, req)],
  ['POST', /^\/api\/projects\/(PJ-\d+)\/members$/i, (env, ctx, me, req, _u, [ref]) => addMember(env, ctx, me, ref, req)],
  ['DELETE', /^\/api\/projects\/(PJ-\d+)\/members$/i, (env, _c, me, _r, url, [ref]) => removeMember(env, me, ref, url)],
  ['POST', /^\/api\/assist\/brief$/, (env, _c, me, req) => assistBrief(env, me, req)],
  // The marketing task framework: the usual time for a brief and the earliest date the team can deliver now (no writes).
  [
    'POST',
    /^\/api\/timeline$/,
    async (env, _c, _me, req) => {
      const b = await req.json<any>().catch(() => ({}));
      const typeId = /^[\w-]{1,40}$/.test(String(b?.type_id || '')) ? String(b.type_id) : 'other';
      const answers = b?.answers && typeof b.answers === 'object' && !Array.isArray(b.answers) ? b.answers : null;
      return json(await previewPlan(env, typeId, answers));
    },
  ],
  ['GET', /^\/api\/notifications$/, async (env, _c, me) => json(await inbox(env, me.email, me.email_prefs?.mutes))],
  [
    'POST',
    /^\/api\/notifications\/read$/,
    async (env, _c, me, req) => (await markRead(env, me.email, await req.json<any>().catch(() => ({}))), json({ ok: true })),
  ],

  ['GET', /^\/api\/requests$/, (env, _c, me, _r, url) => list(env, me, url)],
  ['POST', /^\/api\/requests$/, (env, _c, me, req) => create(env, me, req)],
  ['GET', /^\/api\/requests\/([\w-]+)$/, (env, _c, me, _r, _u, [ref]) => get(env, me, ref)],
  ['PATCH', /^\/api\/requests\/([\w-]+)$/, (env, _c, me, req, _u, [ref]) => patch(env, me, ref, req)],
  ['DELETE', /^\/api\/requests\/([\w-]+)$/, (env, _c, me, req, _u, [ref]) => removeDraft(env, me, ref, req)],
  // The request's Yondr Tasks project and its progress, as the viewer sees it there (src/lib/tasks.ts).
  ['GET', /^\/api\/requests\/([\w-]+)\/tasks$/, (env, ctx, me, req, _u, [ref]) => tasks(env, ctx, me, ref, req)],
  ['POST', /^\/api\/requests\/([\w-]+)\/actions\/(\w+)$/, (env, ctx, me, req, _u, [ref, a]) => act(env, ctx, me, ref, a, req)],
  ['POST', /^\/api\/requests\/([\w-]+)\/comments$/, (env, ctx, me, req, _u, [ref]) => postComment(env, ctx, me, ref, req)],
  ['POST', /^\/api\/requests\/([\w-]+)\/watchers$/, (env, _c, me, req, _u, [ref]) => watch(env, me, ref, req)],
  ['DELETE', /^\/api\/requests\/([\w-]+)\/watchers$/, (env, _c, me, req, _u, [ref]) => watch(env, me, ref, req)],
  ['PUT', /^\/api\/requests\/([\w-]+)\/files$/, (env, _c, me, req, url, [ref]) => upload(env, me, ref, req, url)],
  // "Use the library asset": a reference to an Asset Library asset instead of a copy (src/api/files.ts addLibraryRef).
  ['POST', /^\/api\/requests\/([\w-]+)\/library$/, (env, _c, me, req, _u, [ref]) => addLibraryRef(env, me, ref, req)],
  // Media releases (src/api/releases.ts; README "Media releases"): signed releases on a request, the check, the forms.
  ['PUT', /^\/api\/requests\/([\w-]+)\/releases$/, (env, ctx, me, req, url, [ref]) => uploadRelease(env, ctx, me, ref, req, url)],
  ['PATCH', /^\/api\/requests\/([\w-]+)\/release$/, (env, _c, me, req, _u, [ref]) => patchRelease(env, me, ref, req)],
  ['POST', /^\/api\/requests\/([\w-]+)\/release\/check$/, (env, ctx, me, req, _u, [ref]) => checkRelease(env, ctx, me, ref, req)],
  ['GET', /^\/api\/releases\/([\w-]+)$/, (env, _c, me, _r, url, [id]) => downloadRelease(env, me, id, url)],
  ['DELETE', /^\/api\/releases\/([\w-]+)$/, (env, _c, me, _r, _u, [id]) => removeRelease(env, me, id)],
  ['GET', /^\/api\/release-templates$/, (env, _c, me) => listTemplates(env, me)],
  ['PUT', /^\/api\/release-templates$/, (env, _c, me, req, url) => createTemplate(env, me, req, url)],
  ['POST', /^\/api\/release-templates\/ask$/, (env, ctx, me, req) => askForForm(env, ctx, me, req)],
  ['GET', /^\/api\/release-templates\/([\w-]+)$/, (env, _c, me, _r, _u, [id]) => downloadTemplate(env, me, id)],
  ['PATCH', /^\/api\/release-templates\/([\w-]+)$/, (env, _c, me, req, _u, [id]) => updateTemplate(env, me, id, req)],
  ['PUT', /^\/api\/release-templates\/([\w-]+)\/file$/, (env, _c, me, req, url, [id]) => replaceTemplateFile(env, me, id, req, url)],
  ['PUT', /^\/api\/admin\/release-contact$/, (env, _c, me, req) => saveOpsContact(env, me, req)],
  ['GET', /^\/api\/admin\/releases$/, (env, _c, me) => releaseQueue(env, me)],
  ['GET', /^\/api\/library\/thumb\/([a-z0-9]{4,40})$/, (env, _c, _me, req, _u, [id]) => libraryThumb(env, req, id)],
  ['PATCH', /^\/api\/comments\/(\d+)$/, (env, _c, me, req, _u, [id]) => changeComment(env, me, Number(id), req)],
  ['POST', /^\/api\/comments\/(\d+)$/, (env, _c, me, req, _u, [id]) => changeComment(env, me, Number(id), req)],
  ['DELETE', /^\/api\/comments\/(\d+)$/, (env, _c, me, req, _u, [id]) => changeComment(env, me, Number(id), req)],
  ['POST', /^\/api\/files\/check$/, (env, _c, me, req) => checkDuplicate(env, me, req)],
  ['GET', /^\/api\/files\/([\w-]+)$/, (env, _c, me, _r, url, [id]) => download(env, me, id, url)],
  ['DELETE', /^\/api\/files\/([\w-]+)$/, (env, _c, me, _r, _u, [id]) => removeFile(env, me, id)],
  ['PATCH', /^\/api\/files\/([\w-]+)$/, (env, _c, me, req, _u, [id]) => fileDetails(env, me, id, req)],

  ['GET', /^\/api\/reports$/, (env, _c, me, _r, url) => report(env, me, url)],
  ['GET', /^\/api\/reports\/export\.csv$/, (env, _c, me, _r, url) => exportCsv(env, me, url)],
  ['GET', /^\/api\/team$/, (env, _c, me) => getTeam(env, me)],
  ['GET', /^\/api\/admin\/people$/, (env, _c, me) => people(env, me)],
  ['PUT', /^\/api\/admin\/people\/([^/]+)$/, (env, ctx, me, req, _u, [email]) => savePerson(env, ctx, me, email, req)],
  ['POST', /^\/api\/admin\/reporting-lines\/preview$/, (env, _c, me, req) => previewLines(env, me, req)],
  ['POST', /^\/api\/admin\/reporting-lines\/apply$/, (env, _c, me, req) => applyLines(env, me, req)],
  ['GET', /^\/api\/admin\/types$/, (env, _c, me) => types(env, me)],
  ['PUT', /^\/api\/admin\/types\/([\w-]+)$/, (env, _c, me, req, _u, [id]) => saveType(env, me, id, req)],
  ['GET', /^\/api\/admin\/process$/, (env, _c, me) => getProcess(env, me)],
  ['PUT', /^\/api\/admin\/process$/, (env, _c, me, req) => saveProcess(env, me, req)],
  // Roles from Yondr Ops: admins only, their own session (src/api/ops-roles.ts).
  ['GET', /^\/api\/ops\/roles$/, (env, ctx, me, req) => opsRoles(env, ctx, me, req)],
  ['PUT', /^\/api\/ops\/roles$/, (env, ctx, me, req) => opsRoles(env, ctx, me, req)],
];

function denied(kind: 'unauthenticated' | 'forbidden_domain', api: boolean, appUrl = 'https://requests.overyondrdev.com'): Response {
  const msg =
    kind === 'forbidden_domain'
      ? 'The marketing request portal is only for people at Yondr. Sign in with your @overyondr.com email.'
      : 'Please sign in with your Yondr email to use the marketing request portal.';
  if (api) return json({ error: msg, code: kind }, kind === 'forbidden_domain' ? 403 : 401);
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in · Yondr</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#1C300B;color:#F4F9D1;font:16px/1.5 Arial,sans-serif;padding:24px">
<main style="max-width:420px;text-align:center"><h1 style="font:500 28px/1.2 Georgia,serif;margin:0 0 12px">Yondr marketing requests</h1>
<p style="margin:0 0 20px">${msg}</p><a href="${logoutUrl(appUrl + '/')}" style="color:#DAFF6B;font-weight:700">Sign in with another account</a></main></body></html>`,
    {
      status: kind === 'forbidden_domain' ? 403 : 401,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    },
  );
}

async function handle(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const api = url.pathname.startsWith('/api/');

  // Brand files and the open-licence fonts are public (they're on overyondr.com anyway); everything else needs a Yondr
  // sign-in, including the licensed brand fonts at /fonts/* (below).
  if (url.pathname.startsWith('/brand/') && ['GET', 'HEAD'].includes(request.method)) return serveStatic(request, url.pathname);

  // The Yondr home's hub API lives on the binding-only entrypoint `Hub` (below; src/lib/hub.ts): never on the public host.
  if (url.pathname.startsWith(HUB_PREFIX)) return json({ error: 'Not found' }, 404);

  // Yondr Ops' token-only deep health check (src/lib/ops-health.ts): no session, 401 without the right token.
  if (url.pathname === OPS_HEALTH_PATH) return opsHealth(request, env);

  // One-click unsubscribe from an optional email (mentions, the daily summary; src/lib/unsubscribe.ts, README "Emails"):
  // mail apps POST here without cookies, so no session and no CSRF header; the signed link is the only authority, and
  // all it can do is switch that one optional email off for that person. GET only shows a page.
  if (url.pathname === UNSUBSCRIBE_PATH) return handleUnsubscribe(request, env);

  const who = await identify(request, env);
  // The staging twin's tools (test sign-in, reset, Outbox). A plain 404 in production: see src/lib/staging.ts.
  if (url.pathname === '/__staging' || url.pathname.startsWith('/__staging/'))
    return stagingRoute(request, env, url, 'error' in who ? null : who.email, (r) => handle(r, env, ctx));
  // Not signed in: pages go to Google sign-in and come back here; the API answers 401 (the app then reloads).
  if ('error' in who && who.error === 'unauthenticated' && !api && ['GET', 'HEAD'].includes(request.method))
    return new Response(null, { status: 302, headers: { location: loginUrl(request), 'cache-control': 'no-store' } });
  if ('error' in who) return denied(who.error, api, env.APP_URL || undefined);

  if (!api) {
    if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405 });
    // The brand fonts (Exposure, Milling; 205TF) from R2: only here, after the sign-in; never public, never a download
    // (src/lib/yondr-fonts.js; handbook 13 "Brand type").
    if (url.pathname.startsWith('/fonts/'))
      return (
        (await serveFont(request, env, { signedIn: true })) ||
        new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } })
      );
    return serveStatic(request, url.pathname);
  }

  // Cross-site request forgery: state-changing API calls must come from this origin with our header,
  // which a cross-site form or image can't send (a fetch with it needs a CORS preflight, which we never grant).
  if (!['GET', 'HEAD'].includes(request.method)) {
    const origin = request.headers.get('origin');
    // Yondr Ops' role changes (src/api/ops-roles.ts) come from the Ops Worker with the person's own session; that origin
    // is accepted on this path only. No CORS is ever sent, so a page in a browser can't make this call.
    const fromOps = origin === OPS_ORIGIN && url.pathname === OPS_ROLES_PATH;
    if (request.headers.get('x-requested-with') !== 'mrp' || (origin && !fromOps && new URL(origin).host !== url.host))
      return json({ error: 'Request blocked. Reload the page and try again.' }, 403);
  }

  const me = await signIn(env, who.email);
  // Final review (the daily veto): is this person one of the final reviewers named in Process?
  me.final_reviewer = me.active && (await finalReviewSettings(env)).reviewers.includes(me.email);
  // Deactivated people can still sign in and read their own requests, but can't change anything except their own
  // profile and notifications.
  if (!me.active && !['GET', 'HEAD'].includes(request.method) && !['/api/me', '/api/notifications/read'].includes(url.pathname))
    return json({ error: 'Your access to the marketing request portal was turned off. Ask a marketing lead if you need it back.' }, 403);
  for (const [method, re, fn] of routes) {
    if (method !== request.method && !(method === 'GET' && request.method === 'HEAD')) continue;
    const m = url.pathname.match(re);
    // Reads only read, so a passing D1 or R2 hiccup is tried again (3 tries) instead of showing an error. Changes run
    // once: the person sees the result (src/lib/resilience.ts).
    if (m && method === 'GET') return retry(async () => fn(env, ctx, me, request, url, m.slice(1)), { label: `GET ${url.pathname}` });
    if (m) return fn(env, ctx, me, request, url, m.slice(1));
  }
  return json({ error: 'Not found' }, 404);
}

// The Yondr home (overyondrdev.com) reads GET /api/hub/summary and /api/hub/search here, as the person, over a service
// binding with { entrypoint: "Hub" }. A named entrypoint is reachable only through such a binding, never from the
// internet (the public host is the default export, which answers 404 on /api/hub/*). src/lib/hub.ts has the contract.
export const Hub = {
  async fetch(request: Request, env: Env): Promise<Response> {
    return secure(await hubFetch(request, env));
  },
};

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    try {
      const res = await handle(request, env, ctx);
      const html = (res.headers.get('content-type') || '').includes('text/html');
      // Staging only: the "STAGING · test data" ribbon on every page.
      return secure(isStaging(env) ? await withRibbon(res) : res, html, isStaging(env) ? STAGING_FEEDBACK : undefined);
    } catch (e) {
      if (e instanceof HttpError) return secure(json({ error: e.message, ...e.extra }, e.status));
      console.error('unhandled', url.pathname, e);
      return secure(json({ error: 'Something went wrong on our side. Try again in a moment.' }, 500));
    }
  },
  async scheduled(event, env, ctx): Promise<void> {
    // Every 5 minutes: the email queue (README "Emails"): mentions after their 10-minute wait (three or more as one email)
    // and emails held by the one-per-request-per-hour limit. Staging runs only this cron (into the Outbox).
    if (event.cron === EMAIL_QUEUE_CRON) {
      await flushEmailQueue(env).catch((e) => console.error('email queue failed', e));
      return;
    }
    // Hourly: final review (close the veto windows that are due, and send the daily email at the set local time).
    if (event.cron === FINAL_REVIEW_CRON) {
      await finalReviewRun(env, ctx).catch((e) => console.error('final review run failed', e));
      // Also hourly: tell Yondr Tasks the state of requests delivered, cancelled or reopened that it hasn't confirmed yet
      // (src/lib/tasks.ts; a no-op when everything is in step).
      await sweepTasksState(env).catch((e) => console.error('tasks state sweep failed', e));
      // Also hourly: fill in vertical and department from the staff directory where nobody chose them (the first run
      // after the Dec 2026 deploy is the one-time backfill; audited; never over a person's, an admin's or an import's).
      await syncPlacements(env).catch((e) => console.error('vertical/department sync failed', e));
      // Also hourly: the daily and weekly roundup emails, for people who chose them, at their hour (README "Emails").
      await sendRoundups(env).catch((e) => console.error('roundups failed', e));
      return;
    }
    // Logged, not thrown: tomorrow's run picks up anything missed (each reminder is once a day per request).
    await reminders(env, ctx).catch((e) => console.error('reminders failed', e));
  },
} satisfies ExportedHandler<Env>;
