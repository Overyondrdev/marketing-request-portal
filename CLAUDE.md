# Marketing request portal — instructions for Claude

**Start with the [overyondrdev.com Handbook](https://github.com/Overyondrdev/overyondr-website-v1/blob/main/docs/handbook/README.md)**:
the single source of truth for the whole platform (what runs where, sign-in without Cloudflare seats, portals, people
directory, operations, auto-fix, how we work, runbooks, decisions). If your change alters what it says, update it in
the same work (a PR in overyondr-website-v1).

The Yondr marketing request portal: a Cloudflare Worker (`yondr-marketing-requests`) with D1, R2, static assets and
Resend email, live at https://requests.overyondrdev.com behind the Yondr Google sign-in (`auth.overyondrdev.com`).
Read README.md for the map, and the shared **overyondrdev.com platform guide** ([docs/PLATFORM.md](https://github.com/Overyondrdev/overyondr-website-v1/blob/main/docs/PLATFORM.md) in
overyondr-website-v1) before changing sign-in, deploys or Cloudflare settings.

## Ship a change

1. Branch from `main` (`feature/<name>`, `fix/<thing>`, `content/<type>`).
2. `npm ci` (first time), make the change, then `npm run check` — it must pass (types, browser JS syntax, Prettier,
   Vitest, dry-run bundle). Run `npm run format` before committing.
3. **Staging first:** `npm run deploy:staging`, then `npm run e2e:staging` (README "Staging"); the owner tries it on
   https://staging-requests.overyondrdev.com before it goes live. Also try it in `npm run dev` (with `.dev.vars` from
   `.dev.vars.example`; `npm run seed:local` for sample data) as every role it affects, at 1280px and 375px.
4. Push and open a PR into `main` with `.github/pull_request_template.md`. Merging deploys (Workers Builds).
   Never force-push `main`. Never commit `.dev.vars`, `.env*`, `dist/`, `.wrangler/`, `node_modules/` or secrets.

## Auto-fix

`.github/workflows/autofix.yml`, `autofix-guard.yml` and `autofix-report.yml` let Yondr Ops fix objective bugs from the
feedback tool, and build an owner's **Implement** requests, automatically (rules: overyondr-website-v1
docs/OPERATIONS.md §6.3; flow, setup and security: `Overyondrdev/yondr-ops` README "Auto-fix"). Only issues labelled
`autofix` by the ops account (variable `AUTOFIX_ACTORS`) start them, and nothing runs until the `OPS_INGEST_TOKEN`,
`ANTHROPIC_API_KEY` and `AUTOFIX_PR_TOKEN` secrets reach this repository. The builder runs `npm run check` (types, JS
syntax, secret scan, staging guard, Prettier, tests, dry-run bundle); it may never change sign-in and the route gate
(`src/index.ts`, `src/lib/access.ts`, the session copy), the CSRF rule (`src/lib/http.ts`), permissions and roles
(`public/js/shared/workflow.js`, `src/lib/users.ts`, `src/api/ops-roles.ts`), `src/lib/ops-health.ts`, staging and its
fictional people, `migrations/`, `scripts/`, `e2e/`, generated types, Wrangler/CI/Prettier/TypeScript/Vitest config,
dependencies and the tests of those areas (`FORBIDDEN`, checked twice). Its pull requests go live only after an owner's
**Approve and publish** in Ops, which asks the owner to try the branch on staging first (`npm run deploy:staging`).
After the merge Ops waits for the Worker's next deployment (Workers Builds, or `npm run deploy`), then watches the site
and reverts automatically if anything breaks. Keep `FORBIDDEN` identical in `autofix.yml` and `autofix-guard.yml`;
changes to these workflows go through the owner (CODEOWNERS `.github/`).

## Rules

- **Permissions live in `public/js/shared/workflow.js` and are enforced in the Worker.** A new action or visibility
  rule goes there and in `src/api/*`, never only in the UI. Unknown or invisible requests return 404.
- **Request types live in `public/js/shared/catalog.js`.** Don't hard-code type-specific logic elsewhere. Keep type and
  field ids stable; they are stored in briefs. Never invent statistics, quotes or claims in help text or examples.
- **Database:** add a new numbered migration; never edit an applied one. Keep changes additive so a deploy can't break
  running requests.
- **Security:** every route except the token-only `GET /api/ops/health` (Yondr Ops' deep check, `src/lib/ops-health.ts`:
  `X-Ops-Token` = the `OPS_HEALTH_TOKEN` secret, `{ ok, db_ms }` only, otherwise 401) and `GET/POST /api/email/unsubscribe`
  (one-click unsubscribe, owner-approved 20 Dec 2026, `src/lib/unsubscribe.ts`: a signed link that can only switch one optional
  email kind off for the person it names; a plain visit redirects to Email settings) goes through the sign-in check in `src/index.ts` (`src/lib/access.ts` →
  `src/lib/yondr-session.js`, a copy of overyondr-website-v1 `auth/src/session.js`; keep it the same). Keep `workers_dev`/`preview_urls` false,
  `run_worker_first` true and the CSRF header on mutating calls. `DEV_EMAIL` is local-only. Secrets
  (`OWNER_EMAILS`, `RESEND_API_KEY`, `SLACK_WEBHOOK_URL`) go in `wrangler secret put`, never in `wrangler.jsonc`. Don't put personal
  emails in committed files; tests and seed data use fictional `@overyondr.com` identities.
- **Front end:** plain ES modules, no framework or build step. Render with the `html` tag from `public/js/lib/ui.js`
  (it escapes); never concatenate user data into markup. Use the tokens and components in `public/css/base.css`;
  Yondr Brand Guidelines v1.0 (brand type Exposure + Milling from the shared `public/css/yondr-type.css`, forest/lichen palette; font files never in this repository, `/fonts/*` from R2 after the sign-in; README "Brand type"). Accessible: labels, focus states,
  keyboard operation, `prefers-reduced-motion`, no horizontal scroll at 375px.
- **Person fields use the shared directory picker** (overyondr-website-v1 docs/PLATFORM.md §8): `data-people` on the
  input, `https://auth.overyondrdev.com/people-picker.js` in `public/index.html`, the auth host in the CSP's
  `script-src`/`connect-src`. No `<datalist>`s or staff dropdowns. Assignee selects stay limited to the marketing team.
- **Notifications** go through `notify()` in `src/lib/notify.ts`. Mark ones that need the recipient to act
  `actionNeeded` (always emailed); plain updates respect the person's email setting.
- **Staging** (`src/lib/staging.ts`): everything staging-only is behind `STAGING = "1"`, which only `env.staging` in
  `wrangler.jsonc` may set; `npm run check:staging` fails if `STAGING`/`STAGING_TEST_JWK` reach the production config.
  Staging never sends email (Outbox) and holds fictional people only (`src/lib/test-people.js`). Never copy production
  data to staging.
- Ask before adding a runtime dependency. Dev dependencies need a reason in the PR.
- Deploy with `npm run deploy` (migrations, then the Worker). The app's files are bundled into the Worker, so this
  works from Claude cloud sessions, which can't upload Workers static assets.
- After changing `wrangler.jsonc`, run `npm run cf-typegen` (move `.dev.vars` aside first so local values stay out of the types).
- The app in `public/` is bundled into the Worker by `scripts/build-static.mjs` (runs before dev, deploy, typecheck and
  tests). A new file type needs a content type there.
