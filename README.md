# Yondr marketing request portal

**https://requests.overyondrdev.com** — one place for anyone at Yondr to ask marketing for work, get it approved,
and follow it to delivery: copy, decks, one-pagers, ads, landing pages, video, trade show kits and everything between.

- **"What do you need from Marketing?"** Home starts with one search field: type a few words ("a flyer for
  back-to-school night") and it suggests the closest request types as you type (`suggestTypes()` in `catalog.js`:
  stop words, plurals and everyday synonyms), with _Something else_ always offered; the words become the draft's title.
  Below it: popular types as cards (`FEATURED`), drafts to pick up, and **your requests** as cards with a five-step
  tracker (Submitted → Approved → In progress → Ready for your review → Done; `TRACKER`/`trackerOf()` in
  `workflow.js`), who's on it, the due date, and the one thing you need to do (`nextAction()`: "Answer 1 question",
  "Review the work", "Revise and resubmit", "Approve or decline"). A card shows how long a type usually takes only from
  real delivered requests (median, at least 3); there is no fixed turnaround per type.
- **A brief that takes a few minutes and gives a designer what they need.** 25 request types in 8 categories, each with
  its own questions; answers reveal follow-up questions only when they apply. The brief is six focused steps (Goal,
  Details, Message, Examples, Timing, Summary; `FLOW_STEPS`; Examples come before Timing), with a **sticky step bar**
  (it stays under the app bar while you scroll; numbered dots on phones; arrow keys, Home and End move between steps,
  Enter opens one), a progress bar and "About n min left" estimated
  from the questions still shown (`estimateSeconds()`). Good and vague example answers sit under key questions
  (`examples`). Step 1 asks, in order: the request's name, one **In your own words** box (what it is, what you need,
  why, and who it's for; field id `objective`, so older briefs keep their answer) and the audiences, with the
  requester's vertical's audiences first and the rest behind _Show all audiences_ (`AUDIENCES_BY_VERTICAL`,
  `audiencesFor()`; an unknown vertical shows them all). Optional questions like _Is there an existing deck we can
  adapt?_ (yes → a link, or upload it; no → the designer decides) and _Is there a specific
  number of slides/pages/posts?_ (yes → a number) come from `adaptFields()`/`countFields()` with each type's own words.
  Questions the owner removed (presenter, speaker notes, presentation date, "Team", "Who approves this") are `retired`:
  never asked again, but an old brief's answer still shows. **Nothing is asked twice:** what the work must contain is one
  question on Message (_Text, data or content to include, and anything to avoid_, id `must_include`), and examples are
  asked once, on Examples (`reference_links`). Graphic design's old _Text, data or content to include_ and _Examples
  you like_ are retired with `movedTo`; `migrateBrief()` moves their answers when an older draft opens (requests already
  submitted still show them). **Something else:** every question with an _Other_/_Something else_ option gets a
  required text question right after it (`<id>_other`, e.g. `graphic_kind_other`, `where_used_other`, `region_other`;
  `withOther()` in the catalog, worded by `otherLabel`), shown only when that option is picked. **Regions:** _Which
  regions will it be used in?_ is pre-selected once from the requester's region (profile or directory) through the
  editable `REGION_DEFAULTS` table (`regionsFor()`); an unknown region selects nothing, and _Clear all_ or unticking
  changes it. **How many to print or order** (owner, Dec 2026: "unknown should be an option, and people just put a
  number in"): every print or order amount (one-pager copies, leave-behinds, handouts, giveaways, and _How many in
  total?_ on Print, signage or packaging and on Swag; field type `quantity` in the catalog) is a whole-number box
  (1 to 1,000,000, a numeric keypad on phones) plus **Unknown / not sure yet**, which clears and disables the box. Where
  it was required, a number or Unknown is required. The value is a number or `"unknown"` (`QTY_UNKNOWN`); summaries,
  the request page, emails, exports and Tasks show _1,500_ or _Unknown_ (`formatAnswer()`). Older answers written as
  text are tidied when a draft opens (`migrateBrief()`: "1,500" → 1500, "not sure" → Unknown); words it can't read
  ("500–1000") stay as written, with a note asking for one number. The size breakdown on those two types (_Sizes, and
  how many of each_, id `quantities`) is now optional words. **No source files:** Yondr delivers final formats only; graphic design's _Editable source_ file type is in
  `retiredOptions` (still valid in old briefs, dropped from drafts). Quick dates for _When do you need this by?_ (in 1 week /
  2 weeks / a month, plus the usual time when there is data) and "why that date". Nobody is asked who approves: the
  requester's direct manager does (their profile), shown as information; only when we don't know the manager yet does
  the brief ask who it is (and keeps it on their profile). **Tips** sit at the top of each step and change with the
  kind of work, the requester's vertical, the step and what is filled in so far (`TIPS` and `tipsFor()` in the catalog:
  plain advice, no statistics or claims; a tip about a question jumps to it). _What would make it stronger_ on the
  strength line lists 1–3 nudges that jump to the question. Each uploaded file says why it's there (_Reference or inspiration_, _Use in the design_,
  _Brand or partner requirement_, _Other_ with a note; `FILE_PURPOSES`, `PATCH /api/files/:id`), shown on the summary
  and the request page. **Duplicate uploads:** before a file uploads, the browser works out its SHA-256 and asks
  `POST /api/files/check` whether the same file is already on a request the person can open; if so it shows a small
  preview (file name, thumbnail for images, the request) and asks _Upload anyway_ or _Don't upload_. Requests they can't
  open are never mentioned. The hash goes with the upload and R2 verifies it (`files.sha256`, migration `0007`), so a
  client can't claim a false match. Files are **matched by the file's contents, not its name** (never by name, type or
  size). **Already in the Asset Library** (see "Files already in the Asset Library" below): the same check asks the
  library too, and when it has the file the default is to link to the library asset instead of uploading a copy. Drafts save as you type, files and their purposes included; a draft is deleted only from
  **My requests → Drafts**, after a dialog that needs _I understand_ ticked (`DELETE /api/requests/:ref?confirm=delete`;
  the API refuses it otherwise), never from inside the brief or Home. On wide screens the brief uses the full width:
  short answers sit two to a row, the _In your own words_ examples beside the box, and _Your work_ is a drawer (the
  **Your work** button) instead of a column. The summary is the brief as a manager and designer read it (goal, audience,
  deliverables, key message and must-haves, examples and files, deadline and why, approvals), and each section is edited in
  place. After submitting: what happens next, who acts, and a link to track it (`/requests/:ref/submitted`).
  Keyboard: Enter continues from a text field, Ctrl/Cmd+Enter from anywhere, Alt+← goes back, Esc closes panels.
- **Requester profile** (`src/lib/profile.ts`, `/profile`, migration `0006_profiles_members_files.sql`): name, email,
  role or title, vertical, department, region (only in Sales and Account Relations) and direct manager. **Vertical and
  department** (owner, 13 Dec 2026; see _Vertical and department_ below): the vertical is worked out automatically and
  shown read-only; the department is the person's selection, pre-filled. The company people directory (yondr-auth's read-only KV
  `DIRECTORY`, handbook 05) wins wherever it has a value and is shown read-only, marked _From the company directory_;
  the person fills in the rest on **Your profile** (menu), and confirms their details once, on their first request
  (_Confirm your details_; `users.profile_confirmed_at`). After that the box on the brief's first step is one line
  (_Your details_: name, role, vertical, region, manager) that opens on demand. Nothing is guessed. **Manager changes
  need an admin:** the manager approves the person's requests, so once one is known (directory, an approved change, or
  the one they added while none was known) the person can only _suggest_ a different one (`POST /api/me/manager-suggestion`,
  withdraw with `DELETE`; `PATCH /api/me` answers 409). Portal admins see **Manager changes** at the top of People &
  routing and get a bell notification; _Approve_ sets the manager (`users.manager_approved_at`: it then wins over the
  directory) and moves the person's drafts to the new manager, _Decline_ keeps the old one (with an optional note).
  `GET/POST /api/admin/manager-suggestions[/:id]`, `src/api/managers.ts`, table `manager_suggestions` (migration
  `0007_manager_suggestions_file_hashes.sql`). A manager a lead or admin sets in People counts as decided the same way.
  People also sets (overrides) a person's vertical and department, region and **territory** (`users.territory`, migration `0010_territory.sql`: the
  states or area within the region, e.g. `CA/HI`; the directory has none).
