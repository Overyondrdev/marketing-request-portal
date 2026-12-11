# Yondr marketing request portal

**https://requests.overyondrdev.com** — one place for anyone at Yondr to ask marketing for work, get it approved,
and follow it to delivery: copy, decks, one-pagers, ads, web pages, video, trade show kits and everything between.

- **A brief that asks the right questions.** 25 request types in 8 categories (including sales kits), each with its own questions; answers
  reveal follow-up questions only when they apply. A live _brief strength_ meter and tips show what would save a round
  of questions. Requesters say when they need it; whoever picks the work up gives an estimated delivery date.
- **Approval.** Requests go to the requester's manager (set once in Settings, changeable per request) by email and
  in the portal. Only people marked as approvers (and marketing leads and admins) can be chosen, and the Worker checks
  it on every save, submission and approval. Approvers approve, decline with a reason, or ask a question first. A lead
  can change the approver of a request that is still waiting (for example when the approver has left).
- **Routing.** Once approved, the request goes to the type's default creator (set by leads under _People & routing_),
  who is alerted straight away; otherwise it lands in the queue and leads are alerted to assign it.
- **Questions in the system.** Ask a question in the request; _pause work until answered_ puts the request in
  "Question for requester", and answering resumes it automatically. Marketing keeps private internal notes.
- **Everyone sees where it is.** A progress bar (Brief → Manager approval → Marketing queue → In production →
  Your review → Delivered) with dates, and _Waiting on_ naming who has the next move. Notifications at every step;
  reminders for approvals, questions and reviews that wait, and for work due soon or overdue.