- **Import reporting lines** (admins; People & routing → People → _Import reporting lines_; `src/api/reporting-lines.ts`):
  paste an org chart from a spreadsheet (tab-separated) or a CSV, one person per row: name or email, manager (name or
  email), and optionally vertical, department, region, title, territory, with or without a header row. Blank cells change
  nothing. A vertical or department from an import counts as `import`: it replaces what the directory filled in, never
  what a person or an admin chose (the preview lists those as kept).
  `POST /api/admin/reporting-lines/preview { text }` matches each name to **exactly one** person in the people directory
  (or the portal's own named people) and returns the plan without writing; a name that matches no one or several people
  is _unresolved_ (with the closest names offered, never picked) and nothing is written for its row; so is a person
  listed twice, someone as their own manager, or a deactivated manager. `POST /api/admin/reporting-lines/apply
{ text, source, confirm: true }` re-plans on the server and applies the ready rows: the manager counts as decided
  (`manager_approved_at`, wins over the directory), drafts waiting on the old manager move to the new one, managers who
  can't approve yet are marked as approvers, people who haven't signed in get their row (as _Add person_ does), and every
  change is audited (`person_updated` with the `source` label, plus one `reporting_lines_imported`). No emails are sent.
  Optional columns **Org department** and **Level** (owner, 1 Jan 2027; migration 0022) take the company org chart's own
  department and reporting level: **Who's who** (`/team`) then shows that department (the Inside Team groups follow it)
  and the chart's title instead of the directory's, and `org_level` is in `/api/team`. Request routing keeps the portal's
  own Department list (`users.department`).
  **Departments** (a tab on Who's who, beside Map, Sales and Inside Team): the whole company, one section per department
  (the org chart's, where imported) with its headcount, who leads it and its reporting lines (owner, 1 Jan 2027: "keep the
  people organized by department").
- **Region defaults.** "Which regions will it be used in?" is pre-selected from the requester's region
  (`REGION_DEFAULTS`/`regionsFor` in `public/js/shared/catalog.js`; "South/Central US", "Western US" → United States),
  and from their territory when the region alone doesn't say: a territory made only of US states (upper-case codes such
  as `MI/IL`, `North TX/OK`, `So CA`, or full names such as `Colorado/Utah`) counts as the United States.
- **Vertical and department** (owner, 13 Dec 2026: "We should know what vertical someone is in automatically and it's
  not a selection … Keep the current selection for departments the same and make it auto populate";
  `public/js/shared/departments.js`, `src/lib/placement.ts`, `src/api/verticals.ts`, migration
  `0014_vertical_department_sources.sql`).
  - **Vertical** (`users.vertical`): Education, Entertainment, Commercial, Special Events, or **Inside Team** for anyone
    none of the four fits confidently. Not the person's choice: My account and the brief's _Your details_ show it
    read-only (_Vertical: Education_, _From the staff directory_) with a quiet **Not right? Let us know**, which sends a
    correction that portal admins approve or decline, like a manager change (`POST/DELETE /api/me/vertical-suggestion`,
    `GET/POST /api/admin/vertical-suggestions[/:id]`, table `vertical_suggestions`, bell notification to admins, _Vertical
    corrections_ at the top of People & routing; approving sets it as an admin's). Leads and admins also set it in the
    People edit dialog (_Automatic (…)_ hands it back to the rules). Routing is unchanged (_Approver by vertical_):
    Inside Team is not a vertical there, so its requests go to the manager.
  - **Department** (`users.department`): the same selection as before (Sales, Account Relations, Partnerships, Customer
    Success, Operations, Product, Policy & Government Affairs, People, Finance, Executive, Marketing, Other), asked of
    everyone (vertical people too: an Education Account Executive's department is Sales), pre-filled with _From the
    staff directory_ until the person chooses; required to confirm the profile.
  - **How they're worked out** (`inferAll()`), strongest first: a value a person (department only), an admin or an import
    chose; the directory's Team (and, once it has one, Vertical) column through each name's _other names_; the job
    title (the longest matching word wins, a tie fills in nothing; e.g. Show Operations and Tours & Talent →
    Entertainment, Private Events → Special Events, Partner Success → Customer Success); the reporting line (the
    nearest manager whose value is known; Executive and Other don't pass down); the vertical falls back to Inside Team.
  - **Who chose it** (`users.vertical_source`, `users.department_source`): `you` | `admin` | `import` | `directory`.
    Precedence: the person's own choice and an admin's (the latest of the two wins) > an import > the directory; the
    directory never replaces any of the others. Values stored before Dec 2026 count as `import` (vertical) and `you`
    (department).
  - **The rules are data**: People & routing → _Vertical and department rules_ (leads see, owners and admins change;
    setting `profile_rules`, audited `profile_rules_updated`): words in a job title and other names per vertical and
    department; the names themselves are fixed. `GET/PUT /api/admin/profile-rules`. The card shows what the rules give
    today.
  - **Filled in automatically**: the hourly cron writes what is worked out into `users` where nothing is stored or the
    stored value came from the directory (`syncPlacements()`; source `directory`; each change audited `person_updated`
    with `via: 'directory'`, plus one `profiles_synced` with the counts). Its first run after the Dec 2026 deploy was the
    one-time backfill. Admins can run it now with _Fill in from the directory now_ (`POST /api/admin/profile-rules/sync`,
    `{ dry_run: true }` to preview).
- At submit each request keeps a snapshot
  (`requester_name`, `_title`, `_vertical`, `_department`, `_region`, `_manager`), shown as _Requested by_ on the brief.
  Staging uses the fictional `TEST_DIRECTORY` (`src/lib/test-people.js`), never the real directory.
- **Suggest answers from this** (under the _In your own words_ box). The person gets suggested answers to the other
  questions to Use, Edit or Skip (or Use all). `src/api/assist.ts`: Workers AI (binding `AI`, `@cf/meta/llama-3.3-70b-instruct-fp8-fast`,
  the same as yondr-ops and yondr-feedback) restructures only what they wrote; the Worker then drops any answer that
  isn't a valid option or isn't grounded in the text (most of its words must come from the paragraph; numbers and links
  must appear in it; no dates). Without AI (no binding, an error, the per-person limit of 20 per 10 minutes) a local
  pass suggests the options and audiences the text names, and its links. The box itself is never suggested back.
  Briefs from before December 2026 may still carry the old separate paragraph (`own_words`), shown to the designer. `GET /api/assist` says whether AI is on; `POST /api/assist/brief` `{ type_id, text }`.
- **"Your work"** (`public/js/lib/work.js`, `GET /api/work`): a persistent right-hand column on Home, request pages and
  projects (at 1200 px and wider; a drawer on the brief), and **Your work** in the sidebar (and a button in the phone bar) with a sheet below that (bottom sheet on phones).
  _Waiting on you_ is pinned at the top across everything; then each **project** with its requests (status chip, due
  date, "No update for n days"), how many wait on you and the next due date; then **In progress** and **Delivered**
  (no project). Status chips use the same words as My requests (`stageTag()`).
  Marketing also sees _Updates asked for_ and their _Overdue_ work. On wide screens Home leaves your requests to the
  column and shows **Your projects** as cards instead. The brief's strength is one compact line with _What would make it stronger_;
  timing and what happens next are on the summary and the confirmation.
- **Projects** (`src/api/projects.ts`, `public/js/views/projects.js`, migration `0005_projects.sql`): several requests
  that belong together, e.g. _Back-to-school 2027_ with a flyer, a parent email and social posts. A project has a name,
  owner, optional event date, a shared goal and audiences. On the brief's first step, _Part of a project?_ (one
  optional select) picks one of yours, creates one inline (name and optional date), or leaves it out. A project page
  (`/projects/PJ-101`) shows progress ("2 of 5 done"), every request with the tracker, assignee, due date and next
  action, and one timeline across them; **Add a request to this project** starts a brief in it with the goal,
  audiences and "why that date" prefilled (all editable). Requests can be moved in or out from the request page
  (_Project_ in Details). Who sees what (`workflow.js`, enforced by the Worker): a requester sees their own projects
  and files only their own open requests into them; the marketing team, leads and admins see every project
  (`/projects?scope=all`, filters by requester, department and status); the owner and leads edit a project.
  **Collaborative projects** (`project_members`): the owner invites colleagues (_Invite people_, the directory picker;
  `POST /api/projects/:ref/members`, an in-app notice `project_invite`) and removes them; a member may leave
  (`DELETE …/members?email=`). Members see every submitted request in the project (they are listed under Following),
  add their own and comment; only each request's requester accepts its work or answers for it, and approval stays
  with the approver (the UI says so). A project is private to its owner, its members and the marketing team, leads
  and admins: anyone else gets 404 for the project and its requests (`canViewProject`, `canView`, `canFileRequest` in
  `workflow.js`, enforced in `src/api/projects.ts` and `src/lib/requests.ts`).
- **Follow-ups and quiet requests.** On a request that is with the approver or marketing, the requester can **Ask for
  an update** (`follow_up` in `ACTIONS`): a note flagged _Asked for an update_ in the conversation, and an action-needed
  notification (`notify()`) to the approver while it waits for approval, otherwise the assignee, or every lead if
  nobody is assigned. Once a day per request (429 after that). Any reply from them answers it. A request with no
  update from anyone but the requester for `stale_days` working days (pending approval, queued or in production) shows
  **No update for n days** on cards, in Your work and on the request page, which offers Ask for an update. The
  reminders cron (weekdays, 14:05 and 19:05 UTC; none on staging) also sends whoever has a quiet request one gentle
  reminder, at most once a week per request (`kind: 'quiet'`). **My requests** is grouped **Drafts · In progress ·
  Delivered** (`groupOf()`), each request tagged with where it is (_Awaiting approval_, _Queued_, _In progress_,
  _Question for you_, _Ready for your review_, …) plus _Overdue_ or _No update for n days_ (`stageTag()`); **Following**
  (requests you follow, were added to, or that are in a project you belong to) uses the same groups without Drafts.
  Both keep the stage chips, a project filter and search. Home uses the same headings. The bell shows the project with each update.
- **Time to submit** is measured (migration `0004_brief_timing.sql`): when the draft started, the first submission, the
  seconds the brief was on screen and in use (counted by the page while visible and touched in the last minute, sent
  with autosaves, capped) and whether "Describe it" was used. Reports → _Time to submit a brief_: median minutes in
  use, the share under 5 minutes, median clock time, and how many used "Describe it".
- **Media releases for photo and video work** (see "Media releases" below): the brief asks for the signed releases (or
  "No identifiable people or private locations"), and a marketing lead, admin or the assignee verifies them before work
  starts.
- **Approval.** Requests go to the requester's direct manager (the directory's, or the one on their profile) by email
  and in the portal. Only people marked as approvers (and marketing leads and admins) can be chosen, and the Worker checks
  it on every save, submission and approval. Approvers approve, decline with a reason, or ask a question first. A lead
  can change the approver of a request that is still waiting (for example when the approver has left). Some verticals
  have one approver for all their requests instead: see _Approver by vertical_ below.
- **Routing.** Once approved, the request goes to the type's default creator (set by leads under _People & routing_),
  who is alerted straight away; otherwise it lands in the queue and leads are alerted to assign it.
- **Questions in the system.** Ask a question in the request; _pause work until answered_ puts the request in
  "Question for requester", and answering resumes it automatically. Marketing keeps private internal notes.
- **Everyone sees where it is.** A progress bar (Brief → Manager approval → Marketing queue → In production →
  Your review → Delivered) with dates, and _Waiting on_ naming who has the next move. Notifications at every step;
  reminders for approvals, questions and reviews that wait, and for work due soon or overdue.
- **Review and close.** Deliverables are versioned by round. Requesters accept (with a 1–5 rating) or ask for changes.
  Ad creative is reviewed in the [ad library](https://ads.overyondrdev.com); ad requests link to it (on staging, the
  links and the "Add a link" suggestion point to its staging twin, `staging-ads.overyondrdev.com`: `public/js/lib/peers.js`).
- **Work queue and reports for marketing.** Board, list and calendar views; workload per person; reports on volume,
  approval time, first response, turnaround, on-time delivery, estimates hit or slipped, first-time-right, ratings, by type, department and
  person; CSV export.
- **People from the Yondr directory.** Every field where you enter a Yondr person (approver, followers, your manager,
  people in _People & routing_) uses the shared people picker from `auth.overyondrdev.com`: type a letter or two and
  pick from up to 6 matching people (name and title). The Worker still checks every address server-side. See
  [platform guide §8](https://github.com/Overyondrdev/overyondr-website-v1/blob/main/docs/PLATFORM.md).
  **Faces, not just names** (owner, Dec 2026): wherever a person appears (requester, approver, assignee and manager,
  who's in the loop, comments and the activity history, queue cards, Your profile and the sidebar's foot, People &
  routing, and staging's role bar) their avatar is their **Google profile photo**. The sign-in keeps it when they sign
  in, and the browser loads the map (and directory names) once per visit from `https://auth.overyondrdev.com/api/people/photos`
  (the UI kit's `public/js/lib/yondr-avatar.js`, cached for the tab for 15 minutes). The image comes straight from
  `lh3.googleusercontent.com`, the one host added to `img-src`, with `referrerpolicy="no-referrer"`. It is laid over
  first and last initials on a brand tint, which show while it loads, for anyone without a photo (not signed in since the
  change; staging's fictional people) and if it fails (`avatar()` in `public/js/lib/ui.js`, a thin wrapper over the kit). Beside a written name the
  avatar is `aria-hidden`; on its own (queue card assignee) it is an image named after the person. Why not proxy the
  photos through this Worker: the browser already signs in to the sign-in host, and the images are Google's own
  public CDN, so a proxy would add a cache and bandwidth to run, with no privacy gain beyond `no-referrer`.
- **Feedback on the portal.** The Yondr feedback tool ([yondr-feedback](https://github.com/Overyondrdev/yondr-feedback),
  one script tag in `public/index.html`, `data-project="requests"`) adds a _Give feedback_ tab to every screen. Its
  options fit the portal: _Something's broken_ (stored as a bug, the only kind Yondr Ops may auto-fix), _Hard to use_,
  _Wording or help_, _Idea or improvement_, _Question_, _Love it_, _Other_, and _Which part of the portal?_ (preselected
  from the screen). It records only the screen's route (e.g. "Request MR-311"), never a request's title or contents.
  Feedback is reviewed at https://feedback.overyondrdev.com/admin (project _Marketing requests_). The CSP allows
  `https://feedback.overyondrdev.com` in `script-src`, `connect-src`, `img-src` and `font-src`, and nothing else from
  any other host except the sign-in (`auth.overyondrdev.com`: the people picker and photos) and Google's photo host
  `lh3.googleusercontent.com` in `img-src` (avatars).
- **Yondr only.** The Yondr Google sign-in (`auth.overyondrdev.com`, `@overyondr.com` Google accounts only), checked by
  the Worker on every request. See the [overyondrdev.com platform guide](https://github.com/Overyondrdev/overyondr-website-v1/blob/main/docs/PLATFORM.md).
  One exception: **`GET /api/ops/health`**, Yondr Ops' deep health check (`src/lib/ops-health.ts`). It needs no
  session but the header `X-Ops-Token` equal to the Worker secret `OPS_HEALTH_TOKEN` (constant-time comparison; the same
  value is `REQUESTS_OPS_HEALTH_TOKEN` on `yondr-ops`), reads one row of `requests` and answers `{ ok, db_ms }`, nothing
  else. A missing or wrong token, or no secret, is a 401 whoever is signed in. Staging has no token (always 401).

## Emails

The platform's email rule (owner, 20 Dec 2026: "I want to ensure that people aren't receiving too many emails. We need
to follow best practices."), written in the handbook (overyondr-website-v1, `docs/handbook/06-operations.md`, "Emails to
people: one rule for every portal"). **An email has to need the person**; everything else goes to the bell.

**What is emailed.** One map decides it: `KINDS` in `public/js/shared/alerts.js` (shared by the Worker and the Settings
page; a test fails if the code notifies a kind that isn't in it). Every notification still goes to the **bell**.

| Rule      | When                                                 | Switch off?                   | Kinds                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------- | ---------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `act`     | Right away                                           | No (locked: work would stall) | `approval_requested` (approver), `question` (the person asked), `delivered` (requester: please review), `changes_requested` (assignee, or the leads when unassigned), `release_uploaded` (whoever checks releases), `release_changes` (requester: upload a different release), `release_form_asked` (the Operations contact), `ask_reminder` (an ask still waiting), `final_review_digest` (the final reviewer's daily email) |
| `mention` | After 10 minutes; 3 or more waiting become one email | Yes (on by default)           | `mention`: someone @mentioned you in a comment, question or internal note                                                                                                                                                                                                                                                                                                                                                     |
| `bell`    | Bell only, plus the optional daily summary           | n/a                           | everything else: status changes and decisions, `delivered_info` (followers), assignments, comments without a mention, answers, files, `release_verified`, due soon / overdue / quiet / past-estimate reminders, `ask_overdue`, roles …                                                                                                                                                                                        |

Unknown kinds are `bell` (calm by default).

**Limits** (`src/lib/email-queue.ts`, `src/cron.ts`; constants in `alerts.js`):

- **Never about your own action** (`notify()` drops the actor).
- **One email per item per person per hour** (`ITEM_GAP_MINUTES`) for mentions: a later mention about the same request
  (or page) waits until an hour after the last email on it, then everything waiting goes in one email. **Asks are
  exempt**: an ask always goes right away, and anything waiting on that request rides along under "Also on this
  request". **The same ask is never sent twice** (an identical one waiting or sent in the last day isn't queued again).
- **Reminders only for asks, at most two**: after 2 and 5 working days (`REMINDER_DAYS`) for an approval, a blocking
  question or work waiting for the requester's review (`ask_reminder`, emailed). On the next working day (6) the person
  who asked gets one bell note (`ask_overdue`: the requester and the marketing leads for an approval, the question's
  author, or the assignee for a review); then nothing more. Counted per wait in the `reminders` table (`ask-<kind>-1`,
  `-2`, `-overdue`, kept a year). Other reminders (due soon, overdue, past estimate, quiet) are bell only.
- **At most 10 mention emails per person a day** (`MENTION_DAILY_CAP`, Eastern day, counted per email): the rest are
  kept as `capped` and go in the next daily summary (and are in the bell).
- **Reminders and daily summaries only on working days, 8:00–18:00 Eastern** (`WORK_HOURS`, `inWorkHours()`); asks and
  mentions go when they happen.

**Every email** has a subject naming the item and what is needed ("Approval needed: … (MR-…)", "Changes requested: …"),
one button to the item, a plain-text part, a line saying why it was sent ("You're getting this because Dana asked you to
approve it", `whyLine()` in `alerts.js`), a footer link to **Email settings** (`/profile#email`), From the portal's
address and Reply-To the person who acted, and `List-Unsubscribe` headers (`src/lib/unsubscribe.ts`):

- Optional kinds (mentions, the daily summary): `List-Unsubscribe: <https://…/api/email/unsubscribe?e=…&k=mentions|summary&s=…>`
  and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058). The mail app POSTs there and that email is
  switched off for that person. **No sign-in and no CSRF header on this one path**: mail apps POST without cookies, so
  the HMAC-SHA256 signature over the person and the kind is the only authority, and all it can do is switch that one
  optional email off. A GET only shows a page with a button (link scanners open links). The key is the optional
  `UNSUBSCRIBE_SECRET` secret, else `RESEND_API_KEY` (staging: its test-session key), each with its own prefix; rotating
  it only makes old links say "expired".
- Asks: `List-Unsubscribe: <https://…/settings#email>` only (they can't be switched off; no one-click POST).

**Mentions.** In a comment type `@` and a name ("@Dana Designer"; also `@first.last`, the full email, or a first name
when only one person has it), or pick from **@ Mention someone…** under the message box. Only people who can already
see the request count (everyone involved, the project's owner and members, the marketing team; in an internal note,
the marketing team only: `mentionable()` in `src/lib/requests.ts`, `findMentions()` in `alerts.js`). The mentioned
person gets one `mention` (bell + email) instead of the plain `comment` note; `comments.mentions` keeps who, and the page
highlights them.

**Who wrote it.** Comment, question and mention emails show the commenter's name and Google photo (from the people
directory, only `https://lh3.googleusercontent.com/`; otherwise their initials) above their words, with **Reply**
linking to the comment (`/requests/MR-…#c-<id>`). Replies go to the commenter.

**The queue** (`src/lib/email-queue.ts`, table `email_queue`, migrations `0017_email_calm.sql` and `0018_email_rule.sql`):

- Every email waits in `email_queue` first, with its `item` and `send_after` (now for an ask, +10 minutes for a mention,
  or, for a mention, the hour since the last email on that item). An ask is sent from the queue straight away (`flushPeople`, in the
  same `waitUntil`); the **5-minute cron** (`*/5 * * * *`) sends everything else that is due.
- **Never twice:** a run claims the rows before sending and marks each email's rows sent once Resend accepts it
  (`sent_key`); Resend's idempotency key is made from the row ids (`mrq-email-<id>`, `mrq-summary-<hash>`), so a retry of
  something that did get through is ignored.
- **Never lost:** if Resend fails, the rows go back to waiting and the next run tries again (`attempts`, `last_error`);
  only rows still failing after 3 days stop (`failed_at`, logged).
- Deactivated people get nothing; people who switched mentions off get no mention emails (checked when queued and
  again when sent).

**Each person's choices** (owner, 20 Dec 2026: "give them options in their profile for how they want to receive emails
and how frequently so that it's not a one size fits all"; handbook 06 "Email settings: each person chooses"). **Your
profile → Email settings** (`/profile#email`, shown in place on Your profile, which your picture at the foot of the sidebar
opens; owner, 20 Dec 2026: "my profile access should be through my profile picture in the bottom of the nav". Linked
from Settings and every email's footer; the old `/settings#email` opens it too; `public/js/lib/email-settings-ui.js`, `PATCH /api/me` `{ email_prefs }`, columns on `users`, migration `0019_email_choices.sql`):

| Kind            | Choices (default first)                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------------------------------- |
| Asked to act    | Email right away · Email twice a day (9:00 and 14:00 Eastern, working days). Never off                           |
| Mentioned       | Email right away (after 10 minutes, bundled) · Hourly roundup · Daily roundup · Weekly roundup · Off (bell only) |
| Everything else | Off (bell only) · Daily roundup · Weekly roundup                                                                 |

- `email_prefs`: `asks_mode` (`now`/`twice`), `mentions_mode` (`now`/`hourly`/`daily`/`weekly`/`off`), `other_mode`
  (`off`/`daily`/`weekly`), `roundup_hour` (8–18 Eastern, default 9), `roundup_day` (0–6, default 1 = Monday),
  `roundup_workdays` (default on), `mutes`; plus read-only `mentions`, `asks`, `summary` for older pages. The older
  booleans (`mentions`, `summary`, `summary_hour`) are still accepted on `PATCH` and mapped.
- **Twice a day**: an ask is queued for the next 9:00 or 14:00 Eastern working-day slot (`nextAsksSlot`); the asks due
  then go together in one email ("N things waiting for you"). Reminders stay at 2 and 5 working days.
- **Hourly roundup** (mentions): the queue holds a mention until an hour after the last mention email, then sends one
  email listing all waiting mentions (no 10-a-day cap: at most one an hour anyway).
- **Daily / weekly roundups** (`sendRoundups`, the hourly cron; `roundupDue`): at or after the person's hour (Eastern),
  weekly on their day, not at the weekend unless they switched "Only on working days" off; once a day at most. One email
  with a Mentions section (unread mention notifications since the last mention roundup) and/or an Updates section
  (unread bell notifications, plus mentions held back by the daily cap, since the last). Never empty. A person on a
  roundup gets no separate emails for that kind. `users.mentions_roundup_sent_at` / `email_summary_sent_at` make each
  once per period; a failed send is retried in a later hour.
- **Subscribe** = picking an email or roundup here. **Unsubscribe** = the one-click link: `mentions` → Mentioned Off,
  `summary` → Everything else Off, `roundup` (a roundup email with both) → both roundups Off. Asks: the link opens Email
  settings.
- **Older choices map over** without rewriting data (`emailChoices()`): `email_mentions = 0` → Mentioned Off;
  `email_summary = 1` at `email_summary_hour` → Everything else Daily at that hour (outside 8–18: 9:00);
  `email_updates = 0` (the old "Email me updates" off) → Everything else Off. `users.email_asks` is not read.
- In-app alerts (the bell), per group, in their own card: Asks to act and Mentions (always on); Comments and answers,
  Progress and decisions, Assignments and following, Reminders, Media releases, Your profile and role (on; turn off to
  hide their plain updates, `users.alert_mutes`). Anything that needs you to act always shows.

**Staging:** the 5-minute cron runs there too (into the Outbox, which also keeps each email's headers). The Outbox page
shows what is waiting and has **Send what's waiting now**; CI: `POST /__staging/emails` (CI key) `{ action: 'flush' }`
or `{ action: 'summary', email? }` (the roundups now, whatever the time).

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

One number sits with them: **`stale_days`** (default **5**, 2–30): working days without an update from marketing or the
approver before a request counts as _quiet_. Admins change it in People & routing → Process (a number field; leads see
it). See _Follow-ups and quiet requests_ below.

## Approver by vertical

Owner request (12 Dec 2026): one approver for every Commercial request and one for every Entertainment request, instead
of the requester's manager. Education and the other verticals keep manager approval (the reporting lines).

- **Who:** People & routing → _Process_ → **Approver by vertical**: one person per vertical (Education, Entertainment,
  Commercial, Special Events), chosen with the directory picker; empty = the requester's manager approves, as before.
  Admins and owners change it (leads see it); saved as the setting `vertical_approvers` (`{ "Commercial": email, … }`),
  audited as `process_updated`. Naming someone marks them as an approver (`users.is_approver`, audited as
  `person_updated` with `reason: 'Approver by vertical'`).
- **Which vertical a request belongs to** (`requestVertical()` in `workflow.js`): the audiences picked in its brief,
  when they all point to one vertical (`AUDIENCES_BY_VERTICAL` in `catalog.js`: e.g. Workplaces, Hospitality or Courts
  & government → Commercial; Productions (film & TV) → Entertainment; audiences of no vertical, like Investors, don't
  count; audiences shared by two verticals or mixed across verticals don't decide); otherwise the requester's own
  vertical (worked out automatically: _Vertical and department_ above; Inside Team → the manager).
- **Who approves** (`routeApprover()`): a vertical with a named approver → that person, whoever was on the draft. If the
  requester _is_ that approver: their manager, or an owner (`OWNER_EMAILS`) when they have none. Any other vertical:
  the manager. The Worker decides when the request is submitted (and again on resubmit, so a brief that changed vertical
  is routed again; an approver the vertical rule set gives way to the manager); the brief shows who will approve before
  that ("Name approves Commercial requests", and why). The submit event records `approver_rule` and `vertical`.
- **Unchanged:** a lead can still change the approver of a waiting request; final review follows the vertical
  approver's approval like a manager's; the media-release gate; requests already waiting keep their approver (nothing is
  reassigned when the setting changes).
- **Staging:** "Reset the demo" names Cora Commercial (Commercial) and Ezra Entertainment (Entertainment), with one
  request waiting for each.

### No approval needed

Owner request (14 Dec 2026): named people (senior leaders and department heads) don't need anyone's approval.

- **Who:** People & routing → _People_ → edit a person → **No approval needed** (admins and owners only; leads see the
  _No approval needed_ badge and the filter). Saved as `users.no_approval` (migration `0016`, additive), audited as
  `person_updated` (`no_approval: 1` or `0`). Deactivating someone clears it, like the approver flag.
- **What it does:** their requests go straight to the marketing queue, like a marketing lead's own request
  (`skipsApproval()` in `workflow.js`; `routeApprover()` returns rule `not_needed`), whatever the vertical or manager.
  The brief says "Your requests don't need approval". The submit event records `auto_approved: 'no_approval'`. Final
  review doesn't apply (it follows an approval only). Request types that need no approval are unchanged.

### Their requests are approved by

Owner, 30 Dec 2026: People & routing → _People_ → edit a person → **Their requests are approved by** (admins only; the
directory picker; `users.approver_email`, migration `0021`, audited as `person_updated`; badge _Approved by …_). When set,
that person approves this person's requests instead of their manager or their vertical's approver (`routeApprover`, rule
`person`), and is marked as an approver. For leaders whose own manager doesn't approve marketing requests in the portal
(e.g. the vertical heads: the head of brand approves them and agrees them with their managers outside the portal). After
that approval the request goes on as usual (final review, the marketing pipeline). Empty: the usual routing.

### Second approval

Owner request (14 Dec 2026): Private Events requests are approved by their manager and then by a second approver.

- **Who:** People & routing → _Process_ → **Second approver by vertical**: one person per vertical (directory picker),
  admins and owners change it (leads see it); saved as `second_approvers`, audited as `process_updated`. Naming someone
  marks them as an approver (`person_updated`, `reason: 'Second approver by vertical'`).
- **Which requests** (`secondApprover()` in `workflow.js`): the requester's own vertical (their team, worked out as in
  _Vertical and department_), whatever the brief's audiences. No second step when the second approver is the requester
  or already the first approver (for example the first approver's own request going to their manager).
- **The flow:** worked out on submit (`requests.second_approver_email`; the submit event records `second_approver`).
  The first approver (or a lead on their behalf) approves → it stays **Awaiting approval** and moves to the second
  approver (`approver_email`; the first step is kept in `first_approver_email`, `first_approved_by`,
  `first_approved_at`, the event records `step: 1`). The first approver keeps seeing it as a watcher. The second
  approver is emailed (action needed) and the requester is told. The second approval (`step: 2`) is a normal approval:
  final review follows, unless it is skipped (below). Declined or vetoed and resubmitted: it starts again with the first
  approver. Data: migration `0016` (nullable columns; earlier requests stay one-step).

### Approvals go straight to work

Owner request (14 Dec 2026): People & routing → _People_ → edit a person → **Approvals go straight to work (no final
review)** (admins and owners; `users.skip_final_review`, migration `0016`, audited as `person_updated`; badge _Straight
to work_). A request this person approves (as manager, vertical approver or second approver) skips final review and
goes to marketing now; the approve event records `final_review_skipped: 'approver_skips_final_review'`. A lead
approving on their behalf doesn't skip it.

## Final review (the daily veto)

Owner request (11 Dec 2026): a named person gets an approval email at the end of each day with requests, so they can
veto any of them; what isn't vetoed is approved, as long as the manager approved it. Off until someone is named.

- **Who:** People & routing → _Process_ → **Final reviewers (daily veto)**: one or more people, chosen with the
  directory picker (admins and owners change it; audited as `process_updated`; never hard-coded). Nobody named: a
  manager's approval goes straight to marketing, exactly as before. Requests that need no approval (or leads' own) skip
  final review too: it follows a manager's approval only.
- **The flow:** the manager approves → **Approved · in final review**. The requester sees "Approved by your manager.
  Final review closes 9:00 am EST, Mon, Dec 14." Nothing goes to marketing or Yondr Tasks yet. When the window closes
  (the hourly run), the request becomes **Approved** and everything a normal approval does runs: the requester is told,
  routing to the type's default assignee or the queue, and the Tasks project. A final reviewer (or an owner) can also
  **Approve now**, or **Veto** with a reason (required) until the window closes: the request becomes **Vetoed**, the
  requester and the manager see the reason and are told, the requester revises and resubmits (back to the manager), and
  the veto is audited (`request_vetoed`; Approve now: `request_approved_now`). Nobody final-reviews their own request.
- **A final reviewer who approves:** when the person who approves a request is one of the final reviewers (owner,
  14 Dec 2026), it skips final review and is approved straight away (the approve event records
  `final_review_skipped: 'approver_is_final_reviewer'`), so it isn't in their own end-of-day email. A lead approving on
  a final reviewer's behalf still sends it to final review.
- **The daily email:** one per final reviewer, on working days with requests waiting, at the send hour: "3 marketing
  requests approved today: veto by 9:00 am tomorrow". Each request has its title, the requester (with photo), the
  manager who approved it, type, due date, a short summary, and **Open** and **Veto** links. Veto opens the request page
  with the veto dialog (sign-in first); nothing changes until it is confirmed there. Sent through `notify()` as
  action-needed (staging: the Outbox). Requests approved after the email are in the next working day's.
- **The window:** closes the next working day after that email at the close hour. Weekends roll forward (Monday to
  Friday; the portal has no holiday calendar).
- **Settings** (with the reviewers in Process): **time zone** (default **America/New_York**), **send hour** (default
  **5:00 pm**), **close hour** (default **9:00 am**). The Worker's cron runs hourly in UTC (`0 * * * *`,
  `src/lib/final-review.ts`); each run works out the local time with the time zone, so daylight saving time needs
  nothing.
- **Queue:** final reviewers see **Approvals → In final review** (with Approve now and Veto), and Home lists them.
- **Data** (migration `0012`, additive): the table's `CHECK` on `status` can't change without rebuilding the table, so
  the two new statuses are views: _in final review_ is stored as `pending_approval` + `final_review = 'review'`,
  _vetoed_ as `rejected` + `final_review = 'vetoed'` (`virtualStatus` / `storedStatus` / `statusSql` in `workflow.js`).
  Also `final_review_at`, `_by`, `_day`, `_closes_at`, `final_decided_by`, `_at`, `veto_reason`, and
  `final_review_digests` (one email per reviewer per day). Requests approved before it was switched on are unaffected.
- **Staging:** no cron; `POST /__staging/final-review` (CI key) `{ action: 'digest' }` sends the email as at the send
  hour, `{ action: 'close' }` closes every window. "Reset the demo" names Riley Director as the final reviewer, with one
  request in final review and one vetoed.

## Files already in the Asset Library

Owner's decision (10 Dec 2026): "If we have it in the library we already have it and just need to know they are
referencing it." When someone adds a reference file (on the brief or the request page):

- The browser works out the file's **SHA-256** and `POST /api/files/check` asks this portal's own requests **and the
  Asset Library**. **Matched by the file's contents, not its name**: the library compares the hash with the stored hash
  of every version of every asset; a renamed copy matches, a different file with the same name never does.
- The library is asked **as the person**, over the `ASSET_LIBRARY` service binding (production → `yondr-asset-library`,
  staging → `yondr-asset-library-staging`), the pattern Yondr Ops uses for roles: only the `yondr_session` cookie is
  forwarded (on staging also the test session), with `X-Yondr-Assets: 1` and this site's `Origin`, which the library
  accepts on `POST /api/library-match` only (`src/lib/library.ts`). No token, no secret. It answers only with assets
  that person may see; download links for unpublished assets never exist.
- **A match**: _We already have this in the Asset Library_, with the title and thumbnail (fetched as the person through
  `GET /api/library/thumb/:id`). The default button is **Use the library asset**: `POST /api/requests/:ref/library`
  asks the library again (the Worker stores what the library answers, never what the browser says) and stores a
  reference file with no copy here: `files.library_asset_id`, `library_url`, `library_restricted` (migration `0008`;
  additive). It shows on the brief and the request page as a link to the asset (_In the Asset Library_), with its
  purpose like any file; `GET /api/files/:id` sends you to the library. **Upload anyway** is there for an edited copy;
  **Don't add it** cancels.
- **Restricted**: the library has the file, but only on assets this person may not see (a draft, archived, expired
  rights). The message is generic: _We already have this file in the Asset Library. We'll use our copy._ The browser
  never learns which asset; **Use our copy** stores it by id only (_Asset Library file_), so colleagues working on the
  request who have access can open it.
- **The library can't be reached** (no binding, timeout, error): the check falls back to this portal's own requests,
  silently. Uploads never block.

## The marketing task framework

Owner, 28 Dec 2026: every request type has one owning marketing team (Product, Growth or Brand Marketing), a set of
steps, which team does each step, and a timeline set by the team's real workload. Shareable at **/process** (a standalone
page in the brand style of the education deck and the phone free schools brochure; signed in like everything else).

- **Who owns what** (owner, 30 Dec 2026): events are Brand Marketing's and sponsorships Product Marketing's (the brief's
  _What kind of event?_); social posts are Product Marketing's and social campaigns Growth Marketing's (_A post, or a
  campaign?_, a new first question); landing pages are Growth Marketing's (the request type _Landing page_, formerly
  _Website page or update_; the website itself is Brand's and isn't requested here). An owner that depends on the brief is
  an `ownerIf` rule (`ownerFor`); steps the owner does are team `O`. Each discipline keeps its own steps: Growth runs the
  channels (promotion, scheduling, follow-up), Brand designs and brands, Product writes the message and any talk.
- **Yondr Tasks projects** (owner, 31 Dec 2026): the link payload carries `type_owner`, the lead of the team that owns
  the request type (`ownerFor` and the team leads in People & routing). In Tasks they manage the project's settings and
  permissions and can make other marketing people admins; the steps are still assigned (an approved request is the
  go-ahead). Tasks reads reporting lines from `GET /api/team` as the person (its hand-offs rule).
- **Who's who** (`/team`, owner, 31 Dec 2026): opens on a reporting **map** (the whole company, or one sales vertical
  or Inside Team department): boxes joined by lines, each showing who approves that person's marketing requests (lime when
  it isn't their manager); clicking someone lights up their chain and their approver. Also the company by vertical and
  region (Sales) and by department (the Inside Team), with avatars and a search that finds people on the map; each person opens a sheet with their manager, direct reports
  and who approves their marketing requests. `GET /api/team` (`src/api/team.ts`, anyone signed in) works the approver
  out with `routeApprover`, the rule a new request follows, so the page can't disagree with what happens. Names, roles
  and regions come from the people directory first; vertical and department as decided or worked out (People &
  routing). Files: `public/team.html`, `public/js/team.js`, `public/css/team.css`.
- **The flows** (`public/js/shared/flows.js`, one source for the page, the brief, the plan and Yondr Tasks): per type the
  owner team, the steps (team, title, usual working days, marketing hours) and _only if_ conditions on real brief
  answers (e.g. `usage` includes Printed adds the print-portal steps; `creative_ready` = have skips design). A test checks
  every condition names a question the type really asks. The days and hours are a first version for the team to tune.
- **Printing** (owner, 30 Dec 2026): nothing is printed or ordered through the portal; marketing designs to the
  print specs, supplies the print-ready files and recommends a vendor for every printed piece (owner, 31 Dec 2026). **Most printing**: the requester orders it outside the portal. **Trade show and large presentation pieces**
  (booths, backdrops, banners, pull-ups, large signs): marketing is accountable, not responsible. The requester sends the
  files to the printer and shares their proof, and Brand approves the proof (`printProof` steps; the brief asks who will
  print it). **Merchandise**: marketing is accountable and responsible (Brand orders it, approves the proofs, ships it).
  The brief asks about printing only where it shapes the design; print quantities, shipping, print budgets and booth
  staffing are retired questions.
- **Teams** (People & routing → Process → _Marketing teams_; admins change, leads see): a lead per team (`team_leads`);
  a team's steps go to the people who report to the lead (the reporting lines in People: `users.manager_email`) and anyone
  added by hand (`team_members_P|G|B`); the lead oversees, is a member of each of the team's Tasks projects to take or hand
  off a step, and is assigned steps only when the team has nobody else; and the hours of focused work a marketer is counted for each day
  (`team_daily_hours`, default 6). Trade show kits are Brand's; Growth has no part in them.
- **Working days** (`public/js/shared/holidays.js`): Monday to Friday except the US federal holidays (as observed) and
  25 December to 1 January. Every working-day sum uses it: timelines, due-date suggestions, reminders and quiet days.
- **Timelines from the workload** (`public/js/shared/schedule.js`, pure): each step is booked into the free time of the
  person doing it (half a working day at a time, at least its usual days), after the hours they already have: the
  planned steps of open requests (`request_steps`, migration `0020`). Each team's steps on a request go to its member with
  the most free time over two weeks (ties alphabetical).
- **On the brief** (Timing step): `POST /api/timeline { type_id, answers }` → the usual working days for this brief and the
  earliest date the team can deliver now (a quick date chip) and a note when the requested date is sooner. **At approval** (`src/lib/plan.ts` `makePlan`, once per request): with no default owner, the owning team's
  freest person owns it; the plan is stored; if it ends after the requested date, the owner and the team's lead get
  `plan_tight` (an ask: emailed). The request page shows **The plan** (each step, who, when).
- **In Yondr Tasks**: the payload carries `steps` (with each marketing step's lead as `escalate_to`); Tasks makes one task
  per step instead of a template, chains them (each waits for the one before, so finishing one tells the next person:
  "your turn"), and tells the team lead when a step is 3 working days late. Requester and outside steps go to the owner,
  who chases them.
- **Alerts** (the email rule applies): the owner's new work, a date the team can't make and the requester's review are
  emailed; "your turn" and "late" are in the bell in Yondr Tasks. The page lists them per step (_Show alerts_).

## Yondr Tasks

Once a request is approved (by its approver, or automatically when its type needs no approval), it becomes a **project
in Yondr Tasks** (tasks.overyondrdev.com), the marketing team's task manager (`src/lib/tasks.ts`; Tasks' docs/SPEC.md
"Integrations").

- **What Tasks gets**: the title, a link back, the type (Tasks picks the workspace and the template per type in its
  Settings → Integrations, owners and admins), the brief as label/value lines (shown read-only there), the reference
  files as **links** (a file stays here behind its own permission check; an Asset Library reference stays a library
  link), the due date, the requester (follows it as a viewer), the approver (recorded) and the assignee. A later
  assignment (Assign, Start work, the type's default owner) is sent again and joins the same project.
- **How**: over the `TASKS` service binding (production `yondr-tasks`, staging `yondr-tasks-staging`) to Tasks' named
  entrypoint `RequestsLink`, which only a service binding can reach (never the internet). Creation is Worker to Worker,
  not the approver's session: the approver is usually the requester's manager, who has no place in the marketing
  workspace in Tasks, and a retry runs later from the cron or a page view, when nobody's session is at hand. No token or
  secret. **Never twice**: each request gets one random `link_id` (`tasks_links`, migration 0009) that Tasks stores
  with the project, so every retry and re-send answers with the same project.
- **If Tasks can't be reached** the approval still succeeds: the project is queued and retried after 1, 5, 15 and 60
  minutes, then hourly (the cron, and any view of the request), and marked failed after 24 tries (the page then tells
  a lead to set it up by hand). The request page says "Setting up the project in Yondr Tasks" meanwhile.
- **Progress on the request page** (the _Yondr Tasks_ card; `GET /api/requests/:ref/tasks`): status, % done, the next
  due date and **Open in Tasks**, read from Tasks **as the viewer** (only their `yondr_session` is forwarded). People
  who can't see the project in Tasks see the request's own status instead.
- **Ready to deliver**: when every task in the project is done, the request is marked _ready to deliver_ and its
  assignee is told (in the bell, action needed). It does not move by itself: delivery here needs the work (files
  or a link) and the requester's acceptance, which a finished task list doesn't carry, so the assignee confirms with
  **Send for review** or **Mark delivered** as usual. If the project reopens, the mark is cleared.
- **Delivered back to Tasks** (`pushTasksState`, migration 0013): when a request is accepted or marked delivered,
  cancelled, or reopened, its project hears it (`POST /link/requests/<link_id>/state` over the same binding). Tasks
  completes the Deliver task and shows _Delivered_ (open tasks are put to the project's admin, never closed), archives a
  cancelled request's project, and restores it on reopen. Sent right after the change; anything Tasks hasn't confirmed
  (`tasks_links.state_sent`) is sent again by every sweep (the twice-daily cron, the **hourly** run and page views),
  which also brought the requests delivered before this existed into step. Each confirmed change is a `tasks_state`
  event on the request. After delivery or cancellation the _Yondr Tasks_ card says **Delivered** or **Cancelled**, never
  the task count (**Open in Tasks** stays for people who can see the project there).
- Production: Tasks (`yondr-tasks`) must be deployed before this binding reaches production, or the deploy fails.

## The Yondr home (hub API)

The Yondr home on overyondrdev.com shows, in one place, what needs each person across the portals (handbook 02 "Hub
API", PLATFORM.md "Hub API"). This portal answers two read-only calls for it, in `src/lib/hub.ts`:

- `GET /api/hub/summary`: `{ portal, role, unread, counts, needs_you, mine }`. `needs_you` (at most 10) is Home's
  "waiting on me": approvals, final reviews, rounds ready for the requester's review, questions, and (leads and admins)
  media releases waiting to be checked. `mine` is the person's own open requests. Each item has the request's link and
  its stage on the home's flow (request, approval, tasks, review, library).
- `GET /api/hub/search?q=`: up to 8 requests the person may open whose reference or title matches (the same rule as the
  request page, `canView`).

Both are served **only** by the named entrypoint `Hub` (exported from `src/index.ts`): the Dev Portal Worker reaches it
over a service binding with `entrypoint: "Hub"`, forwarding the person's own `yondr_session` and nothing else. The
public host answers 404 on `/api/hub/*`. Nothing is written or marked read.

## Media releases

Owner, 11 Dec 2026: _"make it mandatory for the requestor to upload the correct media release before we can create any
video or photography assets."_ (Decided by the hub; the owner can adjust it.)

- **Which requests** (`MEDIA_RELEASE_RULES` and `mediaReleaseNeeded()` in `public/js/shared/catalog.js`, the one list):
  every _Video or animation_ and _Photography_ request (`needsMediaRelease: true` on the type); a _Case study_ with the
  _Video_ format or "No, we need a shoot"; _Event support_ with _Photography_; and, where it applies, the question **Will
  we film or photograph people for this?** (`new_media`, Yes / No) answered Yes: _Social media_, _Paid ads_ (new
  creative), _Webinar_ (recording), _Trade show_ (screen or video loop) and _Something else_. Add a rule there to cover
  more work.
- **On the brief** (end of the Details step; `public/js/lib/release-ui.js`): a _Media release_ section. Either
  **People appear: I'll add their signed releases** (tick the official form(s) that apply, each with a Download link;
  upload one or more signed releases, PDF or a photo of the page, up to 25 MB; tick _I confirm these are signed by
  everyone who appears (or their parent or guardian)_), or **No identifiable people or private locations** with a short
  reason (e.g. a product-only shot or a pure animation), which the approver and marketing see flagged. Drafts save
  without it; **submitting needs** at least one release plus the confirmation, or the "no people" choice (the Worker
  answers 422 with `errors.media_release`). Tips explain it in plain words, with no legal claims.
- **The check before work starts.** A marketing lead or admin, or the assignee (never on their own request), opens the
  releases and marks **Release verified** or **Needs a different release** with a note (`POST
/api/requests/:ref/release/check`); the note goes to the requester as an action-needed notification (`notify()`) and
  into the conversation. Until it's verified, nobody can **Start work**, **Send for review** or **Mark delivered**
  (`RELEASE_GATED` and `releaseBlocks()` in `workflow.js`, enforced in the Worker's `can()`; 409 `release_not_verified`),
  and the **Yondr Tasks project is held** (`tasks_links.state = 'held'`), then created as soon as it's verified. A
  release added later (someone else appears after all) clears the check: it needs a new look before delivery.
- **Status chip** (`RELEASE_STATES`): _Media release: needed_ · _uploaded – awaiting check_ · _verified_ · _needs a
  different release_ · _no identifiable people_, on the request page, in My requests, Following and the Work queue.
  `requests.release_state` is kept up to date by `src/lib/releases.ts` (`refreshRelease()`) after every change to the
  brief, the files, the confirmation or the check.
- **Privacy.** Signed releases hold personal data. They're stored apart from the brief's files (`media_releases`,
  R2 `releases/<request id>/`), never in the duplicate check, the Asset Library match or Yondr Tasks (Tasks gets only
  `media_release: 'verified'` and a brief line _Media release: Verified ✓_), and only the requester, the approver, the
  assignee and marketing leads and admins see or open them (`canSeeReleases()`); followers, project collaborators and
  the rest of the marketing team get a count only, and 404 for the file. Every upload, view, download, removal and
  check is recorded in `release_access`; removing a release deletes the stored file. Files are served `private,
no-store` in a sandbox.
- **The official forms** (People & routing → **Media release forms**, `/admin/releases`; also linked from Settings for
  admins): owners and admins add each form with a name, a file (PDF or Word), a "when to use it" note and an
  **Offered** switch (forms are never deleted, only switched off), stored privately in R2 (`release-templates/`) and
  downloadable by signed-in staff only (`/api/release-templates/:id`). Until one is offered, the brief says **Ask the
  Operations team for the current media release form**, with an **Ask the Operations team** button that notifies the
  **Operations contact for media releases** (a person or team address chosen there with the directory picker; settings
  key `release_ops_contact`; once a day per person). With no contact set, the text shows without a button, and admins
  see a setup prompt. The same page lists **open requests with photos or video** (their release state), including those started before the rule.
- **Requests already in flight** (migration `0011_media_releases.sql`): open video and photo requests (by the same
  rules) were marked _Media release: needed_ with a gentle prompt to the requester; `release_required` stays NULL for
  them, so nothing they're doing is blocked. Requests submitted from now on have `release_required = 1`.
- Staging's demo has one example per state (fictional sample forms and releases; the Operations contact is the
  fictional _Olive Operations_).

## How it's built

A single Cloudflare Worker (`yondr-marketing-requests`), no frameworks, no runtime dependencies.

| Path                                                               | What                                                                                                                  |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `scripts/build-static.mjs`, `src/lib/static.ts`                    | Bundles `public/` into the Worker and serves it after the sign-in check (no separate asset upload)                    |
| `src/index.ts`                                                     | Router, sign-in check on every request, CSRF guard, security headers, scheduled reminders                             |
| `src/lib/access.ts`, `src/lib/yondr-session.js`                    | Who is signed in: the Yondr Google session (and a legacy Access token), Yondr emails only                             |
| `src/api/requests.ts`                                              | Lists, home, drafts, the workflow actions (submit, approve, assign, deliver, accept…) and routing                     |
| `src/api/conversation.ts`                                          | Comments, questions (blocking or not), answers, internal notes                                                        |
| `src/api/files.ts`                                                 | Uploads to and downloads from R2, with permission checks; the duplicate check; Asset Library references               |
| `src/lib/library.ts`, `public/js/lib/library.js`                   | "Already in the Asset Library": asks the library as the person; the choice dialog                                     |
| `src/api/reports.ts`                                               | Report figures and CSV export                                                                                         |
| `src/api/admin.ts`, `src/api/me.ts`                                | People, roles, routing per type; profile, directory                                                                   |
| `src/lib/notify.ts`                                                | In-app notifications, email (Resend) and Slack                                                                        |
| `src/lib/email-queue.ts`, `public/js/shared/alerts.js`             | Emails: which kinds are emailed, the email queue and summaries, the daily summary (README "Emails")                   |
| `src/cron.ts`                                                      | Reminders (weekdays, twice a day)                                                                                     |
| `src/lib/final-review.ts`, `public/js/shared/final-review.js`      | Final review: the hourly run (close windows, the daily email) and the window maths (time zones, DST)                  |
| `public/js/shared/catalog.js`                                      | **The request catalog**: categories, types, questions, validation, brief score. Shared by browser and Worker          |
| `public/js/shared/workflow.js`                                     | Statuses, stages, actions and who may take them. Shared by browser and Worker                                         |
| `public/js/app.js`, `public/js/views/*`                            | The app shell and screens (home, new request, request page, lists, queue, reports, admin, settings, help)             |
| `public/js/lib/brief-ui.js`                                        | The tracker, the request card (Home) and the readable brief (summary and request page)                                |
| `src/api/assist.ts`                                                | "Describe it in your own words": Workers AI suggestions, grounded and checked; the no-AI fallback                     |
| `src/api/projects.ts`, `public/js/lib/work.js`                     | Projects (list, page, create, edit, members) and "Your work" (`GET /api/work`)                                        |
| `src/lib/profile.ts`, `public/js/lib/profile-ui.js`                | The requester profile (directory first) and its snapshot at submit; the profile form and confirm card                 |
| `public/css/*`                                                     | Design system (`base.css`) and screen styles; Yondr Brand Guidelines v1.0                                             |
| `public/css/yondr-ui.css`, `public/js/lib/yondr-{shell,avatar}.js` | The Yondr UI kit (unchanged copies of overyondr-website-v1 `scripts/shared/`; CI compares): see "Look and navigation" |
| `migrations/`                                                      | D1 schema (`yondr-marketing-requests-db`)                                                                             |
| `test/`                                                            | Vitest in the Workers runtime: catalog and workflow rules, the API end to end, the sign-in check                      |
| `e2e/`                                                             | Playwright end-to-end tests against the staging twin (`npm run e2e:staging`)                                          |
| `src/lib/staging.ts`, `src/lib/test-people.js`                     | The staging twin: test sign-in, reset, Outbox, ribbon; the fictional test people                                      |

Data: D1 `yondr-marketing-requests-db` (requests, comments, files, events, notifications, users, type settings);
files in the private R2 bucket `yondr-marketing-requests-files`.

**Look and navigation** (owner, 12 Dec 2026; overyondr-website-v1 handbook 13 "UI kit"). The warm **A** look of every
portal: page `#FCFDF8`, title areas on the band colour, white cards with hairlines, soft type with two weights. The
light, collapsible sidebar is the kit's (`YondrShell.mount` in `public/js/app.js`): Search (`/`), **New request**, Home,
My requests, Projects, Approvals (approvers and final reviewers; count), Your work (count); _Marketing team_: Work queue
(count), Reports, People & routing and Media release forms (leads and admins); Help; at the foot Tour (puts "How it
works" back on Home), Notifications (count) and your picture, which opens **Your profile** (who you are, Email settings, your details, and links to Settings, Help and Sign out). Collapse it
to a 64 px rail with the button or `[` (remembered per person; it starts collapsed below 1024 px); on phones it is a
drawer from the menu button, and the phone bar also has Your work and the bell. The sidebar only hides: the Worker
checks every permission. Dark mode is off for now (`data-theme="light"` on `<html>`) until the screens' own CSS uses
the kit's `light-dark()` tokens. `public/css/yondr-ui.css`, `public/js/lib/yondr-shell.js` and
`public/js/lib/yondr-avatar.js`, with the portal icon map `public/js/lib/yondr-icons.js` and `public/css/yondr-icons.css`,
are unchanged copies of overyondr-website-v1 `scripts/shared/` (CI compares them; Prettier leaves them alone): change
them there first. The sidebar header shows the Requests tile (the brief; `toolIcon`, handbook 13 "Portal icons").

**Brand type** (owner, 11 Dec 2026; overyondr-website-v1 handbook 13 "Brand type"). The app is set in Exposure and
Milling from 205TF, soft (UI kit): page titles Exposure [-20], everything else Milling Triplex 1mm, regular, with 600
only for small counts, initials and emphasis.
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
with requests). `test/shared.test.ts` checks the catalog is well formed. A type is:

```js
{
  id: 'flyer_pack',               // stable: stored with requests
  category: 'design',             // one of CATEGORIES
  name: 'Flyer pack',
  icon: 'page',                   // a name from ICONS in public/js/lib/ui.js
  requiresApproval: true,         // leads can override per type in People & routing
  summary: 'One line people recognise it by.',
  keywords: ['flyer', 'handout'], // words people type on Home (also add everyday synonyms to SYNONYMS)
  deliverables: 'What they get.',
  fields: [                       // its own questions, asked in the Details step
    { id: 'piece', label: 'What piece?', type: 'cards', required: true, options: [{ value: 'a5', label: 'A5 flyer' }, …] },
    { id: 'qty', label: 'How many?', type: 'number', showIf: { field: 'piece', equals: 'a5' }, weight: 1 },
  ],
  // optional: titleExample, departments: ['Sales'], verticals: ['Schools (K-12)'] (see typesFor())
}
```

To put a type on Home, add its id to `FEATURED`. A question can be moved to another step with `step` (`FLOW_STEPS` ids),
and can show `examples: { good, avoid }` (clearly generic; never invented facts or figures). **Departments and verticals
later:** tag types with `departments` / `verticals` and filter with `typesFor({ department, vertical })` (untagged types
are for everyone); Home already lists `typesFor({})`, so a per-department home is a one-line change.

**Changing the database:** add a new numbered file in `migrations/` (never edit an applied one) and run
`npm run migrate:local`. Deploys apply new migrations before the new code goes live.

## Staging and end-to-end tests

**https://staging-requests.overyondrdev.com** is the staging twin: Worker `yondr-marketing-requests-staging`, its own D1
`yondr-marketing-requests-staging` and R2 `yondr-marketing-requests-staging-files`, fictional people and requests only
(`src/lib/test-people.js`). Same code and the same Yondr sign-in as the live portal, plus (only when `STAGING = "1"`,
which only the `staging` environment in `wrangler.jsonc` sets; `src/lib/staging.ts`):

- a red **STAGING · test data** ribbon on every page;
- **the feedback tool's staging twin**: pages load `https://staging-feedback.overyondrdev.com/widget.js` instead of the
  live widget (rewritten in `withRibbon`; the CSP allows that host instead of the live one, `secure()` in
  `src/lib/http.ts`), so feedback tried on staging never lands in live feedback. Pages are sent with
  `Cache-Control: … no-transform`, so Cloudflare doesn't add the zone's Web Analytics beacon, which the CSP would block;
- **no email**: every email is kept in the **Outbox** (`/__staging/outbox`) instead; no Slack, no reminders (the only
  cron is the 5-minute email queue, into the Outbox; see _Emails_);
- a **test sign-in** for the fictional people, used by the end-to-end tests and by owners trying other roles
  (**Staging tools**, `/__staging/`);
- **reset**: `POST /__staging/reset` empties staging and recreates the test people;
- **Yondr Tasks' twin** (staging has one database for the demo and the end-to-end tests): a CI reset with no body
  (the tests) marks the database as the tests', and every call to Tasks' twin then carries `X-Staging-Scope: e2e`, so
  their projects land in Tasks' tests' database, never its demo. `{ demo: true }` (`npm run seed:staging`) and **Reset
  the demo** mark it as the demo again; after seeding, the link ids we have go to Tasks' twin
  (`POST /__staging/tasks-sync`, CI key; `syncTasksDemo` in `src/lib/tasks.ts`), which drops the projects of earlier
  seeds, so its demo keeps one project per request. The tests' reset does the same in the e2e scope (with no link ids:
  our database is empty), so Tasks' tests' database never piles up earlier runs' projects. Production sends neither;
- **the owner's role bar and walkthrough** (`src/lib/staging-roles.ts`): signed in with their own Yondr account, an
  owner (`OWNER_EMAILS` on the staging Worker) sees a bar at the very top of every page with **Requester · Approver ·
  Worker**, "You're viewing as …", **Back to me** and **Walkthrough**. One click switches the whole app to Sam Requester,
  Morgan Manager or Dana Designer (marketing, who gets assigned the work) with the same 2-hour test session as _Try it
  as someone else_, keeping the owner's own session; the page reloads on the same request or project if that person
  may see it, otherwise their Home. When the 2 hours run out, the owner is back to themselves.
  **`/__staging/flows`** lists each role's flow as numbered steps that switch role and open the right screen with the
  demo data, and **Reset the demo** empties staging and recreates the sample data inside the Worker, through the API
  (`src/lib/demo-seed.js`, the same data as `npm run seed:staging`; under a minute). It all exists only when
  `STAGING = "1"`: the bar's script is served by the staging Worker at `/__staging/rolebar.js` and added to pages only by
  the staging ribbon; production answers 404 for every `/__staging/` path (`test/staging.test.ts`), and
  `npm run check:staging` fails if `public/` ever mentions it or the staging guards go. The end-to-end tests stand in for
  a real owner with a CI-key-only cookie (`POST /__staging/test-login` `{ as_owner: true }`), never a real account;
- **final review** (CI key): `POST /__staging/final-review` `{ action: 'digest' | 'close' }` (see _Final review_);
- **emails** (CI key): `POST /__staging/emails` `{ action: 'flush' | 'summary' }` (see _Emails_);
- **age** (CI key): `POST /__staging/age` `{ ref, days, due_date? }` moves a request's history back, so the sample data
  and tests can show a quiet or overdue request.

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

## Tour

The portal's tutorial (owner, 13 Dec 2026; handbook 13 "Tours"): the UI kit's `public/js/lib/yondr-tour.js` and `public/css/yondr-tour.css` (unchanged copies, CI compares), replacing the "How it works" toggle (`users.tour_done_at` stays, unused; the welcome card for people with no requests yet is content and stays). Shown **once, on a person's first visit**, tracked by login in D1 (`tour_progress`, migration 0015; `GET`/`POST /api/tour`, `src/api/tour.ts`); Skip and Escape count as seen; **Tour** in the sidebar and **Replay the tour** in Settings replay it. Steps: `TOUR_STEPS` in `public/js/app.js`, by role. The staging Walkthrough (the owner's role-by-role demo) is a test tool and stays.

| #   | Who            | Title                | Text                                                                  |
| --- | -------------- | -------------------- | --------------------------------------------------------------------- |
| 1   | everyone       | Start a request      | Tell us what you need in a few short questions, about 3–5 minutes.    |
| 2   | everyone       | Track it here        | My requests shows where each one stands and who is on it.             |
| 3   | requesters     | Reviews and delivery | Questions, reviews and finished work that need you land in Your work. |
| 4   | approvers      | Approve requests     | Requests from your team wait here. Approve or decline in one click.   |
| 5   | marketing team | Pick up new work     | New requests land in the Work queue. Assign them, or take one.        |
| 6   | leads, admins  | People and routing   | Choose who handles each request type, and who approves.               |

A new feature: a step with `since: TOUR_VERSION + 1` and a bumped `TOUR_VERSION` (people who saw the tour get a mini
tour of only the new steps, once); `major: false` keeps it out of the full tour (put its text in Help). Staging resets
empty `tour_progress`, so test people start fresh; the tour's end-to-end spec covers the first visit, Skip, replay, the
mini tour after a version bump, a role step and the phone bottom card; other specs switch it off
(`localStorage['yondr-tour.off'] = '1'`).