- **Review and close.** Deliverables are versioned by round. Requesters accept (with a 1–5 rating) or ask for changes.
  Ad creative is reviewed in the [ad library](https://ads.overyondrdev.com); ad requests link to it.
- **Work queue and reports for marketing.** Board, list and calendar views; workload per person; reports on volume,
  approval time, first response, turnaround, on-time delivery, estimates hit or slipped, first-time-right, ratings, by type, department and
  person; CSV export.
- **People from the Yondr directory.** Every field where you enter a Yondr person (approver, followers, your manager,
  people in _People & routing_) uses the shared people picker from `auth.overyondrdev.com`: type a letter or two and
  pick from up to 6 matching people (name and title). The Worker still checks every address server-side. See
  [platform guide §8](https://github.com/Overyondrdev/overyondr-website-v1/blob/main/docs/PLATFORM.md).
- **Feedback on the portal.** The Yondr feedback tool ([yondr-feedback](https://github.com/Overyondrdev/yondr-feedback),
  one script tag in `public/index.html`, `data-project="requests"`) adds a _Give feedback_ tab to every screen. Its
  options fit the portal: _Something's broken_ (stored as a bug, the only kind Yondr Ops may auto-fix), _Hard to use_,
  _Wording or help_, _Idea or improvement_, _Question_, _Love it_, _Other_, and _Which part of the portal?_ (preselected
  from the screen). It records only the screen's route (e.g. "Request MR-311"), never a request's title or contents.
  Feedback is reviewed at https://feedback.overyondrdev.com/admin (project _Marketing requests_). The CSP allows
  `https://feedback.overyondrdev.com` in `script-src`, `connect-src`, `img-src` and `font-src`, nothing else.
- **Yondr only.** The Yondr Google sign-in (`auth.overyondrdev.com`, `@overyondr.com` Google accounts only), checked by
  the Worker on every request. See the [overyondrdev.com platform guide](https://github.com/Overyondrdev/overyondr-website-v1/blob/main/docs/PLATFORM.md).
  One exception: **`GET /api/ops/health`**, Yondr Ops' deep health check (`src/lib/ops-health.ts`). It needs no
  session but the header `X-Ops-Token` equal to the Worker secret `OPS_HEALTH_TOKEN` (constant-time comparison; the same
  value is `REQUESTS_OPS_HEALTH_TOKEN` on `yondr-ops`), reads one row of `requests` and answers `{ ok, db_ms }`, nothing
  else. A missing or wrong token, or no secret, is a 401 whoever is signed in. Staging has no token (always 401).

## Roles

| Role                                | Can                                                                                                                                          |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Requester (everyone)                | Create requests, answer questions, follow requests, review and accept deliverables. Sees their own requests and ones they approve or follow. |
| Approver (a flag, usually managers) | Approve, decline or question requests sent to them. Only flagged people (and leads/admins) can be chosen or approve.                         |
| Marketing team                      | See every request; pick up unassigned work; produce and deliver their own; ask questions; internal notes; work queue and reports (own).      |
| Marketing lead                      | + approve on anyone's behalf, assign and reassign, routing per request type, everyone's workload in reports, manage approvers and managers.  |
| Admin                               | + change roles. Owners (the `OWNER_EMAILS` secret) are always admins.                                                                        |

Every rule is defined once in `public/js/shared/workflow.js` and enforced by the API; the UI only hides what you can't do.

**Deactivated people** (People & routing → Active off) lose their role and approver flag (recorded in the audit log):
they can still sign in and read their own requests, but can't act on any request or create one, get no email, and
can't be chosen as approver, assignee or default owner. Nothing is deleted; whatever waits on them stays visible to
leads, who reassign it (approver: _Change_ next to Approver; work: _Reassign_). Only admins can deactivate someone with
a marketing role; owners can't be deactivated.

**Roles from Yondr Ops.** Owners can also manage these roles in **Ops → People & roles** (owner's decision, 4 Dec
2026: one place for every portal's roles). Ops never writes this database: it calls the portal's own endpoint over its
service binding, with the person's own `yondr_session` (nothing else of theirs), `X-Requested-With: mrp` and
`Origin: https://ops.overyondrdev.com` (`src/api/ops-roles.ts`; the CSRF guard in `src/index.ts` accepts that origin on
this path only, and no CORS is sent, so only the Ops Worker can make the call):

| Method + path        | What                                                                                                                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/ops/roles` | `{ portal: 'requests', roles: [{ id, label, admin }], none_label: 'Requester (no role)', hint, people: [{ email, name, role, locked, granted_by, granted_at }] }`; owners with `locked: 'secret'` |
| `PUT /api/ops/roles` | `{ email, role }` (`'marketing'`, `'lead'`, `'admin'` or `null` = Requester) → `{ ok, changed, people }`                                                                                          |

Only **admins** here may use it (owners are always admins; leads, marketing and requesters get 403). Owners from
`OWNER_EMAILS` can't be changed (409), nobody changes their own role (403), the last admin stays (409), and a deactivated
person is turned back on in People & routing first (409). Approvers, managers and departments stay in People & routing.
Each change is audited (`person_updated`) with `"via": "ops"` and who made it; the person gets the usual role notice.

**Process settings** (People & routing → _Process_; leads see them, admins change them, every change is audited;
stored in D1 `settings`, defined in `PROCESS_SETTINGS` in `workflow.js`). The owner decides changes to them. Defaults
are how the portal has always worked:

| Setting                       | Default | On                                                                                        | Off                                                                   |
| ----------------------------- | ------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `leads_skip_approval`         | On      | Leads' and admins' own requests go straight to the queue; an admin may approve their own. | Their requests need someone else's approval, like everyone's.         |
| `complete_without_acceptance` | On      | The assignee or a lead can _Mark delivered_ from In production or In review.              | Only the requester closes a request, by accepting (leads can cancel). |

## How it's built

A single Cloudflare Worker (`yondr-marketing-requests`), no frameworks, no runtime dependencies.

| Path                                            | What                                                                                                         |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `scripts/build-static.mjs`, `src/lib/static.ts` | Bundles `public/` into the Worker and serves it after the sign-in check (no separate asset upload)           |
| `src/index.ts`                                  | Router, sign-in check on every request, CSRF guard, security headers, scheduled reminders                    |
| `src/lib/access.ts`, `src/lib/yondr-session.js` | Who is signed in: the Yondr Google session (and a legacy Access token), Yondr emails only                    |
| `src/api/requests.ts`                           | Lists, home, drafts, the workflow actions (submit, approve, assign, deliver, accept…) and routing            |
| `src/api/conversation.ts`                       | Comments, questions (blocking or not), answers, internal notes                                               |
| `src/api/files.ts`                              | Uploads to and downloads from R2, with permission checks                                                     |
| `src/api/reports.ts`                            | Report figures and CSV export                                                                                |
| `src/api/admin.ts`, `src/api/me.ts`             | People, roles, routing per type; profile, directory                                                          |
| `src/lib/notify.ts`                             | In-app notifications, email (Resend) and Slack                                                               |
| `src/cron.ts`                                   | Reminders (weekdays, twice a day)                                                                            |
| `public/js/shared/catalog.js`                   | **The request catalog**: categories, types, questions, validation, brief score. Shared by browser and Worker |
| `public/js/shared/workflow.js`                  | Statuses, stages, actions and who may take them. Shared by browser and Worker                                |
| `public/js/app.js`, `public/js/views/*`         | The app shell and screens (home, new request, request page, lists, queue, reports, admin, settings, help)    |
| `public/css/*`                                  | Design system (`base.css`) and screen styles; Yondr Brand Guidelines v1.0                                    |
| `migrations/`                                   | D1 schema (`yondr-marketing-requests-db`)                                                                    |
| `test/`                                         | Vitest in the Workers runtime: catalog and workflow rules, the API end to end, the sign-in check             |
| `e2e/`                                          | Playwright end-to-end tests against the staging twin (`npm run e2e:staging`)                                 |
| `src/lib/staging.ts`, `src/lib/test-people.js`  | The staging twin: test sign-in, reset, Outbox, ribbon; the fictional test people                             |

Data: D1 `yondr-marketing-requests-db` (requests, comments, files, events, notifications, users, type settings);
files in the private R2 bucket `yondr-marketing-requests-files`.

**Brand type** (owner, 11 Dec 2026; overyondr-website-v1 handbook 13 "Brand type"). The app is set in Exposure and
Milling from 205TF: page titles Exposure [-20], section and card titles Milling Triplex 1.5mm, eyebrows and the
sidebar's tool label Exposure [-50] uppercase, buttons Exposure [-50], text Milling Triplex 1mm.
`public/css/yondr-type.css` (loaded before `base.css`; it defines `--font-display`, `--font-text`, `--font-h2`,
`--font-button` and the `--weight-*` tokens) and `src/lib/yondr-fonts.js` are unchanged copies of overyondr-website-v1
`scripts/shared/` (CI compares them; Prettier leaves them alone). The font files are never in this repository
(`npm run lint:js` fails on any 205TF file): the Worker serves `/fonts/*` from the private R2 bucket
`yondr-v1-licensed-fonts` (binding `YONDR_FONTS`, read only, production and staging), same-origin, only after the sign-in
(`test/fonts.test.ts`). Emails keep Fraunces / Inter Tight names with system fallbacks (they can't load the fonts);
the open-licence files stay public in `public/brand/fonts/`. Locally, put the woff2 files into the local bucket
(`npx wrangler r2 object put yondr-v1-licensed-fonts/fonts/<name> --local --file …`), or you see the metric-matched
fallbacks.

**Brief hiccups** (`src/lib/resilience.ts`). A passing D1 or R2 error doesn't show an error page. Every `GET` on
`/api/*`, the request as it stands after a change, and the sign-in upsert (it is idempotent) are tried up to 3 times.
If the visit still can't be recorded, the person's existing row is used. The app retries reads twice on a network error
or a 5xx, and its error pages offer **Try again**. Changes are never retried; they run once and the person sees the
result. What follows a saved change (the timeline, audit, first-response time, the bell, email, Slack, routing) never
fails it: a failure is logged and the change stands. Reminders carry on past a failing request (`test/resilience.test.ts`).

## Develop

```sh
npm ci
cp .dev.vars.example .dev.vars        # set DEV_EMAIL and OWNER_EMAILS to your address (local only)
npm run migrate:local
npm run dev                           # http://localhost:8787
npm run seed:local                    # in another terminal: sample people and requests in every state (scripts/seed.mjs)
```

Act as someone else locally by sending an `X-Dev-Email` header (e.g. with a browser extension), or change
`DEV_EMAIL`. The seed script prints the sample identities.

```sh
npm run check                         # everything CI runs: types, browser JS, formatting, tests, dry-run bundle
npm test                              # tests only
npm run format                        # fix formatting
```

**Adding or changing a request type** is a change to `public/js/shared/catalog.js` only: add it to `TYPES` with its
questions. The form, validation, brief score, emails, exports and reports pick it up. Keep ids stable (they are stored
with requests). `test/shared.test.ts` checks the catalog is well formed.

**Changing the database:** add a new numbered file in `migrations/` (never edit an applied one) and run
`npm run migrate:local`. Deploys apply new migrations before the new code goes live.

## Staging and end-to-end tests

**https://staging-requests.overyondrdev.com** is the staging twin: Worker `yondr-marketing-requests-staging`, its own D1
`yondr-marketing-requests-staging` and R2 `yondr-marketing-requests-staging-files`, fictional people and requests only
(`src/lib/test-people.js`). Same code and the same Yondr sign-in as the live portal, plus (only when `STAGING = "1"`,
which only the `staging` environment in `wrangler.jsonc` sets; `src/lib/staging.ts`):

- a red **STAGING · test data** ribbon on every page;
- **no email**: every email is kept in the **Outbox** (`/__staging/outbox`) instead; no Slack, no reminders;
- a **test sign-in** for the fictional people, used by the end-to-end tests and by owners trying other roles
  (**Staging tools**, `/__staging/`);
- **reset**: `POST /__staging/reset` empties staging and recreates the test people.

Every change goes to staging first: deploy it there, run the end-to-end tests, try it, then merge
(overyondr-website-v1 handbook, _How we work_).

```sh
npm run deploy:staging                # migrations to the staging database, the staging Worker, then starts the e2e run
STAGING_TEST_SESSION_KEY=... npm run e2e:staging   # Playwright: journey, permissions, rules, layout (empties staging first)
STAGING_TEST_SESSION_KEY=... npm run seed:staging  # empty staging and fill it with the sample requests
```

**Layout check** (`e2e/layout.spec.mjs`, helper `e2e/layout.mjs`, a byte-identical copy of the canonical overyondr-website-v1 `scripts/layout.mjs` (change it there first)): the key pages for a requester and the owner (home,
new request, every step of the brief, my and all requests, approvals, work queue, reports, People & routing, settings,
help, a request) at 375, 768 and 1280 px, measured for five problems: horizontal scroll; text on an image or preview
inside the same card; a heading, label, button or link clipped without an ellipsis; anything to read or press in the
strip at the right edge where the feedback tab sits; something sticking out of its card or board column. It measures
boxes, not pixels, so it is deterministic. The rule behind it (overyondr-website-v1 handbook 13): previews and text
never overlap, and pages leave room for the feedback tab (`--tab-room` in `public/css/base.css`: 52 px, 40 px on
phones). The helper has no app imports (a copy of the Asset Library's, with the hub's fixes).

**How the test sign-in stays out of production.** A test session is an ordinary Yondr session token in its own
cookie, `yondr_test_session` (staging host only), signed with a staging-only key pair: the public key is the
`STAGING_TEST_JWK` variable of the staging environment, the private key the staging Worker secret
`STAGING_TEST_PRIVATE_JWK`. It is checked by the unchanged `src/lib/yondr-session.js` with that public key, and only
when `STAGING = "1"`. Production has neither (`npm run check:staging` fails the build if either ever appears in the
production config), so it can't accept one; the key's `kid` also differs from the real one, and only the fictional
test people are accepted. Test sessions are handed out by `POST /__staging/test-login` to:

- the tests, with a **CI key** in the `X-Staging-Key` header. Owners create CI keys on the Staging tools page (shown
  once; only a SHA-256 fingerprint is stored in the staging database) and can revoke them there;
- an owner signed in with their own Google account (Staging tools → _Try it as someone else_), for 2 hours.

**GitHub Actions:** `.github/workflows/e2e-staging.yml` runs the tests after a staging deploy, nightly on weekdays and
on demand (_Run workflow_), then seeds the sample data again. It needs one repository secret,
**`STAGING_TEST_SESSION_KEY`**: an owner opens the Staging tools page, clicks **Create a CI key**, and pastes it into
GitHub → Settings → Secrets and variables → Actions → _New repository secret_. Until then runs are skipped with a
notice. Staging secrets (set once with `npx wrangler secret put NAME --env staging`): `STAGING_TEST_PRIVATE_JWK`,
`OWNER_EMAILS`. Never `RESEND_API_KEY` or `SLACK_WEBHOOK_URL`.

## Deploy

Merges to `main` deploy automatically through Cloudflare Workers Builds (migrations first, then the Worker). First-time
setup, secrets, email and Access: [docs/setup.md](docs/setup.md). GitHub repository settings: [docs/repo-settings.md](docs/repo-settings.md).

## Auto-fix

Yondr Ops can fix **objective bugs** reported with the feedback widget, and build what an **owner** asks for with
**Implement** in the feedback tool, automatically: Ops opens a GitHub issue labelled `autofix`, the `autofix.yml`
workflow lets Claude Code edit files and run `npm run check` (types, JS syntax, secret scan, staging guard, Prettier,
tests, dry-run bundle), and a separate step checks the change mechanically (at most 10 files and 200 lines; no binaries)
before it opens a pull request. `autofix-guard.yml` checks it again and tells Ops; `autofix-report.yml` tells Ops when
it merged or its CI failed.

- **Never changed automatically:** sign-in and the route gate (`src/index.ts`, `src/lib/access.ts`, the session copy),
  the CSRF rule (`src/lib/http.ts`), permissions and roles (`public/js/shared/workflow.js`, `src/lib/users.ts`,
  `src/api/ops-roles.ts`), `src/lib/ops-health.ts`, staging and its fictional people, `migrations/`, `scripts/`,
  `e2e/`, generated types, Wrangler/CI/Prettier/TypeScript/Vitest config, dependencies and the tests of those areas.
- **Nothing goes live without an owner:** each pull request waits for **Approve and publish** in Ops
  (ops.overyondrdev.com → Auto-fixes). Staging first: try the branch on staging (`npm run deploy:staging` on the
  `autofix/ops-<id>` branch) before approving; Ops asks the owner to confirm that.
- **After the merge:** Ops waits for the Worker's next deployment (Workers Builds, or `npm run
deploy`), then watches the site and reverts automatically if anything breaks.
- **Set-up (owner):** the org secrets `OPS_INGEST_TOKEN`, `ANTHROPIC_API_KEY` and `AUTOFIX_PR_TOKEN` and the org
  variable `AUTOFIX_ACTORS` must include this repository; until then the workflow does nothing. Details, security and
  the full flow: `Overyondrdev/yondr-ops` README "Auto-fix"; the owner's rules: overyondr-website-v1
  docs/OPERATIONS.md §6.3 and handbook 07.

## Contributing

Branch from `main` (`feature/…`, `fix/…`, `content/…`), run `npm run check`, open a pull request with the template.
The **check** job must pass and changes to deploy config, migrations or access control need a code owner's review.
See [CLAUDE.md](CLAUDE.md) for the conventions. Security: [SECURITY.md](SECURITY.md).

© Yondr, Inc. Internal software, all rights reserved. Fraunces and Inter Tight fonts are under the SIL Open Font License
(`public/brand/fonts/OFL-*.txt`).
