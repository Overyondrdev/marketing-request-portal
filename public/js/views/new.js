// New request: pick what you need, then a five-step brief that asks only the questions that matter for that kind of
// work. Drafts autosave as you type. Routes: /new (picker, ?q= ?category= ?duplicate=), /new/:type (start a draft, ?title=),
// /requests/:ref/edit (continue a draft, or edit a request that hasn't started yet).

import { api, upload, MAX_UPLOAD, ApiError, sha256Of } from '../lib/api.js';
import { store, loadPeople, loadSettings, skipsMyApproval, canApprove } from '../lib/store.js';
import { routeApprover } from '../shared/workflow.js';
import {
  html,
  icon,
  plural,
  dialog,
  confirmDialog,
  toast,
  fmtDate,
  setTitle,
  empty,
  spinner,
  avatar,
  nameOf,
  bytes,
  ago,
  todayYmd,
} from '../lib/ui.js';
import {
  CATEGORIES,
  TYPES,
  TYPE_BY_ID,
  BASE_FIELDS,
  PRIORITIES,
  fieldError,
  briefScore,
  searchTypes,
  suggestTypes,
  formatAnswer,
  FLOW_STEPS,
  stepOf,
  estimateSeconds,
  addBusinessDays,
  askedFields,
  audiencesFor,
  FILE_PURPOSES,
  migrateBrief,
  regionsFor,
  tipsFor,
  readQuantity,
  QTY_UNKNOWN,
  mediaReleaseNeeded,
} from '../shared/catalog.js';
import { releaseStateOf } from '../shared/workflow.js';
import { stepsFor } from '../shared/flows.js';
import { releaseSection, releaseChip, loadReleaseForms } from '../lib/release-ui.js';
import { briefDoc } from '../lib/brief-ui.js';
import { checkFile, hasLibraryMatch, libraryChoice, useLibraryAsset } from '../lib/library.js';
import {
  profileFieldsHtml,
  readProfileFields,
  saveProfileFields,
  wireProfileFields,
  managerSuggestHtml,
  wireManagerSuggest,
  wireVerticalSuggest,
} from '../lib/profile-ui.js';
import { trackerHtml } from '../lib/brief-ui.js';

// The steps of the brief come from the catalog (FLOW_STEPS); questions say which step asks them (stepOf).
const STEPS = FLOW_STEPS;
const SI = Object.fromEntries(STEPS.map((st, i) => [st.id, i]));
const TOP_STEP = {
  title: SI.goal,
  due_date: SI.timing,
  approver_email: SI.timing,
  priority: SI.timing,
  department: SI.timing,
  watchers: SI.timing,
  references: SI.references,
  media_release: SI.details,
};
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export default async function newRequest(main, ctx) {
  const { params, query } = ctx;
  if (params.ref && params.submitted) return submitted(main, ctx, params.ref);
  if (params.ref) return wizard(main, ctx, params.ref);
  if (params.type) {
    if (!TYPE_BY_ID[params.type]) {
      toast('We don’t know that kind of request. Pick one below.', { error: true });
      return ctx.navigate('/new', { replace: true });
    }
    main.innerHTML = String(spinner());
    try {
      // ?title= pre-fills the draft's name (the Asset Library's "Can't find it?" links use it).
      const title = String(query.title || '')
        .trim()
        .slice(0, 160);
      // ?project= starts the draft in that project, with its shared context (goal, audience, date) prefilled.
      const project = /^PJ-\d+$/i.test(query.project || '') ? query.project.toUpperCase() : undefined;
      const d = await api.post('/api/requests', { type_id: params.type, ...(title ? { title } : {}), ...(project ? { project } : {}) });
      return ctx.navigate(`/requests/${d.request.ref}/edit`, { replace: true });
    } catch (e) {
      toast(e.message, { error: true });
      return ctx.navigate('/new', { replace: true });
    }
  }
  if (query.duplicate) {
    main.innerHTML = String(spinner());
    try {
      const d = await api.post('/api/requests', { duplicate_of: query.duplicate });
      toast(`Copied ${query.duplicate}. Check the dates and details, then submit.`);
      return ctx.navigate(`/requests/${d.request.ref}/edit`, { replace: true });
    } catch (e) {
      toast(e.message, { error: true });
      return ctx.navigate('/new', { replace: true });
    }
  }
  return picker(main, ctx);
}

// =================================================================== picker
async function picker(main, ctx) {
  setTitle('New request');
  main.innerHTML = String(spinner());
  const [settings, drafts] = await Promise.all([
    loadSettings(),
    api
      .get('/api/requests?scope=mine&status=draft&sort=updated')
      .then((d) => d.items)
      .catch(() => []),
  ]);
  const enabled = TYPES.filter((t) => settings[t.id]?.enabled !== false);
  const state = { q: ctx.query.q || '', cat: CATEGORIES.some((c) => c.id === ctx.query.category) ? ctx.query.category : '' };
  // Adding a request to a project (from its page or "Your work"): every type card starts the draft in it.
  const projectRef = /^PJ-\d+$/i.test(ctx.query.project || '') ? ctx.query.project.toUpperCase() : '';
  const project = projectRef
    ? await api
        .get(`/api/projects/${projectRef}`)
        .then((d) => d.project)
        .catch(() => null)
    : null;
  const pq = project ? `?project=${project.ref}` : '';

  main.innerHTML = String(
    html`<div class="page picker">
      <header class="picker-head rise">
        <p class="eyebrow">New request</p>
        ${project ? html`<p class="project-banner">${icon('board', 16)}Adding to <a href="/projects/${project.ref}" data-link>${project.name}</a></p>` : ''}
        <h1>What do you need?</h1>
        <p class="lede">
          Pick the closest match. We’ll ask only the questions that matter for it, so marketing can start without chasing you.
        </p>
        <form class="picker-search" role="search" data-psearch>
          <label class="visually-hidden" for="pq">Search kinds of work</label>
          ${icon('search', 22)}
          <input
            id="pq"
            type="search"
            autocomplete="off"
            placeholder="Try “trade show booth”, “sales deck” or “LinkedIn ads”"
            value="${state.q}"
          />
        </form>
        <div class="chips cat-chips" role="group" aria-label="Filter by category" data-cats></div>
      </header>
      ${
        drafts.length
          ? html`<section class="card drafts rise" aria-labelledby="drafts-h">
              <div class="card-head">
                <h2 id="drafts-h">Continue a draft</h2>
                <span class="tiny muted">${drafts.length} saved</span>
              </div>
              <ul class="draft-list" data-drafts>
                ${drafts.map(
                  (d) =>
                    html`<li>
                      <a href="/requests/${d.ref}/edit" data-link class="draft-link"
                        ><span class="type-ico sm">${icon(TYPE_BY_ID[d.type_id]?.icon, 18)}</span>
                        <span class="draft-txt"
                          ><strong>${d.title || 'Untitled request'}</strong
                          ><span class="tiny muted">${d.type_name} · edited ${ago(d.updated_at)}</span></span
                        >
                        ${icon('arrowRight', 18)}</a
                      >
                    </li>`,
                )}
              </ul>
            </section>`
          : ''
      }
      <div data-results aria-live="polite"></div>
    </div>`,
  );

  const resultsEl = main.querySelector('[data-results]');
  const catsEl = main.querySelector('[data-cats]');
  const input = main.querySelector('#pq');

  function card(t, i) {
    const s = settings[t.id] || {};
    const approval = s.requiresApproval ?? t.requiresApproval;
    return html`<a class="type-card rise" style="--i:${Math.min(i, 10)}" href="/new/${t.id}${pq}" data-link>
      <span class="type-ico">${icon(t.icon, 22)}</span>
      <span class="type-body"
        ><strong>${t.name}</strong><span class="type-sum">${t.summary}</span>
        <span class="type-meta"
          ><span>${icon(approval ? 'checkCircle' : 'zap', 14)}${approval ? 'Manager approval' : 'No approval needed'}</span></span
        ></span
      >
    </a>`;
  }
  function renderCats() {
    const chip = (id, label) =>
      html`<button type="button" class="chip" aria-pressed="${state.cat === id}" data-cat="${id}">${label}</button>`;
    catsEl.innerHTML = String(
      html`${chip('', 'Everything')}${CATEGORIES.filter((c) => enabled.some((t) => t.category === c.id)).map((c) => chip(c.id, c.name))}`,
    );
  }
  function renderResults() {
    const pool = state.cat ? enabled.filter((t) => t.category === state.cat) : enabled;
    if (state.q.trim()) {
      // Exact keyword matches first; otherwise the forgiving intent search ("flyer for back to school night").
      let found = searchTypes(state.q, pool);
      if (!found.length) found = suggestTypes(state.q, pool, 6);
      resultsEl.innerHTML = String(
        found.length
          ? html`<p class="small muted result-count">${found.length} match${found.length === 1 ? '' : 'es'}</p>
              <div class="type-grid">${found.map(card)}</div>`
          : html`<div class="card">
              ${empty('No exact match', 'Describe it in “Something else” and marketing will route it.', { art: 'sparkle', action: html`<a class="btn primary" href="/new/other${pq}" data-link>Start “Something else”</a>` })}
            </div>`,
      );
      return;
    }
    const cats = CATEGORIES.filter((c) => (!state.cat || c.id === state.cat) && pool.some((t) => t.category === c.id));
    let i = 0;
    resultsEl.innerHTML = String(
      html`${cats.map(
        (c) =>
          html`<section class="cat-section" aria-labelledby="cat-${c.id}">
            <div class="cat-head">
              <span class="cat-ico">${icon(c.icon, 18)}</span>
              <div>
                <h2 id="cat-${c.id}">${c.name}</h2>
                <p class="small muted">${c.blurb}</p>
              </div>
            </div>
            <div class="type-grid">${pool.filter((t) => t.category === c.id).map((t) => card(t, i++))}</div>
          </section>`,
      )}`,
    );
  }
  renderCats();
  renderResults();
  if (!matchMedia('(max-width: 640px)').matches || state.q) input.focus();

  const sync = () => {
    const u = new URL(location.href);
    state.q ? u.searchParams.set('q', state.q) : u.searchParams.delete('q');
    state.cat ? u.searchParams.set('category', state.cat) : u.searchParams.delete('category');
    history.replaceState(history.state, '', u.pathname + u.search);
  };
  input.addEventListener('input', () => {
    state.q = input.value;
    renderResults();
    sync();
  });
  main.querySelector('[data-psearch]').addEventListener('submit', (e) => {
    e.preventDefault();
    const first = resultsEl.querySelector('.type-card');
    if (first) ctx.navigate(first.getAttribute('href'));
  });
  catsEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat]');
    if (!b) return;
    state.cat = b.dataset.cat;
    renderCats();
    renderResults();
    sync();
  });
}

// =================================================================== wizard
async function wizard(main, ctx, ref) {
  main.innerHTML = String(spinner());
  const [payload, settingsMap, people, myProjects] = await Promise.all([
    api.get(`/api/requests/${encodeURIComponent(ref)}`),
    loadSettings(),
    loadPeople().catch(() => []),
    api
      .get('/api/projects?scope=mine')
      .then((d) => d.items)
      .catch(() => []),
  ]);
  const r = payload.request;
  if (!payload.me.can_edit) {
    toast('This request can’t be edited now. Add a comment on it instead.');
    return ctx.navigate(`/requests/${r.ref}`, { replace: true });
  }
  const type = TYPE_BY_ID[r.type_id];
  if (!type) throw new Error('This request’s type no longer exists.');
  const me = store.me;
  const settings = settingsMap[type.id] || { enabled: true, requiresApproval: type.requiresApproval };
  const isDraft = r.status === 'draft';
  const needsApproval = settings.requiresApproval && !skipsMyApproval();
  // Only people set up as approvers (or marketing leads and admins) can approve; the Worker enforces it. If the
  // directory didn't load, leave the check to the Worker.
  const approverNotAllowed = (email) => {
    if (!people.length || !EMAIL_RE.test(email || '') || email === r.approver_email) return false;
    return !canApprove(people.find((p) => p.email === email));
  };
  const NOT_APPROVER =
    'They aren’t set up to approve requests. Choose someone marked as an approver (usually your manager), or ask a marketing lead to mark them as one.';
  const today = todayYmd();
  const usual = (store.usual || {})[type.id] || null;
  const names = { ...Object.fromEntries(people.map((p) => [p.email, p.name])), ...payload.names };
  /** The requester's direct manager (profile: directory first), when they may approve. They approve the request. */
  function managerApprover() {
    const m = store.profile?.manager_email?.value || me.manager_email || '';
    return m && m !== me.email && canApprove(people.find((p) => p.email === m)) ? m : '';
  }
  /**
   * Approver by vertical (Process; workflow.js routeApprover): when this request's vertical has a named approver (and
   * it isn't me), they approve it instead of my manager. The vertical comes from the brief's audiences, else my profile.
   * The Worker decides again when the request is submitted.
   */
  function byVertical() {
    if (!needsApproval) return null;
    const x = routeApprover({
      requester: me.email,
      manager: store.profile?.manager_email?.value || me.manager_email || '',
      brief: s.brief,
      profileVertical: store.profile?.vertical?.value || me.vertical || '',
      process: store.process,
    });
    return x.rule === 'vertical' ? x : null;
  }
  /** Who will be asked to approve: the vertical's approver, or the approver on the brief (usually my manager). */
  const approverShown = () => byVertical()?.approver || s.approver;

  const s = {
    step: 0,
    // A link may suggest a title (e.g. the Asset Library's "Can't find it?" → /new/<type>?title=…); a saved title wins.
    title: r.title || (new URLSearchParams(location.search).get('title') || '').trim().slice(0, 120),
    brief: { ...(r.brief || {}) },
    due_date: r.due_date || '',
    priority: r.priority || 'normal',
    department: r.department || store.profile?.department?.value || me.department || '',
    approver: r.approver_email || managerApprover() || '',
    files: payload.files.filter((f) => f.kind === 'reference'),
    watchers: payload.watchers || [],
    errors: {},
    reached: 0,
    editing: null,
    project: payload.request.project_ref || '',
    projects: [...myProjects],
    newProject: false,
    allAudiences: false,
    assist: null, // { ai, title, suggestions: [{ field, value, state }] }
    assisted: '',
    activeMs: 0,
    linkRows: {},
    uploads: [],
    saveState: 'idle',
    savedAt: null,
    saveError: '',
    dirty: false,
  };

  // Older drafts and requests: answers to questions that moved (graphic design's content and examples) go to where
  // they're asked now, and file types no longer offered are dropped (catalog migrateBrief). Saved with the draft.
  const migrated = migrateBrief(type, s.brief);
  if (migrated.changed) {
    s.brief = migrated.brief;
    if (isDraft) s.dirty = true;
  }
  // "Which regions…": pre-selected once from the requester's region when we know it (nothing when we don't). The
  // `_defaults` marker (dropped at submit, like any non-question key) keeps a cleared choice cleared.
  const myRegions = regionsFor(store.profile?.region?.value || '', store.profile?.territory || '');
  if (isDraft && !(s.brief._defaults || []).includes('region') && s.brief.region === undefined && myRegions.length) {
    s.brief.region = myRegions;
    s.brief._defaults = [...(s.brief._defaults || []), 'region'];
    s.regionDefaulted = true;
    s.dirty = true;
  } else s.regionDefaulted = (s.brief._defaults || []).includes('region') && Array.isArray(s.brief.region);
  // The "Your details" box on the goal step: open the first time (to confirm), a one-line summary after that.
  s.pcOpen = !!store.profile?.needs_confirm;
  s.mgrOpen = false;
  s.vOpen = false;
  const typeIds = new Set(type.fields.map((f) => f.id));
  const allFields = [...BASE_FIELDS, ...type.fields];
  const deps = new Set(allFields.filter((f) => f.showIf).map((f) => f.showIf.field));
  const fieldStep = (id) => {
    if (id in TOP_STEP) return TOP_STEP[id];
    if (id.startsWith('file-')) return SI.references;
    const f = allFields.find((x) => x.id === id);
    return f ? SI[stepOf(f)] : SI.goal;
  };
  /** The questions shown now in a step (retired questions and the old "Describe it" text are never asked). */
  const stepQs = (i) => askedFields(type, s.brief).filter((f) => SI[stepOf(f)] === i);

  // Media release (README "Media releases"): needed or not follows the answers as they're typed; the files, the
  // confirmation and the check come from the Worker (payload.release). Drafts save without it; submitting needs it.
  let relServer = payload.release || {};
  let relForms = 0;
  loadReleaseForms().then((f) => {
    relForms = f.templates.filter((t) => t.active).length;
    paintTips();
  });
  const relLocal = () => {
    const need = mediaReleaseNeeded(type, s.brief);
    const state = releaseStateOf({
      needed: need.needed,
      none: !!relServer.none,
      files: relServer.count || 0,
      confirmed: !!relServer.confirmed_at,
      review: relServer.review?.decision || null,
    });
    return { ...relServer, needed: need.needed, why: need.why, state, can_edit: relServer.can_edit !== false };
  };
  const relUi = releaseSection({
    ref: r.ref,
    get: () => ({ release: relLocal() }),
    set: (d) => {
      relServer = d.release || {};
      if (s.errors.media_release && !relUi.problem()) delete s.errors.media_release;
      paintRelease();
      renderSteps();
      paintTips();
    },
    names: () => names,
    me: () => store.me,
    rerender: () => paintRelease(),
    // Save the brief first, so the Worker knows this work needs a release.
    before: async () => {
      if (isDraft && (s.dirty || timer)) await queueSave();
    },
  });
  function paintRelease() {
    const el = form.querySelector('#media-release');
    const html2 = String(relUi.render({ error: s.errors.media_release || '' }));
    if (!el) {
      if (html2 && (s.step === SI.details || s.editing === SI.details)) rerenderKeepFocus();
      return;
    }
    const a = document.activeElement;
    const id = a && el.contains(a) ? a.id || (a.dataset.relTemplate ? `[data-rel-template="${a.dataset.relTemplate}"]` : '') : '';
    const mode = a && a.matches?.('[data-rel-mode]') ? a.value : '';
    el.outerHTML = html2 || '';
    const back = mode
      ? form.querySelector(`[data-rel-mode][value="${mode}"]`)
      : id
        ? form.querySelector(id.startsWith('[') ? id : `#${CSS.escape(id)}`)
        : null;
    back?.focus({ preventScroll: true });
  }
  const releaseProblem = () => relUi.problem();

  setTitle(isDraft ? `New ${type.name.toLowerCase()}` : `Edit ${r.ref}`);
  main.innerHTML = String(
    html`<div class="page wiz-page">
      <header class="wiz-head">
        <div class="wiz-crumbs small">
          <a href="${isDraft ? '/new' : `/requests/${r.ref}`}" data-link
            >${icon('arrowLeft', 16)}${isDraft ? 'All request types' : `Back to ${r.ref}`}</a
          >
          <span class="save-state" data-save aria-live="polite"></span>
        </div>
        <div class="wiz-title">
          <span class="type-ico lg">${icon(type.icon, 26)}</span>
          <div>
            <p class="eyebrow">${isDraft ? 'New request' : `Editing ${r.ref}`} · ${CATEGORIES.find((c) => c.id === type.category)?.name}</p>
            <h1>${type.name}</h1>
          </div>
        </div>
        ${
          !isDraft
            ? html`<div class="wiz-banner ${r.status === 'rejected' ? 'bad' : ''}">
                ${icon(r.status === 'rejected' ? 'alert' : 'info', 20)}
                <p>
                  ${
                    r.status === 'rejected'
                      ? 'This request wasn’t approved. Update it using the approver’s note, then resubmit.'
                      : r.status === 'needs_info'
                        ? 'Marketing asked a question. Update the brief here, and answer them on the request page.'
                        : 'This request is already submitted. Changes are saved when you press “Save changes”, and everyone involved can see them.'
                  }
                </p>
              </div>`
            : ''
        }
      </header>
      <!-- Sticky while you scroll (flow.css .wiz-sticky): jump between steps without scrolling back up. -->
      <div class="wiz-sticky" data-sticky>
        <div class="flow-progress" data-progress></div>
        <nav aria-label="Steps"><ol class="steps" data-steps></ol></nav>
      </div>
      <div class="wiz-meta" data-side></div>
      <div class="wiz">
        <form class="wiz-main card" data-form novalidate>
          <div data-stepbody></div>
          <div class="wiz-foot" data-foot></div>
        </form>
      </div>
    </div>`,
  );

  const form = main.querySelector('[data-form]');
  // A hairline under the step bar once it is stuck to the top.
  const sticky = main.querySelector('[data-sticky]');
  const onScroll = () =>
    sticky?.classList.toggle('stuck', sticky.getBoundingClientRect().top <= parseFloat(getComputedStyle(sticky).top) + 1);
  window.addEventListener('scroll', onScroll, { passive: true });
  wireProfileFields(form);
  wireManagerSuggest(form, (open, focus) => {
    s.mgrOpen = open;
    rerenderKeepFocus();
    if (focus) form.querySelector(focus)?.focus();
  });
  wireVerticalSuggest(form, (open, focus) => {
    s.vOpen = open;
    rerenderKeepFocus();
    if (focus) form.querySelector(focus)?.focus();
  });
  const body = main.querySelector('[data-stepbody]');
  const side = main.querySelector('[data-side]');

  // ----------------------------------------------------------------- derived
  const approverValid = () => !s.approver || (EMAIL_RE.test(s.approver) && s.approver !== me.email && !approverNotAllowed(s.approver));
  const linkFieldIds = () => allFields.filter((f) => f.type === 'links').map((f) => f.id);
  function cleanBriefForSave() {
    const out = {};
    for (const [k, v] of Object.entries(s.brief)) {
      if (v === undefined || v === '') continue;
      out[k] = Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x.trim() : x)).filter((x) => x !== '') : v;
      if (Array.isArray(out[k]) && !out[k].length) delete out[k];
    }
    return out;
  }
  const score = () => briefScore(type, s.brief, { refs: s.files.length, title: s.title, dueDate: s.due_date });

  function stepErrors(i) {
    const e = {};
    if (i === SI.goal && s.title.trim().length < 3) e.title = 'Give the request a short name.';
    for (const f of stepQs(i)) {
      const m = fieldError(f, s.brief[f.id]);
      if (m) e[f.id] = m;
    }
    if (i === SI.references) for (const f of s.files) if (filePurposeError(f)) e[`file-${f.id}`] = filePurposeError(f);
    if (i === SI.timing) {
      if (!s.due_date) e.due_date = 'When do you need it?';
      else if (s.due_date < today) e.due_date = 'That date is in the past.';
      if (byVertical()) {
        // The vertical's approver approves: nothing to choose.
      } else if (needsApproval && !s.approver) e.approver_email = 'Who is your direct manager? They approve your requests.';
      else if (s.approver && !EMAIL_RE.test(s.approver)) e.approver_email = 'Enter a full email address.';
      else if (s.approver === me.email) e.approver_email = 'Someone else needs to approve your request.';
      else if (approverNotAllowed(s.approver)) e.approver_email = NOT_APPROVER;
    }
    return e;
  }
  const allErrors = () => {
    const e = Object.assign({}, ...STEPS.slice(0, -1).map((_, i) => stepErrors(i)));
    // The media release doesn't stop "Continue" (drafts save without it), only submitting.
    const rp = releaseProblem();
    if (rp) e.media_release = rp;
    return e;
  };
  /** About how long the steps from `from` on take, in whole minutes (at least 1). */
  const minutesLeft = (from) => {
    let secs = 0;
    for (let i = from; i < STEPS.length - 1; i++) secs += estimateSeconds(stepQs(i).filter((f) => s.brief[f.id] === undefined));
    if (from <= SI.goal && !s.title) secs += 15;
    if (from <= SI.timing) secs += (s.due_date ? 0 : 15) + (needsApproval && !s.approver ? 15 : 0);
    secs += 30; // reading the summary
    return Math.max(1, Math.round(secs / 60));
  };

  // ----------------------------------------------------------------- saving
  let timer = null;
  let chain = Promise.resolve();
  function scheduleSave() {
    s.dirty = true;
    if (!isDraft) {
      // Toggle in place: re-rendering here (on a blur-triggered change) would swallow a click on the button.
      main.querySelectorAll('[data-foot] [data-savechanges]').forEach((b) => (b.disabled = false));
      return renderSaveState();
    }
    clearTimeout(timer);
    timer = setTimeout(() => queueSave(), 700);
    s.saveState = 'pending';
    renderSaveState();
  }
  function payloadForSave() {
    const p = {
      title: s.title.trim(),
      brief: cleanBriefForSave(),
      due_date: s.due_date || null,
      priority: s.priority,
      department: s.department || null,
    };
    if (approverValid() && (s.approver || '') !== (r.approver_email || '')) p.approver_email = s.approver || null;
    return p;
  }
  function queueSave() {
    clearTimeout(timer);
    timer = null;
    chain = chain.then(async () => {
      if (!s.dirty) return;
      s.dirty = false;
      s.saveState = 'saving';
      renderSaveState();
      // Time on the brief (Reports → time to submit) and whether "Describe it" was used, sent with the draft.
      const secs = isDraft ? Math.floor(s.activeMs / 1000) : 0;
      const assisted = isDraft ? s.assisted : '';
      s.activeMs -= secs * 1000;
      s.assisted = '';
      try {
        const p = payloadForSave();
        if (secs > 0) p.active_seconds = secs;
        if (assisted) p.assisted = assisted;
        const d = await api.patch(`/api/requests/${r.ref}`, p);
        r.approver_email = d.request.approver_email;
        s.saveState = 'saved';
        s.savedAt = Date.now();
        s.saveError = '';
      } catch (e) {
        s.dirty = true;
        s.activeMs += secs * 1000;
        s.assisted = s.assisted || assisted;
        s.saveState = 'error';
        s.saveError = e.message;
      }
      renderSaveState();
    });
    return chain;
  }
  // Count the time the brief is on screen and in use (a key, click or scroll in the last minute).
  let lastUse = Date.now();
  const markUse = () => (lastUse = Date.now());
  ['keydown', 'pointerdown', 'input', 'scroll'].forEach((ev) => document.addEventListener(ev, markUse, { passive: true, capture: true }));
  const activeTicker = setInterval(() => {
    if (isDraft && document.visibilityState === 'visible' && Date.now() - lastUse < 60_000) s.activeMs += 1000;
  }, 1000);
  function renderSaveState() {
    const el = main.querySelector('[data-save]');
    if (!el) return;
    if (!isDraft) {
      el.innerHTML = String(s.dirty ? html`<span class="ss warn">${icon('dot', 12)}Unsaved changes</span>` : '');
      return;
    }
    const map = {
      idle: html`<span class="ss">${icon('check', 14)}Draft saved automatically</span>`,
      pending: html`<span class="ss">${icon('edit', 14)}Editing…</span>`,
      saving: html`<span class="ss"><span class="spinner tiny-spin"></span>Saving…</span>`,
      saved: html`<span class="ss ok"
        >${icon('check', 14)}Saved
        ${s.savedAt && Date.now() - s.savedAt < 45000 ? 'just now' : ago(new Date(s.savedAt).toISOString())}</span
      >`,
      error: html`<span class="ss bad"
        >${icon('alert', 14)}Couldn’t save: ${s.saveError} <button type="button" class="link-btn" data-retry>Retry</button></span
      >`,
    };
    el.innerHTML = String(map[s.saveState]);
  }
  const savedTicker = setInterval(() => s.saveState === 'saved' && renderSaveState(), 30000);
  const beforeUnload = (e) => {
    if (s.dirty || timer) {
      if (isDraft) queueSave();
      e.preventDefault();
      e.returnValue = '';
    }
  };
  window.addEventListener('beforeunload', beforeUnload);
  main.querySelector('[data-save]').addEventListener('click', (e) => e.target.closest('[data-retry]') && ((s.dirty = true), queueSave()));

  // ----------------------------------------------------------------- fields
  function label(f, forId) {
    const inner = html`${f.label}${f.required ? html`<span class="req" aria-hidden="true"> *</span><span class="visually-hidden"> (required)</span>` : html` <span class="opt">Optional</span>`}`;
    return forId ? html`<label class="label" for="${forId}">${inner}</label>` : html`<legend class="label">${inner}</legend>`;
  }
  const helpEl = (f) =>
    f.help || f.examples
      ? html`<div class="hint" id="h-${f.id}">
          ${f.help ? html`<p>${f.help}</p>` : ''}
          ${
            f.examples
              ? html`<div class="examples">
                  ${f.examples.good ? html`<p class="ex good"><span class="ex-tag">${icon('check', 12)}Clear</span>${f.examples.good}</p>` : ''}
                  ${f.examples.avoid ? html`<p class="ex avoid"><span class="ex-tag">${icon('x', 12)}Too vague</span>${f.examples.avoid}</p>` : ''}
                </div>`
              : ''
          }
        </div>`
      : '';
  const errEl = (id, msg) =>
    html`<p class="error-text" id="e-${id}" ${msg ? '' : 'hidden'}>${icon('alert', 16)}<span>${msg || ''}</span></p>`;
  const optOf = (o) => (typeof o === 'string' ? { value: o, label: o } : o);

  function fieldHtml(f) {
    const v = s.brief[f.id];
    const err = s.errors[f.id];
    const id = `f-${f.id}`;
    const desc = [f.help || f.examples ? `h-${f.id}` : '', `e-${f.id}`].filter(Boolean).join(' ');
    const a = html`data-f="${f.id}" aria-describedby="${desc}" aria-invalid="${err ? 'true' : 'false'}"
    ${f.required ? html`aria-required="true"` : ''}`;
    // Short answers sit two to a row on wide screens (wizard.css); long ones take the full width.
    const half = f.width === 'half' || (f.width !== 'full' && ['select', 'number', 'quantity', 'date', 'url', 'money'].includes(f.type));
    const wrap = (inner, group = false) =>
      group
        ? html`<fieldset class="field fgroup ${half ? 'half' : ''}" data-field="${f.id}">
            ${label(f)}${helpEl(f)}${inner}${errEl(f.id, err)}
          </fieldset>`
        : html`<div class="field ${half ? 'half' : ''}" data-field="${f.id}">${label(f, id)}${helpEl(f)}${inner}${errEl(f.id, err)}</div>`;
    switch (f.type) {
      case 'text':
        return wrap(
          html`<input
            class="input"
            id="${id}"
            type="text"
            ${a}
            value="${v ?? ''}"
            ${f.maxLength ? html`maxlength="${f.maxLength}"` : ''}
            placeholder="${f.placeholder || ''}"
          />`,
        );
      case 'textarea':
        return wrap(
          html`<textarea
              class="textarea"
              id="${id}"
              ${a}
              rows="${f.id === 'objective' ? 6 : 4}"
              ${f.maxLength ? html`maxlength="${f.maxLength}"` : ''}
              placeholder="${f.placeholder || ''}"
            >
${v ?? ''}</textarea>
            ${f.maxLength ? html`<span class="count" data-count="${f.id}">${(v || '').length} / ${f.maxLength}</span>` : ''}
            ${f.id === 'objective' && isDraft ? assistHtml() : ''}`,
        );
      case 'select':
        return wrap(
          html`<select class="select" id="${id}" ${a}>
            <option value="">Choose…</option>
            ${(f.options || []).map(optOf).map((o) => html`<option value="${o.value}" ${v === o.value ? 'selected' : ''}>${o.label}</option>`)}
          </select>`,
        );
      case 'cards': {
        const opts = (f.options || []).map(optOf);
        return wrap(
          html`<div class="choices ${opts.some((o) => o.hint) ? 'with-hints' : ''}" role="radiogroup" aria-describedby="${desc}">
            ${opts.map(
              (o, i) =>
                html`<label class="choice">
                  <input
                    type="radio"
                    name="r-${f.id}"
                    ${i === 0 ? html`id="${id}"` : ''}
                    value="${o.value}"
                    ${v === o.value ? 'checked' : ''}
                    data-f="${f.id}"
                    aria-invalid="${err ? 'true' : 'false'}"
                  />
                  <span class="choice-box"
                    ><span class="choice-tick">${icon('check', 14)}</span
                    ><span class="choice-label">${o.label}</span>${o.hint ? html`<span class="choice-hint">${o.hint}</span>` : ''}</span
                  ></label
                >`,
            )}
          </div>`,
          true,
        );
      }
      case 'multi': {
        const sel = Array.isArray(v) ? v : [];
        const chip = (o, i) =>
          html`<label class="chip"
            ><input
              type="checkbox"
              ${i === 0 ? html`id="${id}"` : ''}
              value="${o.value}"
              ${sel.includes(o.value) ? 'checked' : ''}
              data-f="${f.id}"
              aria-describedby="${desc}"
            />${icon('check', 14)}<span>${o.label}</span></label
          >`;
        if (f.audienceByVertical) {
          // The requester's vertical's audiences first; the rest one click away (all of them when the vertical is unknown).
          const vertical = store.profile?.vertical?.value || '';
          const { own, rest } = audiencesFor(vertical);
          if (own.length) {
            const showAll = s.allAudiences || sel.some((x) => rest.includes(x));
            return wrap(
              html`<p class="small muted aud-for">For ${vertical}</p>
                <div class="chips">${own.map(optOf).map(chip)}</div>
                ${
                  showAll
                    ? html`<p class="small muted aud-for">All audiences</p>
                        <div class="chips">${rest.map(optOf).map((o) => chip(o, 1))}</div>`
                    : html`<button type="button" class="link-btn small" data-all-aud aria-expanded="false">
                        ${icon('plus', 14)}Show all audiences
                      </button>`
                }`,
              true,
            );
          }
        }
        // Pre-selected from the person's region: say so, and make changing it obvious.
        const regionNote =
          f.regionDefault && s.regionDefaulted
            ? html`<p class="pre-note small" id="pre-${f.id}">
                ${icon('info', 14)}<span
                  >Pre-selected for your region, ${store.profile?.region?.value || store.profile?.territory || 'you'}. Untick any that don’t
                  apply, or add others.</span
                >
                <button type="button" class="link-btn small" data-clear-multi="${f.id}">Clear all</button>
              </p>`
            : '';
        return wrap(
          html`${regionNote}
            <div class="chips">${(f.options || []).map(optOf).map(chip)}</div>`,
          true,
        );
      }
      case 'date':
        return wrap(html`<input class="input date" id="${id}" type="date" min="${today}" ${a} value="${v ?? ''}" />`);
      case 'daterange': {
        const dv = v || {};
        return wrap(
          html`<div class="pair">
            <div class="sub">
              <label class="small muted" for="${id}">Start</label
              ><input
                class="input date"
                id="${id}"
                type="date"
                min="${today}"
                data-f="${f.id}"
                data-part="start"
                value="${dv.start || ''}"
                aria-describedby="${desc}"
                aria-invalid="${err ? 'true' : 'false'}"
              />
            </div>
            <div class="sub">
              <label class="small muted" for="${id}-end">End</label
              ><input
                class="input date"
                id="${id}-end"
                type="date"
                min="${dv.start || today}"
                data-f="${f.id}"
                data-part="end"
                value="${dv.end || ''}"
                aria-describedby="${desc}"
                aria-invalid="${err ? 'true' : 'false'}"
              />
            </div>
          </div>`,
          true,
        );
      }
      case 'number':
        return wrap(
          html`<input
            class="input num"
            id="${id}"
            type="number"
            inputmode="numeric"
            ${f.min !== undefined ? html`min="${f.min}"` : ''}
            ${f.max !== undefined ? html`max="${f.max}"` : ''}
            ${a}
            value="${v ?? ''}"
          />`,
        );
      case 'quantity': {
        // How many to print or order: a whole number, or "Unknown / not sure yet", which clears and disables the number.
        const q = readQuantity(v);
        const old = v !== undefined && v !== '' && !q.unknown && q.n === null ? String(v) : '';
        return wrap(
          html`<div class="qty">
              <input
                class="input num"
                id="${id}"
                type="text"
                inputmode="numeric"
                autocomplete="off"
                ${a}
                data-part="n"
                value="${q.unknown ? '' : q.n !== null ? q.n : (v ?? '')}"
                placeholder="${q.unknown ? '' : 'e.g. 500'}"
                ${q.unknown ? 'disabled' : ''}
              />
              <label class="chip qty-unknown"
                ><input
                  type="checkbox"
                  data-f="${f.id}"
                  data-part="unknown"
                  ${q.unknown ? 'checked' : ''}
                  aria-describedby="${desc}"
                />${icon('check', 14)}<span>Unknown / not sure yet</span></label
              >
            </div>
            ${old ? html`<p class="small muted qty-old">Earlier answer: “${old}”. Enter one number, or choose Unknown.</p>` : ''}`,
        );
      }
      case 'money':
        return wrap(
          html`<div class="money">
            <span aria-hidden="true">$</span
            ><input class="input" id="${id}" type="number" inputmode="decimal" min="0" step="any" ${a} value="${v ?? ''}" placeholder="0" />
          </div>`,
        );
      case 'url':
        return wrap(html`<input class="input" id="${id}" type="url" inputmode="url" ${a} value="${v ?? ''}" placeholder="https://" />`);
      case 'links': {
        const rows = s.linkRows[f.id] || (Array.isArray(v) && v.length ? [...v] : ['']);
        s.linkRows[f.id] = rows;
        return wrap(
          html`<div class="links-list">
            ${rows.map(
              (x, i) =>
                html`<div class="link-row">
                  <span class="link-ico">${icon('link', 16)}</span>
                  <input
                    class="input"
                    type="url"
                    inputmode="url"
                    ${i === 0 ? html`id="${id}"` : ''}
                    data-f="${f.id}"
                    data-part="${i}"
                    value="${x}"
                    placeholder="https://"
                    aria-label="Link ${i + 1}"
                    aria-describedby="${desc}"
                  />
                  ${rows.length > 1 ? html`<button type="button" class="icon-btn" data-link-del="${f.id}:${i}" aria-label="Remove link ${i + 1}">${icon('x', 18)}</button>` : ''}
                </div>`,
            )} <button type="button" class="btn sm ghost add-link" data-link-add="${f.id}">${icon('plus', 16)}Add another link</button>
          </div>`,
          true,
        );
      }
      case 'toggle':
        return html`<div class="field" data-field="${f.id}">
          <label class="switch"
            ><input
              type="checkbox"
              role="switch"
              id="${id}"
              data-f="${f.id}"
              ${v ? 'checked' : ''}
              aria-describedby="${desc}"
            /><span></span>${f.label}</label
          >${helpEl(f)}${errEl(f.id, err)}
        </div>`;
      case 'address': {
        const av = v || {};
        const pid = (p) => (p === 'name' ? id : `${id}-${p}`);
        const part = (p, lab, ac, cls = '') =>
          html`<div class="sub ${cls}">
            <label class="small muted" for="${pid(p)}">${lab}</label
            ><input
              class="input"
              id="${pid(p)}"
              type="text"
              autocomplete="${ac}"
              data-f="${f.id}"
              data-part="${p}"
              value="${av[p] || ''}"
              aria-describedby="${desc}"
            />
          </div>`;
        return wrap(
          html`<div class="address">
            ${part('name', 'Recipient or company', 'organization', 'wide')}${part('line1', 'Street address', 'address-line1', 'wide')}${part('line2', 'Apt, suite, booth (optional)', 'address-line2', 'wide')}
            ${part('city', 'City', 'address-level2')}${part('region', 'State / region', 'address-level1')}${part('postal', 'ZIP / postcode', 'postal-code')}${part('country', 'Country', 'country-name')}${part('phone', 'Phone for the courier (optional)', 'tel', 'wide')}
          </div>`,
          true,
        );
      }
      default:
        return '';
    }
  }
  function readField(f) {
    const els = [...form.querySelectorAll(`[data-f="${f.id}"]`)];
    if (!els.length) return s.brief[f.id];
    switch (f.type) {
      case 'number':
      case 'money':
        return els[0].value === '' ? undefined : Number(els[0].value);
      case 'quantity': {
        if (els.find((e) => e.dataset.part === 'unknown')?.checked) return QTY_UNKNOWN;
        const raw = (els.find((e) => e.dataset.part === 'n')?.value || '').trim();
        if (!raw) return undefined;
        const q = readQuantity(raw);
        return q.unknown ? QTY_UNKNOWN : q.n !== null ? q.n : raw;
      }
      case 'cards':
        return els.find((e) => e.checked)?.value;
      case 'multi': {
        const v = els.filter((e) => e.checked).map((e) => e.value);
        return v.length ? v : undefined;
      }
      case 'toggle':
        return els[0].checked;
      case 'daterange': {
        const o = Object.fromEntries(els.map((e) => [e.dataset.part, e.value]));
        return o.start || o.end ? o : undefined;
      }
      case 'address': {
        const o = Object.fromEntries(els.map((e) => [e.dataset.part, e.value]).filter(([, x]) => x !== ''));
        return Object.keys(o).length ? o : undefined;
      }
      case 'links': {
        const rows = els.map((e) => e.value);
        s.linkRows[f.id] = rows;
        const v = rows.map((x) => x.trim()).filter(Boolean);
        return v.length ? v : undefined;
      }
      default:
        return els[0].value.trim() === '' ? undefined : els[0].value;
    }
  }
  function setFieldError(id, msg) {
    if (msg) s.errors[id] = msg;
    else delete s.errors[id];
    const e = form.querySelector(`#e-${CSS.escape(id)}`);
    if (e) {
      e.hidden = !msg;
      e.querySelector('span').textContent = msg || '';
    }
    form.querySelectorAll(`[data-f="${id}"], [data-top="${id}"]`).forEach((el) => el.setAttribute('aria-invalid', msg ? 'true' : 'false'));
    form.querySelector(`[data-field="${id}"]`)?.classList.toggle('has-error', !!msg);
  }

  // ----------------------------------------------------------------- steps
  function renderSteps() {
    const last = STEPS.length - 1;
    const errs = s.step === last ? allErrors() : null;
    main.querySelector('[data-steps]').innerHTML = String(
      html`${STEPS.map((st, i) => {
        const done = i < s.step || (i < last && i <= s.reached && Object.keys(stepErrors(i)).length === 0 && (i !== 0 || s.title));
        const bad = errs && Object.keys(errs).some((k) => fieldStep(k) === i);
        return html`<li>
          <button
            type="button"
            class="step-btn ${i === s.step ? 'current' : ''} ${done && i !== s.step ? 'done' : ''} ${bad ? 'bad' : ''}"
            data-goto="${i}"
            ${i === s.step ? html`aria-current="step"` : ''}
            aria-label="Step ${i + 1}: ${st.label}${i === s.step ? ' (this step)' : done ? ' (completed)' : bad ? ' (needs a look)' : ''}"
          >
            <span class="step-n">${done && i !== s.step && !bad ? icon('check', 14) : i + 1}</span><span class="step-l">${st.label}</span>
          </button>
        </li>`;
      })}`,
    );
    const pct = Math.round((s.step / last) * 100);
    main.querySelector('[data-progress]').innerHTML = String(
      html`<div class="fp-text small">
          <span>Step ${s.step + 1} of ${STEPS.length} · <strong>${STEPS[s.step].label}</strong></span>
          <span class="fp-time" data-time-left>${s.step === last ? 'Ready to submit' : `About ${minutesLeft(s.step)} min left`}</span>
        </div>
        <div class="fp-bar" role="progressbar" aria-label="Brief progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
          <span style="--w:${Math.max(4, pct)}%"></span>
        </div>`,
    );
  }

  function stepFields(i) {
    return html`<div class="fields">${stepQs(i).map(fieldHtml)}</div>`;
  }

  function errorSummary() {
    const ids = Object.keys(s.errors).filter((k) => fieldStep(k) === s.step);
    if (!ids.length) return '';
    return html`<div class="err-summary" role="alert">
      ${icon('alert', 18)}
      <p>${ids.length === 1 ? 'One answer needs a look.' : `${ids.length} answers need a look.`}</p>
    </div>`;
  }

  // "Your details": who asked and from where. The first time it opens to confirm them (users.profile_confirmed_at); after
  // that it is one line, opened on demand. The directory's values are read-only; the manager can only be changed by
  // suggesting someone (a marketing admin approves it). Every request snapshots these details at submit.
  function profileSummary(p) {
    const bits = [
      p.name.value,
      p.title.value,
      p.vertical.value ? `Vertical: ${p.vertical.value}` : '',
      p.department.value,
      p.needs_region ? p.region.value : '',
      p.manager_email.value ? `Manager: ${nameOf(p.manager_email.value, names)}` : '',
    ].filter(Boolean);
    return bits.join(' · ');
  }
  function profileCardHtml() {
    const p = store.profile;
    if (!isDraft || !p) return '';
    const first = p.needs_confirm;
    return html`<section class="profile-card card ${s.pcOpen ? 'open' : 'closed'}" aria-labelledby="pc-h" data-profile-card>
      <h3 class="pc-h" id="pc-h">
        <button type="button" class="pc-toggle" data-pc-toggle aria-expanded="${s.pcOpen}" aria-controls="pc-body">
          <span class="pc-ico">${icon('user', 18)}</span>
          <span class="pc-text"
            ><span class="pc-title">${first ? 'Confirm your details' : 'Your details'}</span
            ><span class="pc-sum small muted">${profileSummary(p) || 'Not filled in yet'}</span></span
          >
          ${first ? html`<span class="pc-badge small">Once only</span>` : ''}
          ${p.manager_suggestion ? html`<span class="pc-badge small wait">Manager change pending</span>` : ''}
          <span class="pc-chev" aria-hidden="true">${icon('chevronDown', 18)}</span>
        </button>
      </h3>
      <div class="pc-body" id="pc-body" ${s.pcOpen ? '' : 'hidden'}>
        ${
          first
            ? html`<p class="small muted">
                  Every request shows who asked and where you work, so marketing can pitch it right and your manager approves it.
                </p>
                ${profileFieldsHtml(p, { prefix: 'pc', names, mgrOpen: s.mgrOpen, vOpen: s.vOpen })}
                <div class="btn-row">
                  <button type="button" class="btn primary sm" data-profile-confirm>${icon('check', 16)}These are right</button>
                </div>`
            : html`${profileFieldsHtml(p, { prefix: 'pc', names, mgrOpen: s.mgrOpen, vOpen: s.vOpen, readOnly: true })}
                <p class="small muted">Change the rest any time on <a href="/profile" data-link target="_blank">My account</a>.</p>`
        }
      </div>
    </section>`;
  }
  async function confirmProfile(btn) {
    const card = form.querySelector('[data-profile-card]');
    const v = readProfileFields(card);
    if ('department' in v && !v.department) {
      toast('Choose your department.', { error: true });
      return card.querySelector('[name="department"]')?.focus();
    }
    if (v.manager_email && !EMAIL_RE.test(v.manager_email)) {
      toast('Type your manager’s name and pick them from the list.', { error: true });
      return card.querySelector('[name="manager_email"]')?.focus();
    }
    btn.disabled = true;
    try {
      const p = await saveProfileFields(v, { confirm: true });
      s.department = p.department.value || s.department;
      const mgr = p.manager_email.value;
      if (!s.approver && mgr && mgr !== me.email && canApprove(people.find((x) => x.email === mgr))) s.approver = mgr;
      if (!s.brief.audience?.length) s.allAudiences = false;
      s.pcOpen = false;
      s.mgrOpen = false;
      rerenderKeepFocus();
      form.querySelector('[data-pc-toggle]')?.focus();
      toast('Thanks. Your details are saved.');
    } catch (e) {
      btn.disabled = false;
      toast(e.message, { error: true });
    }
  }

  function titleField() {
    return html`<div class="field half" data-field="title">
      <label class="label" for="f-title"
        >Give it a short name<span class="req" aria-hidden="true"> *</span><span class="visually-hidden"> (required)</span></label
      >
      <p class="hint" id="h-title">How you’d refer to it in a meeting. It’s the title everyone sees.</p>
      <input
        class="input input-lg"
        id="f-title"
        type="text"
        data-top="title"
        maxlength="160"
        value="${s.title}"
        placeholder="${placeholderTitle(type)}"
        aria-describedby="h-title e-title"
        aria-invalid="${s.errors.title ? 'true' : 'false'}"
        aria-required="true"
      />
      ${errEl('title', s.errors.title)}
    </div>`;
  }

  // "Part of a project?": one optional choice on the first step. "New project…" opens two inline fields.
  if (s.project && !s.projects.some((p) => p.ref === s.project))
    s.projects.push({ ref: s.project, name: payload.request.project_name || s.project });
  function projectField() {
    return html`<div class="field half project-field" data-field="project">
      <label class="label" for="f-project">Part of a project? <span class="opt">Optional</span></label>
      <p class="hint" id="h-project">Group it with related requests, like everything for one event. You can change this later.</p>
      <select class="select" id="f-project" data-project aria-describedby="h-project">
        <option value="">No project</option>
        ${s.projects.map((p) => html`<option value="${p.ref}" ${s.project === p.ref ? 'selected' : ''}>${p.name}</option>`)}
        <option value="__new" ${s.newProject ? 'selected' : ''}>New project…</option>
      </select>
      ${
        s.newProject
          ? html`<div class="new-project" role="group" aria-label="New project">
              <div class="sub">
                <label class="small" for="f-pname">Project name</label>
                <input class="input" id="f-pname" type="text" maxlength="80" placeholder="e.g. Back-to-school 2027" />
              </div>
              <div class="sub">
                <label class="small" for="f-pdate">Event or due date <span class="opt">Optional</span></label>
                <input class="input date" id="f-pdate" type="date" min="${today}" />
              </div>
              <div class="btn-row">
                <button type="button" class="btn sm primary" data-create-project>${icon('plus', 16)}Create project</button>
                <button type="button" class="btn sm ghost" data-cancel-project>Cancel</button>
              </div>
            </div>`
          : ''
      }
    </div>`;
  }
  async function setProject(refOrEmpty) {
    const prev = s.project;
    s.project = refOrEmpty;
    try {
      await api.patch(`/api/requests/${r.ref}`, { project: refOrEmpty || null });
      const p = s.projects.find((x) => x.ref === refOrEmpty);
      // An existing project's shared context fills gaps only (never overwrites an answer).
      if (p && isDraft) {
        if (!s.brief.audience?.length && p.audience?.length) s.brief.audience = [...p.audience];
        if (!s.brief.due_reason && p.event_date) s.brief.due_reason = `${p.name}, ${fmtDate(p.event_date, { weekday: true, year: true })}`;
        scheduleSave();
      }
      s.saveState = 'saved';
      s.savedAt = Date.now();
      renderSaveState();
      ctx.refreshCounts?.(); // "Your work" shows the request under its project
    } catch (e) {
      s.project = prev;
      toast(e.message, { error: true });
    }
  }
  async function createProject() {
    const name = form.querySelector('#f-pname')?.value.trim() || '';
    const date = form.querySelector('#f-pdate')?.value || '';
    if (name.length < 2) {
      toast('Give the project a name.', { error: true });
      return form.querySelector('#f-pname')?.focus();
    }
    try {
      const d = await api.post('/api/projects', { name, ...(date ? { event_date: date } : {}) });
      s.projects.push(d.project);
      s.newProject = false;
      await setProject(d.project.ref);
      rerenderKeepFocus();
      form.querySelector('#f-project')?.focus();
      toast(`Project “${d.project.name}” created. This request is part of it.`);
    } catch (e) {
      toast(e.message, { error: true });
    }
  }

  /** @param {boolean} [animate] slide the step in (not when re-drawing the same step in place) */
  function renderBody(animate = true) {
    const st = STEPS[s.step];
    let inner;
    if (s.step === SI.goal)
      inner = html`${profileCardHtml()}
        <div class="fields">${titleField()}${projectField()}${stepQs(SI.goal).map(fieldHtml)}</div>`;
    else if (s.step === SI.timing) inner = timingHtml();
    else if (s.step === SI.references) inner = filesHtml();
    else if (s.step === SI.summary) inner = reviewHtml();
    else {
      const qs = stepQs(s.step);
      inner = qs.length ? stepFields(s.step) : html`<p class="muted">No questions here for this kind of request. Continue.</p>`;
      if (s.step === SI.details) inner = html`${inner}${relUi.render({ error: s.errors.media_release || '' })}`;
    }
    body.innerHTML = String(
      html`<div class="step-intro">
          <h2 id="step-h" tabindex="-1">${s.step === SI.details ? type.name : st.title}</h2>
          <p class="muted">${st.lede}</p>
        </div>
        <div class="step-tips" data-step-tips>${tipsHtml()}</div>
        ${errorSummary()}
        <div class="step-body ${reduceMotion() || !animate ? '' : 'slide-in'}">${inner}</div>`,
    );
    renderFoot();
  }
  // Tips for this step, this kind of work, the requester's vertical and what's filled in so far (catalog tipsFor).
  function tipsHtml() {
    if (s.editing !== null && s.editing !== undefined) return '';
    const tips = tipsFor({
      type,
      step: STEPS[s.step].id,
      answers: s.brief,
      vertical: store.profile?.vertical?.value || '',
      files: s.files.length,
      dueDate: s.due_date,
      today,
      releaseTemplates: relForms,
    });
    if (!tips.length) return '';
    return html`<aside class="tip-box" aria-label="Tips">
      <span class="tip-ico" aria-hidden="true">${icon('sparkle', 16)}</span>
      <ul>
        ${tips.map(
          (t) =>
            html`<li>
              ${
                t.field && fieldStep(t.field) === s.step
                  ? html`<button type="button" class="tip-link" data-tip-fix="${t.field}">${t.text}</button>`
                  : t.text
              }
            </li>`,
        )}
      </ul>
    </aside>`;
  }
  let tipsTimer = null;
  function paintTips() {
    clearTimeout(tipsTimer);
    tipsTimer = setTimeout(() => {
      const el = main.querySelector('[data-step-tips]');
      if (el && !el.contains(document.activeElement)) el.innerHTML = String(tipsHtml());
    }, 400);
  }

  function renderFoot() {
    const last = s.step === STEPS.length - 1;
    const foot = main.querySelector('[data-foot]');
    let primary;
    if (!last) primary = html`<button type="submit" class="btn primary lg" data-next>Continue${icon('arrowRight', 18)}</button>`;
    else if (isDraft)
      primary = html`<button type="submit" class="btn lime lg" data-submit>
        ${icon('check', 18)}${needsApproval ? 'Submit for approval' : 'Submit to marketing'}
      </button>`;
    else if (r.status === 'rejected')
      primary = html`<button type="submit" class="btn lime lg" data-resubmit>${icon('refresh', 18)}Save and resubmit</button>`;
    else primary = html`<button type="submit" class="btn primary lg" data-savechanges>${icon('check', 18)}Save changes</button>`;
    foot.innerHTML = String(
      html`${s.step > 0 ? html`<button type="button" class="btn ghost" data-back>${icon('arrowLeft', 18)}Back</button>` : html`<span></span>`}
        <span class="kbd-hint small muted" aria-hidden="true">${last ? '' : html`<kbd>Enter</kbd> to continue`}</span>
        <div class="btn-row">
          ${!isDraft && !last ? html`<button type="button" class="btn" data-savechanges ${s.dirty ? '' : 'disabled'}>Save changes</button>` : ''}${primary}
        </div>`,
    );
  }

  // ----------------------------------------------------------------- timing step
  function approverChip() {
    return s.approver && EMAIL_RE.test(s.approver) && !approverNotAllowed(s.approver)
      ? html`<div class="approver-chip">
          ${avatar(s.approver, nameOf(s.approver, names), 'sm')}<span
            ><strong>${nameOf(s.approver, names)}</strong> will be asked to approve.</span
          >
        </div>`
      : '';
  }
  // The marketing task framework (src/lib/plan.ts): the usual time for this brief and the earliest date the team can
  // deliver given its work right now. Asked again only when the answers change.
  let timeline = null;
  let timelineKey = '';
  function loadTimeline() {
    const key = JSON.stringify(s.brief);
    if (key === timelineKey) return;
    timelineKey = key;
    api
      .post('/api/timeline', { type_id: type.id, answers: s.brief })
      .then((t) => {
        timeline = t;
        if (s.step !== SI.timing) return;
        // Only the words change in place, so keyboard focus never moves. The "earliest" quick date is added by a
        // redraw only while nothing in the step has focus.
        const text = body.querySelector('[data-timeline-text]');
        if (text) text.textContent = timelineText();
        const warn = body.querySelector('[data-timeline-warn]');
        if (warn) warn.hidden = !tooSoon();
        if (t.earliest && !body.contains(document.activeElement)) renderBody(false);
      })
      .catch(() => {});
  }
  const tooSoon = () => !!(timeline?.earliest && s.due_date && s.due_date < timeline.earliest);
  const timelineText = () =>
    timeline
      ? `What you’ve asked for usually takes about ${timeline.usual_days} working day${timeline.usual_days === 1 ? '' : 's'}${
          timeline.earliest ? `; with the team’s work right now, the earliest is ${fmtDate(timeline.earliest, { weekday: true })}` : ''
        }. You’ll be told if it will be later than the date you choose.`
      : `${usual ? `${type.name} requests are usually delivered in about ${usual.days} working days. ` : ''}Whoever picks it up gives an estimated date, and you’ll be told if it’s later than this.`;
  const repPrints = () => stepsFor(type.id, s.brief).some((x) => x.id === 'order_prints');
  /** Quick due dates: the earliest the team can deliver now, the usual time for this type when there is real data, and plain calendar shortcuts. */
  function dueChips() {
    const add = (n) => {
      const d = new Date(today + 'T12:00:00');
      d.setDate(d.getDate() + n);
      return d.toISOString().slice(0, 10);
    };
    const out = [];
    if (timeline?.earliest && timeline.earliest >= today) out.push({ label: 'Earliest the team can do', date: timeline.earliest });
    if (usual) out.push({ label: `Usual (${usual.days} working days)`, date: addBusinessDays(today, usual.days) });
    out.push({ label: 'In 1 week', date: add(7) }, { label: 'In 2 weeks', date: add(14) }, { label: 'In a month', date: add(30) });
    return out;
  }
  function timingHtml() {
    loadTimeline();
    return html`<div class="fields">
      <div class="field" data-field="due_date">
        <label class="label" for="f-due_date"
          >When do you need this by?<span class="req" aria-hidden="true"> *</span><span class="visually-hidden"> (required)</span></label
        >
        <p class="hint" id="h-due">The date it must be in your hands, ready to use.</p>
        <div class="due-row">
          <input
            class="input date"
            id="f-due_date"
            type="date"
            min="${today}"
            data-top="due_date"
            value="${s.due_date}"
            aria-describedby="h-due turn e-due_date"
            aria-invalid="${s.errors.due_date ? 'true' : 'false'}"
            aria-required="true"
          />
        </div>
        <div class="due-chips" role="group" aria-label="Quick dates">
          ${dueChips().map(
            (c) =>
              html`<button type="button" class="chip" data-use-date="${c.date}" aria-pressed="${s.due_date === c.date}">
                ${c.label}<span class="small muted">${fmtDate(c.date, { weekday: true })}</span>
              </button>`,
          )}
        </div>
        <p class="hint" id="turn">${icon('clock', 14)} <span data-timeline-text>${timelineText()}</span></p>
        <p class="hint warn" role="status" data-timeline-warn ${tooSoon() ? '' : 'hidden'}>
          That’s sooner than the team can deliver right now. You can still ask: the owner will agree a date with you.
        </p>
        ${repPrints() ? html`<p class="hint">${icon('file', 14)} Printing: marketing puts the print-ready file in the print portal, and you order the copies yourself.</p>` : ''}
        ${errEl('due_date', s.errors.due_date)}
      </div>
      ${stepQs(SI.timing).map(fieldHtml)}
      <fieldset class="field fgroup" data-field="priority">
        <legend class="label">How important is it?</legend>
        <div class="choices with-hints four" role="radiogroup">
          ${PRIORITIES.map(
            (p) =>
              html`<label class="choice prio-${p.value}"
                ><input type="radio" name="priority" value="${p.value}" data-top="priority" ${s.priority === p.value ? 'checked' : ''} />
                <span class="choice-box"
                  ><span class="choice-tick">${icon('check', 14)}</span><span class="choice-label">${p.label}</span
                  ><span class="choice-hint">${p.hint}</span></span
                ></label
              >`,
          )}
        </div>
      </fieldset>
      <div class="field" data-field="approver_email">${approvalHtml()}${errEl('approver_email', s.errors.approver_email)}</div>
      <fieldset class="field fgroup" data-field="watchers">
        <legend class="label">Who else should follow it?<span class="opt">Optional</span></legend>
        <p class="hint" id="h-watch">They get updates and can join the conversation.</p>
        <div class="watch-add">
          <input
            class="input"
            id="f-watch"
            type="email"
            data-people
            placeholder="Type a name"
            aria-describedby="h-watch"
            autocomplete="off"
          />
          <button type="button" class="btn" data-watch-add>${icon('plus', 16)}Add</button>
        </div>
        <ul class="watchers" data-watchers>
          ${watchersHtml()}
        </ul>
      </fieldset>
    </div>`;
  }
  // Approval: the requester's direct manager approves (their profile, directory first). No "who approves" question;
  // only when we don't know their manager yet do we ask who it is (and keep it on their profile).
  function approvalHtml() {
    if (!needsApproval)
      return html`<p class="label">Approval</p>
        <div class="turnaround ok">
          ${icon('zap', 18)}
          <p>
            ${
              !settings.requiresApproval
                ? `${type.name} requests don’t need manager approval. It goes straight to the marketing queue.`
                : store.me?.no_approval
                  ? 'Your requests don’t need approval, so this goes straight to the marketing queue.'
                  : 'You’re a marketing lead, so this goes straight to the marketing queue.'
            }
          </p>
        </div>`;
    const vr = byVertical();
    if (vr)
      return html`<p class="label">Approval</p>
        <div class="approver-chip info" data-approver-info data-approver-vertical="${vr.vertical}">
          ${avatar(vr.approver, nameOf(vr.approver, names), 'sm')}
          <span
            ><strong>${nameOf(vr.approver, names)}</strong> approves ${vr.vertical} requests and will be asked to approve it, by email and
            here.</span
          >
        </div>
        <p class="hint">
          ${vr.source === 'brief' ? `This is a ${vr.vertical} request because of the audiences you picked.` : `This is a ${vr.vertical} request because ${vr.vertical} is your vertical.`}
          Who approves each vertical is set by the marketing admins.
        </p>`;
    if (s.approver && EMAIL_RE.test(s.approver) && !approverNotAllowed(s.approver) && !s.askManager) {
      const isMgr = s.approver === (store.profile?.manager_email?.value || me.manager_email);
      return html`<p class="label">Approval</p>
        <div class="approver-chip info" data-approver-info>
          ${avatar(s.approver, nameOf(s.approver, names), 'sm')}
          <span
            ><strong>${nameOf(s.approver, names)}</strong>${isMgr ? ', your manager,' : ''} will be asked to approve it, by email and
            here.</span
          >
        </div>
        <p class="hint">
          ${
            store.profile?.manager_suggestion
              ? html`You suggested ${nameOf(store.profile.manager_suggestion.suggested_manager, names)} as your manager; until a marketing
                admin approves it, ${nameOf(s.approver, names)} approves.`
              : isMgr
                ? html`Not your manager? <button type="button" class="link-btn" data-suggest-manager>Suggest a change</button>`
                : ''
          }
        </p>`;
    }
    return html`<label class="label" for="f-approver_email"
        >Who is your direct manager?<span class="req" aria-hidden="true"> *</span><span class="visually-hidden"> (required)</span></label
      >
      <p class="hint" id="h-appr">They approve your requests. Type their name and pick them; we’ll remember it on your profile.</p>
      <input
        class="input"
        id="f-approver_email"
        type="email"
        data-people
        data-top="approver"
        value="${s.approver}"
        placeholder="Type their name"
        autocomplete="off"
        aria-describedby="h-appr e-approver_email"
        aria-invalid="${s.errors.approver_email ? 'true' : 'false'}"
      />
      <div data-approver-chip>${approverChip()}</div>`;
  }
  function watchersHtml() {
    return html`${s.watchers.map(
      (w) =>
        html`<li class="watcher">
          ${avatar(w.email, nameOf(w.email, names), 'sm')}<span>${nameOf(w.email, names)}${w.email === me.email ? ' (you)' : ''}</span>
          <button type="button" class="icon-btn" data-watch-del="${w.email}" aria-label="Remove ${nameOf(w.email, names)}">
            ${icon('x', 16)}
          </button>
        </li>`,
    )}`;
  }

  // ----------------------------------------------------------------- files step
  function filesHtml() {
    return html`<div class="fields">
      <div class="field" data-field="references">
        <label class="dropzone" for="f-files" data-drop>
          <input id="f-files" type="file" multiple class="visually-hidden" data-file-input />
          <span class="dz-ico">${icon('upload', 26)}</span>
          <strong>Drop files here, or <span class="u">browse</span></strong>
          <span class="small muted"
            >Drafts, examples, logos, data, old versions. Up to 95 MB each; share a Google Drive or Dropbox link for bigger files.</span
          >
        </label>
        <ul class="uploads" data-uploads>
          ${uploadsHtml()}
        </ul>
        <ul class="file-list" data-files>
          ${filesListHtml()}
        </ul>
      </div>
      ${stepQs(SI.references).map(fieldHtml)}
    </div>`;
  }
  function uploadsHtml() {
    return html`${s.uploads.map(
      (u) =>
        html`<li class="upload ${u.error ? 'failed' : ''}">
          ${icon(u.error ? 'alert' : 'upload', 18)}<span class="up-name">${u.name}</span>
          ${u.checking ? html`<span class="small muted">Checking for a copy…</span>` : u.error ? html`<span class="small bad-text">${u.error}</span>` : html`<span class="up-bar" role="progressbar" aria-label="Uploading ${u.name}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(u.p * 100)}"><span style="--w:${Math.round(u.p * 100)}%"></span></span>`}
        </li>`,
    )}`;
  }
  // A file referenced from the Asset Library: its thumbnail through this portal (the person's own library access decides).
  const libraryThumbHtml = (f) =>
    f.library_restricted
      ? html`<span class="thumb ico">${icon('file', 20)}</span>`
      : html`<img class="thumb lib" src="/api/library/thumb/${f.library_asset_id}" alt="" loading="lazy" />`;
  // Each file says why it's here (FILE_PURPOSES) plus a short note; saved as it changes (PATCH /api/files/:id).
  function filesListHtml() {
    return html`${s.files.map((f) => {
      const err = s.errors[`file-${f.id}`];
      return html`<li class="file with-purpose" data-file="${f.id}">
        <div class="file-top">
          ${
            f.library_asset_id
              ? libraryThumbHtml(f)
              : /^image\/(png|jpeg|gif|webp|avif)$/.test(f.content_type || '')
                ? html`<img class="thumb" src="/api/files/${f.id}?inline=1" alt="" loading="lazy" />`
                : html`<span class="thumb ico">${icon('file', 20)}</span>`
          }
          <span class="file-txt"
            >${
              f.library_asset_id
                ? html`<a href="${f.library_url}" target="_blank" rel="noopener">${f.name}</a
                    ><span class="tiny muted"><span class="lib-tag">In the Asset Library</span> · linked ${ago(f.created_at)}</span>`
                : html`<a href="/api/files/${f.id}" download>${f.name}</a
                    ><span class="tiny muted">${bytes(f.size)} · added ${ago(f.created_at)}</span>`
            }</span
          >
          <button type="button" class="icon-btn" data-file-del="${f.id}" aria-label="Remove ${f.name}">${icon('trash', 18)}</button>
        </div>
        <div class="file-purpose">
          <div class="sub">
            <label class="small" for="fp-${f.id}">Why are you adding it?<span class="req" aria-hidden="true"> *</span></label>
            <select
              class="select sm"
              id="fp-${f.id}"
              data-file-purpose="${f.id}"
              aria-required="true"
              aria-invalid="${err ? 'true' : 'false'}"
              aria-describedby="e-file-${f.id}"
            >
              <option value="">Choose…</option>
              ${FILE_PURPOSES.map((o) => html`<option value="${o.value}" ${f.purpose === o.value ? 'selected' : ''}>${o.label}</option>`)}
            </select>
          </div>
          <div class="sub grow">
            <label class="small" for="fn-${f.id}"
              >Note
              ${f.purpose === 'other' ? html`<span class="req" aria-hidden="true">*</span>` : html`<span class="opt">Optional</span>`}</label
            >
            <input
              class="input sm"
              id="fn-${f.id}"
              data-file-note="${f.id}"
              maxlength="300"
              value="${f.purpose_note || ''}"
              placeholder="${f.purpose === 'other' ? 'What should we do with it?' : 'e.g. Use the photo on the cover; the old flyer is for tone only'}"
            />
          </div>
          ${errEl(`file-${f.id}`, err)}
        </div>
      </li>`;
    })}`;
  }
  const filePurposeError = (f) =>
    !f.purpose
      ? 'Say why you’re adding this file.'
      : f.purpose === 'other' && !(f.purpose_note || '').trim()
        ? 'Explain in the note what it’s for.'
        : '';
  const fileTimers = {};
  function saveFileDetails(f) {
    clearTimeout(fileTimers[f.id]);
    fileTimers[f.id] = setTimeout(async () => {
      try {
        await api.patch(`/api/files/${f.id}`, { purpose: f.purpose || null, note: f.purpose_note || '' });
        s.saveState = 'saved';
        s.savedAt = Date.now();
        renderSaveState();
      } catch (e) {
        toast(e.message, { error: true });
      }
    }, 500);
  }
  form.addEventListener('input', (e) => {
    const id = e.target.dataset.filePurpose || e.target.dataset.fileNote;
    if (!id) return;
    const f = s.files.find((x) => x.id === id);
    if (!f) return;
    if (e.target.dataset.filePurpose) f.purpose = e.target.value;
    else f.purpose_note = e.target.value;
    if (s.errors[`file-${id}`] && !filePurposeError(f)) setFieldError(`file-${id}`, '');
    saveFileDetails(f);
    if (e.target.dataset.filePurpose) {
      paintFiles();
      form.querySelector(`#fp-${id}`)?.focus();
    }
  });

  async function addFiles(list) {
    for (const file of list) {
      if (file.size > MAX_UPLOAD) {
        toast(`“${file.name}” is over 95 MB. Share a Drive or Dropbox link instead.`, { error: true, timeout: 8000 });
        continue;
      }
      if (!file.size) {
        toast(`“${file.name}” is empty.`, { error: true });
        continue;
      }
      const u = { name: file.name, p: 0, checking: true };
      s.uploads.push(u);
      paintUploads();
      // Is this exact file (by its contents, not its name) already in the Asset Library, or on a request you can see?
      // Ask before uploading it again (no duplicates). A library match comes first: the default is to reference it.
      const sha = await sha256Of(file);
      const { matches: found, library } = await checkFile(sha);
      if (hasLibraryMatch(library)) {
        const choice = await libraryChoice(file, library);
        if (choice === 'library') {
          try {
            const before = new Set(s.files.map((f) => f.id));
            const d = await useLibraryAsset(r.ref, sha, library);
            s.files = d.files.filter((f) => f.kind === 'reference');
            s.uploads = s.uploads.filter((x) => x !== u);
            paintUploads();
            paintFiles();
            renderSide();
            const added = s.files.find((f) => !before.has(f.id));
            if (added && list.length === 1) form.querySelector(`#fp-${CSS.escape(added.id)}`)?.focus();
            continue;
          } catch (e) {
            toast(`${e.message} Uploading your file instead.`, { error: true, timeout: 8000 });
          }
        } else if (choice === null) {
          s.uploads = s.uploads.filter((x) => x !== u);
          paintUploads();
          continue;
        }
      } else if (found.length && !(await confirmDuplicate(file, found))) {
        s.uploads = s.uploads.filter((x) => x !== u);
        paintUploads();
        continue;
      }
      u.checking = false;
      paintUploads();
      try {
        const d = await upload(r.ref, file, {
          sha256: sha,
          kind: 'reference',
          onProgress: (p) => {
            u.p = p;
            paintUploads();
          },
        });
        const before = new Set(s.files.map((f) => f.id));
        s.files = d.files.filter((f) => f.kind === 'reference');
        s.uploads = s.uploads.filter((x) => x !== u);
        paintUploads();
        paintFiles();
        renderSide();
        // Ask why it's here straight away.
        const added = s.files.find((f) => !before.has(f.id));
        if (added && list.length === 1) form.querySelector(`#fp-${CSS.escape(added.id)}`)?.focus();
      } catch (e) {
        u.error = e.message;
        paintUploads();
        setTimeout(() => {
          s.uploads = s.uploads.filter((x) => x !== u);
          paintUploads();
        }, 8000);
      }
    }
  }
  /** "We already have this file": a small preview of where it is (only requests you can open), then your choice. */
  async function confirmDuplicate(file, matches) {
    const here = matches.find((m) => m.ref === r.ref);
    const v = await dialog({
      title: here ? 'This file is already attached' : 'We already have this file',
      text: here
        ? `“${file.name}” is already attached to this request. Upload it again anyway?`
        : `“${file.name}” is the same file as one already uploaded. You can link to that request instead, or upload it again.`,
      body: html`<ul class="dup-list">
        ${matches.map(
          (m) =>
            html`<li class="dup">
              ${m.image ? html`<img class="thumb" src="/api/files/${m.id}?inline=1" alt="" loading="lazy" />` : html`<span class="thumb ico">${icon('file', 20)}</span>`}
              <span class="dup-txt"
                ><strong>${m.name}</strong
                ><span class="small muted"
                  >${m.ref === r.ref ? 'On this request' : html`On <a href="/requests/${m.ref}" target="_blank" rel="noopener">${m.ref}</a> · ${m.title}`}
                  · ${m.mine ? 'added by you' : 'added by someone else'} ${ago(m.created_at)}</span
                ></span
              >
            </li>`,
        )}
      </ul>`,
      confirm: 'Upload anyway',
      cancel: 'Don’t upload',
    });
    return v !== null;
  }
  const paintUploads = () => {
    const el = form.querySelector('[data-uploads]');
    if (el) el.innerHTML = String(uploadsHtml());
  };
  const paintFiles = () => {
    const el = form.querySelector('[data-files]');
    if (el) el.innerHTML = String(filesListHtml());
  };

  // ----------------------------------------------------------------- describe it in your own words
  // The person writes a paragraph; the Worker suggests answers from it (Workers AI when available, a simple local
  // pass otherwise) and they confirm, edit or skip each one. Nothing is filled in without their click.
  /** "Suggest answers" under the "In your own words" box: drafts answers to the other questions from that text. */
  function assistHtml() {
    const a = s.assist;
    const pending = a ? a.suggestions.filter((x) => x.state === 'new') : [];
    return html`<div class="assist-inline" data-assist>
      <div class="assist-actions">
        <button type="button" class="btn" data-assist-run>${icon('sparkle', 16)}Suggest answers from this</button>
        <span class="tiny muted"
          >${assistAi === false ? 'Suggestions come from your own words only.' : 'Suggestions are drafted by AI from your words only, never added facts. You check each one.'}</span
        >
      </div>
      ${
        a
          ? html`<div class="suggestions" aria-live="polite">
              <div class="spread">
                <p class="small">
                  <strong
                    >${a.suggestions.length ? `${plural(a.suggestions.length, 'suggestion')} from your words` : 'No answers found in that text yet. Add a little more detail, or answer below.'}</strong
                  >${a.ai ? '' : html`<span class="tiny muted"> (without AI)</span>`}
                </p>
                ${pending.length > 1 ? html`<button type="button" class="btn sm" data-sg-all>${icon('check', 16)}Use all</button>` : ''}
              </div>
              ${s.assistNote ? html`<p class="assist-note small" role="status">${icon('check', 14)}${s.assistNote}</p>` : ''}
              <ul class="sg-list">
                ${a.suggestions.map((x) => {
                  const f =
                    x.field === 'title' ? { id: 'title', label: 'Short name', type: 'text' } : allFields.find((y) => y.id === x.field);
                  if (!f) return '';
                  const shown = x.field === 'title' ? x.value : formatAnswer(f, x.value);
                  return html`<li class="sg ${x.state}">
                    <div class="sg-q small muted">${f.label}</div>
                    <div class="sg-v">${shown}</div>
                    ${
                      x.state === 'new'
                        ? html`<div class="sg-btns">
                            <button
                              type="button"
                              class="btn sm primary"
                              data-sg="${x.field}"
                              data-sg-do="use"
                              aria-label="Use suggestion for ${f.label}"
                            >
                              Use
                            </button>
                            <button
                              type="button"
                              class="btn sm"
                              data-sg="${x.field}"
                              data-sg-do="edit"
                              aria-label="Use and edit suggestion for ${f.label}"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              class="btn sm ghost"
                              data-sg="${x.field}"
                              data-sg-do="skip"
                              aria-label="Skip suggestion for ${f.label}"
                            >
                              Skip
                            </button>
                          </div>`
                        : html`<span class="sg-state tiny">${x.state === 'used' ? html`${icon('check', 14)}Used` : 'Skipped'}</span>`
                    }
                  </li>`;
                })}
              </ul>
            </div>`
          : ''
      }
    </div>`;
  }
  let assistAi = null;
  api
    .get('/api/assist')
    .then((d) => (assistAi = !!d.ai))
    .catch(() => (assistAi = false));
  async function runAssist(btn) {
    const text = (s.brief.objective || '').trim();
    if (text.length < 15) {
      toast('Write a sentence or two first.', { error: true });
      return form.querySelector('#f-objective')?.focus();
    }
    btn.disabled = true;
    btn.innerHTML = String(html`<span class="spinner"></span>Reading your words…`);
    try {
      const d = await api.post('/api/assist/brief', { type_id: type.id, text, answers: s.brief });
      const list = d.suggestions.map((x) => ({ ...x, state: 'new' }));
      if (d.title && s.title.trim().length < 3) list.unshift({ field: 'title', value: d.title, state: 'new' });
      s.assist = { ai: d.ai, suggestions: list };
      s.assisted = d.ai ? 'ai' : 'local';
      scheduleSave();
    } catch (e) {
      toast(e.message, { error: true });
    }
    rerenderKeepFocus();
    form.querySelector('.sg.new button, .suggestions')?.focus?.();
  }
  function applySuggestion(x) {
    if (x.field === 'title') s.title = String(x.value);
    else s.brief[x.field] = x.value;
    if (Array.isArray(x.value) && allFields.find((f) => f.id === x.field)?.type === 'links') s.linkRows[x.field] = [...x.value];
    delete s.errors[x.field];
    x.state = 'used';
  }
  function onSuggestion(field, what) {
    const x = s.assist?.suggestions.find((y) => y.field === field);
    if (!x) return;
    if (what === 'skip') x.state = 'skipped';
    else applySuggestion(x);
    scheduleSave();
    renderSide();
    if (what === 'edit') {
      const step = fieldStep(field);
      if (step === s.step) {
        rerenderKeepFocus();
        return focusField(field);
      }
      return go(step, field);
    }
    rerenderKeepFocus();
    (form.querySelector('.sg.new button') || form.querySelector('[data-assist-run]'))?.focus();
  }
  function useAllSuggestions() {
    for (const x of s.assist?.suggestions || []) if (x.state === 'new') applySuggestion(x);
    scheduleSave();
    renderSide();
    s.assistNote = 'All suggestions added. Check them in the questions below.';
    rerenderKeepFocus();
    form.querySelector('#f-title')?.focus();
  }
  function closeEditInPlace() {
    const i = s.editing;
    const errs = stepErrors(i);
    for (const k of Object.keys(s.errors)) if (fieldStep(k) === i) delete s.errors[k];
    Object.assign(s.errors, errs);
    if (Object.keys(errs).length) {
      renderBody();
      return focusField(Object.keys(errs)[0]);
    }
    s.editing = null;
    renderBody();
    renderSteps();
    renderSide();
    if (isDraft && s.dirty) queueSave();
    const sec = {
      [SI.goal]: 'goal',
      [SI.details]: 'deliverables',
      [SI.message]: 'message',
      [SI.timing]: 'timing',
      [SI.references]: 'references',
    }[i];
    main.querySelector(`[data-sec="${sec}"] [data-edit-step]`)?.focus();
  }

  // ----------------------------------------------------------------- summary step
  function reviewHtml() {
    const errs = allErrors();
    const nErr = Object.keys(errs).length;
    if (s.editing !== null && s.editing !== undefined) return editInPlaceHtml();
    return html`${
        nErr
          ? html`<div class="err-summary" role="alert">
              ${icon('alert', 18)}
              <p>
                ${nErr === 1 ? 'One answer needs a look before you submit.' : `${nErr} answers need a look before you submit.`} They’re
                marked below.
              </p>
            </div>`
          : ''
      }
      ${releaseSummaryHtml(errs)}
      ${briefDoc(type, {
        title: s.title,
        project: s.projects.find((p) => p.ref === s.project)?.name || '',
        brief: s.brief,
        due_date: s.due_date,
        priority: s.priority,
        approver: approverShown(),
        needsApproval,
        watchers: s.watchers,
        files: s.files,
        names,
        errors: errs,
        editable: true,
        requester: store.profile
          ? {
              name: store.profile.name.value,
              title: store.profile.title.value,
              vertical: store.profile.vertical.value,
              department: store.profile.department.value,
              region: store.profile.needs_region ? store.profile.region.value : '',
              manager: store.profile.manager_email.value,
            }
          : null,
      })}
      <div class="what-next">
        <h3 class="h-small">After you submit</h3>
        <ol class="next-steps compact">
          ${nextSteps()}
        </ol>
      </div>`;
  }
  // The media release on the summary: where it stands, and a way back to it.
  function releaseSummaryHtml(errs) {
    const rl = relLocal();
    if (!rl.needed) return '';
    const err = errs.media_release;
    return html`<div class="rel-summary ${err ? 'bad' : ''}" data-field="media_release">
      <div>
        <p><strong>Media release</strong> ${releaseChip(rl.state)}</p>
        <p class="small ${err ? 'bad-text' : 'muted'}">
          ${err || (rl.none ? `No identifiable people or private locations: “${rl.none_reason || ''}”` : `${rl.count} signed release${rl.count === 1 ? '' : 's'} added. Marketing checks ${rl.count === 1 ? 'it' : 'them'} before work starts.`)}
        </p>
      </div>
      <button type="button" class="btn sm" data-fix-release>${icon('edit', 16)}${err ? 'Add it' : 'Change'}</button>
    </div>`;
  }
  // Editing one section of the summary in place: that step's questions, then "Done" back to the summary.
  function editInPlaceHtml() {
    const i = s.editing;
    const inner =
      i === SI.goal
        ? html`<div class="fields">${titleField()}${stepQs(SI.goal).map(fieldHtml)}</div>`
        : i === SI.timing
          ? timingHtml()
          : i === SI.references
            ? filesHtml()
            : i === SI.details
              ? html`${stepFields(i)}${relUi.render({ error: s.errors.media_release || '' })}`
              : stepFields(i);
    return html`<section class="edit-in-place" aria-labelledby="eip-h">
      <div class="bd-head">
        <h3 id="eip-h" tabindex="-1">${icon('edit', 18)}Editing: ${STEPS[i].label}</h3>
        <button type="button" class="btn sm primary" data-edit-done>${icon('check', 16)}Done</button>
      </div>
      ${inner}
    </section>`;
  }
  const strengthWord = (n) => (n >= 80 ? 'Great brief' : n >= 55 ? 'Good brief' : n >= 30 ? 'Getting there' : 'Just started');
  function nextSteps() {
    const steps = [
      needsApproval
        ? `${approverShown() && EMAIL_RE.test(approverShown()) ? nameOf(approverShown(), names) : 'Your approver'} approves it (they get an email)`
        : 'It goes straight to the marketing team',
      'Marketing picks it up and gives you an estimated date',
      'Questions and drafts come to you here',
      'You review the work and accept it',
    ];
    return html`${steps.map((t, i) => html`<li><span class="ns-dot">${i + 1}</span>${t}</li>`)}`;
  }

  // ----------------------------------------------------------------- brief strength: one compact line, tips on request
  // A nice-to-have, not the page's main content: a small meter and "What would make it stronger" (1–3 nudges that jump to the question).
  let tipsOpen = false;
  function renderSide() {
    const sc = score();
    const tone = sc.score >= 80 ? 'great' : sc.score >= 55 ? 'good' : 'low';
    side.innerHTML = String(
      html`<div class="strength-line ${tone}">
          <span class="small"><strong>${strengthWord(sc.score)}</strong></span>
          <span class="mini-bar" role="meter" aria-label="Brief strength" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${sc.score}"
            ><span style="--w:${sc.score}%"></span
          ></span>
          ${
            sc.tips.length
              ? html`<button type="button" class="link-btn small" data-tips aria-expanded="${tipsOpen}" aria-controls="brief-tips">
                  ${tipsOpen ? 'Hide' : `What would make it stronger (${sc.tips.length})`}
                </button>`
              : html`<span class="small muted">Marketing has what they need</span>`
          }
          ${isDraft ? html`<button type="button" class="link-btn small change-type" data-change-type>Change type</button>` : ''}
        </div>
        ${
          tipsOpen && sc.tips.length
            ? html`<ul class="tips compact" id="brief-tips">
                ${sc.tips.map(
                  (t) =>
                    html`<li>
                      <button type="button" class="tip" data-fix="${t.field}">${icon('arrowRight', 14)}<span>${t.text}</span></button>
                    </li>`,
                )}
              </ul>`
            : ''
        }`,
    );
  }

  // ----------------------------------------------------------------- navigation
  function go(i, focusId) {
    const fromBar = !!document.activeElement?.closest?.('[data-steps]');
    s.step = Math.max(0, Math.min(STEPS.length - 1, i));
    s.reached = Math.max(s.reached, s.step);
    s.editing = null;
    renderSteps();
    renderBody();
    renderSide();
    if (focusId) focusField(focusId);
    else {
      main
        .querySelector('.wiz-head')
        .scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      // From the step bar, focus stays on the step you picked (arrow keys keep working); otherwise the step's heading.
      if (fromBar) main.querySelector(`[data-steps] [data-goto="${s.step}"]`)?.focus({ preventScroll: true });
      else main.querySelector('#step-h')?.focus({ preventScroll: true });
    }
    if (isDraft && s.dirty) queueSave();
  }
  function focusField(id) {
    const step = fieldStep(id);
    // From the summary, fix an answer in place (that section opens for editing) instead of leaving the summary.
    if (s.step === SI.summary && step !== SI.summary && s.editing !== step) {
      s.editing = step;
      renderBody();
    } else if (s.step !== SI.summary && step !== s.step) return go(step, id);
    const el =
      (id.startsWith('file-') && form.querySelector(`#fp-${CSS.escape(id.slice(5))}`)) ||
      form.querySelector(`#f-${CSS.escape(id)}`) ||
      form.querySelector(`[data-f="${id}"]`) ||
      form.querySelector(`[data-field="${id}"] input, [data-field="${id}"] select, [data-field="${id}"] textarea`) ||
      form.querySelector(`[data-field="${id}"] label`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    el.focus({ preventScroll: true });
  }
  function rerenderKeepFocus() {
    const a = document.activeElement;
    const id = a && form.contains(a) ? a.id : null;
    const sel =
      a && 'selectionStart' in a
        ? (() => {
            try {
              return [a.selectionStart, a.selectionEnd];
            } catch {
              return null;
            }
          })()
        : null;
    const val = a && (a.type === 'radio' || a.type === 'checkbox') ? a.value : null;
    const f = a?.dataset?.f;
    renderBody(false);
    let el = id ? form.querySelector(`#${CSS.escape(id)}`) : null;
    if (!el && f && val !== null) el = form.querySelector(`[data-f="${f}"][value="${CSS.escape(val)}"]`);
    if (el) {
      el.focus({ preventScroll: true });
      if (sel && 'setSelectionRange' in el)
        try {
          el.setSelectionRange(sel[0], sel[1]);
        } catch {}
    }
  }

  // ----------------------------------------------------------------- events
  function onInput(e) {
    const t = e.target;
    if (t.dataset.f) {
      const f = allFields.find((x) => x.id === t.dataset.f);
      if (!f) return;
      if (f.type === 'quantity' && t.dataset.part === 'unknown') {
        // "Unknown" clears and disables the number; unticking it puts the cursor back in the box.
        const n = form.querySelector(`[data-f="${f.id}"][data-part="n"]`);
        if (n) {
          n.disabled = t.checked;
          if (t.checked) n.value = '';
          n.placeholder = t.checked ? '' : 'e.g. 500';
          if (!t.checked && e.type === 'change') n.focus();
        }
        form.querySelector(`[data-field="${f.id}"] .qty-old`)?.remove();
      }
      const v = readField(f);
      if (v === undefined) delete s.brief[f.id];
      else s.brief[f.id] = v;
      if (f.regionDefault) s.regionDefaulted = false;
      if (s.errors[f.id] && !fieldError(f, v)) setFieldError(f.id, '');
      if (f.maxLength) {
        const c = form.querySelector(`[data-count="${f.id}"]`);
        if (c) c.textContent = `${(t.value || '').length} / ${f.maxLength}`;
      }
      if (f.type === 'daterange' && t.dataset.part === 'start') {
        const end = form.querySelector(`[data-f="${f.id}"][data-part="end"]`);
        if (end) end.min = t.value || today;
      }
      scheduleSave();
      renderSide();
      paintTips();
      const relNow = mediaReleaseNeeded(type, s.brief).needed;
      if (e.type === 'change' && (deps.has(f.id) || relNow !== relWas)) rerenderKeepFocus();
      relWas = relNow;
      return;
    }
    const top = t.dataset.top;
    if (!top) return;
    if (top === 'title') {
      s.title = t.value;
      if (s.errors.title && t.value.trim().length >= 3) setFieldError('title', '');
    } else if (top === 'due_date') {
      s.due_date = t.value;
      if (e.type === 'change') {
        delete s.errors.due_date;
        rerenderKeepFocus();
      }
    } else if (top === 'priority') s.priority = t.value;
    else if (top === 'department') s.department = t.value;
    else if (top === 'approver') {
      s.approver = t.value.trim().toLowerCase();
      delete s.errors.approver_email;
      const chip = form.querySelector('[data-approver-chip]');
      if (chip) chip.innerHTML = String(approverChip());
      // Their manager, kept on their profile while we don't know one (a change later is a suggestion an admin approves).
      if (e.type === 'change' && EMAIL_RE.test(s.approver) && s.approver !== me.email && !approverNotAllowed(s.approver))
        if (!store.profile?.manager_email?.value) saveProfileFields({ manager_email: s.approver }).catch(() => {});
    }
    scheduleSave();
    renderSide();
    paintTips();
  }
  let relWas = mediaReleaseNeeded(type, s.brief).needed;
  form.addEventListener('input', onInput);
  form.addEventListener('change', onInput);
  relUi.wire(form);
  // Picked from the Yondr directory (people-picker.js): learn the name; a picked follower is added straight away.
  form.addEventListener('people:select', (e) => {
    const { email, name } = e.detail || {};
    if (email && name && !names[email]) names[email] = name;
    if (e.target.id === 'f-approver_email') {
      form.querySelector('[data-approver-chip]').innerHTML = String(approverChip());
      if (approverNotAllowed(email)) setFieldError('approver_email', NOT_APPROVER);
      renderSide();
    } else if (e.target.id === 'f-watch') addWatcher();
  });

  // Validate on blur.
  form.addEventListener('focusout', (e) => {
    const t = e.target;
    if (t.dataset.f) {
      const group = t.closest('[data-field]');
      if (group && group.contains(e.relatedTarget)) return;
      const f = allFields.find((x) => x.id === t.dataset.f);
      // On leaving a field, check what was typed; "this one is needed" waits for Continue (don't scold an empty field).
      if (f && f.type !== 'cards' && f.type !== 'multi' && (s.brief[f.id] !== undefined || s.errors[f.id]))
        setFieldError(f.id, fieldError(f, s.brief[f.id]));
    } else if (t.dataset.top === 'title' && s.title && s.title.trim().length < 3) setFieldError('title', 'Give the request a short name.');
    else if (t.dataset.top === 'approver' && s.approver && !EMAIL_RE.test(s.approver))
      setFieldError('approver_email', 'Type their name and pick them from the list, or enter their full email address.');
    else if (t.dataset.top === 'approver' && approverNotAllowed(s.approver)) setFieldError('approver_email', NOT_APPROVER);
  });

  form.addEventListener('click', async (e) => {
    const b = e.target.closest('button, [data-goto]');
    if (!b) return;
    if (b.dataset.goto !== undefined) return go(Number(b.dataset.goto));
    if (b.dataset.fix) return focusField(b.dataset.fix);
    if ('createProject' in b.dataset) return createProject();
    if ('cancelProject' in b.dataset) {
      s.newProject = false;
      rerenderKeepFocus();
      return form.querySelector('#f-project')?.focus();
    }
    if (b.dataset.editStep) {
      s.editing = SI[b.dataset.editStep];
      renderBody();
      return main.querySelector('#eip-h')?.focus();
    }
    if ('editDone' in b.dataset) return closeEditInPlace();
    if ('fixRelease' in b.dataset) {
      s.editing = SI.details;
      renderBody();
      return (
        form.querySelector('#media-release')?.scrollIntoView({ block: 'start' }),
        form.querySelector('#media-release input')?.focus()
      );
    }
    if ('profileConfirm' in b.dataset) return confirmProfile(b);
    if ('suggestManager' in b.dataset) {
      s.pcOpen = true;
      s.mgrOpen = true;
      go(SI.goal);
      return form.querySelector('#mgr-new')?.focus();
    }
    if ('pcToggle' in b.dataset) {
      s.pcOpen = !s.pcOpen;
      if (!s.pcOpen) s.mgrOpen = false;
      rerenderKeepFocus();
      return form.querySelector('[data-pc-toggle]')?.focus();
    }
    if (b.dataset.clearMulti) {
      delete s.brief[b.dataset.clearMulti];
      s.regionDefaulted = false;
      scheduleSave();
      rerenderKeepFocus();
      renderSide();
      return form.querySelector(`[data-f="${b.dataset.clearMulti}"]`)?.focus();
    }
    if (b.dataset.tipFix) return focusField(b.dataset.tipFix);
    if ('allAud' in b.dataset) {
      s.allAudiences = true;
      rerenderKeepFocus();
      return form.querySelector('[data-field="audience"] .chips:last-of-type input')?.focus();
    }
    if ('assistRun' in b.dataset) return runAssist(b);
    if (b.dataset.sg) return onSuggestion(b.dataset.sg, b.dataset.sgDo);
    if ('sgAll' in b.dataset) return useAllSuggestions();
    if ('back' in b.dataset) return go(s.step - 1);
    if (b.dataset.useDate) {
      s.due_date = b.dataset.useDate;
      delete s.errors.due_date;
      scheduleSave();
      renderBody();
      renderSide();
      return focusField('due_date');
    }
    if (b.dataset.linkAdd) {
      const id = b.dataset.linkAdd;
      s.linkRows[id] = [...(s.linkRows[id] || ['']), ''];
      rerenderKeepFocus();
      const rows = form.querySelectorAll(`[data-f="${id}"]`);
      rows[rows.length - 1]?.focus();
      return;
    }
    if (b.dataset.linkDel) {
      const [id, i] = b.dataset.linkDel.split(':');
      const rows = s.linkRows[id] || [];
      rows.splice(Number(i), 1);
      const v = rows.map((x) => x.trim()).filter(Boolean);
      if (v.length) s.brief[id] = v;
      else delete s.brief[id];
      scheduleSave();
      rerenderKeepFocus();
      form.querySelector(`[data-f="${id}"]`)?.focus();
      return renderSide();
    }
    if ('watchAdd' in b.dataset) return addWatcher();
    if (b.dataset.watchDel) {
      try {
        const d = await api.del(`/api/requests/${r.ref}/watchers?email=${encodeURIComponent(b.dataset.watchDel)}`);
        s.watchers = d.watchers;
        form.querySelector('[data-watchers]').innerHTML = String(watchersHtml());
        form.querySelector('#f-watch')?.focus();
      } catch (err) {
        toast(err.message, { error: true });
      }
      return;
    }
    if (b.dataset.fileDel) {
      try {
        const d = await api.del(`/api/files/${b.dataset.fileDel}`);
        s.files = d.files.filter((f) => f.kind === 'reference');
        paintFiles();
        renderSide();
        toast('File removed.');
      } catch (err) {
        toast(err.message, { error: true });
      }
      return;
    }
    if ('savechanges' in b.dataset && b.type === 'button') return saveChanges(false);
  });
  form.addEventListener('keydown', (e) => {
    if (e.target.id === 'f-watch' && e.key === 'Enter') {
      e.preventDefault();
      addWatcher();
    }
  });
  async function addWatcher() {
    const input = form.querySelector('#f-watch');
    const email = input.value.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      toast('Enter a Yondr email address.', { error: true });
      return input.focus();
    }
    try {
      const d = await api.post(`/api/requests/${r.ref}/watchers`, { email });
      s.watchers = d.watchers;
      Object.assign(names, d.names);
      form.querySelector('[data-watchers]').innerHTML = String(watchersHtml());
      input.value = '';
      input.focus();
    } catch (err) {
      toast(err.message, { error: true });
    }
  }

  // Drag and drop.
  form.addEventListener('dragover', (e) => {
    const dz = e.target.closest('[data-drop]');
    if (!dz) return;
    e.preventDefault();
    dz.classList.add('over');
  });
  form.addEventListener('dragleave', (e) => e.target.closest('[data-drop]')?.classList.remove('over'));
  form.addEventListener('drop', (e) => {
    const dz = e.target.closest('[data-drop]');
    if (!dz) return;
    e.preventDefault();
    dz.classList.remove('over');
    addFiles([...(e.dataTransfer?.files || [])]);
  });
  form.addEventListener('change', (e) => {
    if (e.target.matches('[data-file-input]')) {
      addFiles([...e.target.files]);
      e.target.value = '';
    }
  });

  main.querySelector('[data-steps]').addEventListener('click', (e) => {
    const b = e.target.closest('[data-goto]');
    if (b) go(Number(b.dataset.goto));
  });
  // Arrow keys, Home and End move between the steps; Enter or Space opens one (they're buttons).
  main.querySelector('[data-steps]').addEventListener('keydown', (e) => {
    const btns = [...main.querySelectorAll('[data-steps] [data-goto]')];
    const i = btns.indexOf(document.activeElement);
    if (i < 0) return;
    const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: btns.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    btns[(to + btns.length) % btns.length].focus();
  });
  side.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if ('tips' in b.dataset) {
      tipsOpen = !tipsOpen;
      renderSide();
      return side.querySelector('[data-tips]')?.focus();
    }
    if (b.dataset.fix) return focusField(b.dataset.fix);
    if ('changeType' in b.dataset) {
      const v = await dialog({
        title: 'Change the type of request?',
        text: 'Each kind of work has its own questions, so you’ll start a new brief. This one stays in your drafts (delete drafts from My requests → Drafts).',
        confirm: 'Choose another type',
      });
      if (v === null) return;
      await queueSave();
      ctx.navigate('/new');
    }
  });

  // Continue / submit.
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (s.step < STEPS.length - 1) {
      const errs = stepErrors(s.step);
      // Clear old errors for this step, then show the current ones.
      for (const k of Object.keys(s.errors)) if (fieldStep(k) === s.step) delete s.errors[k];
      Object.assign(s.errors, errs);
      if (Object.keys(errs).length) {
        renderBody();
        renderSteps();
        return focusField(Object.keys(errs)[0]);
      }
      return go(s.step + 1);
    }
    if (!isDraft) return saveChanges(r.status === 'rejected');
    await submit();
  });

  function applyServerErrors(errs) {
    s.errors = { ...errs };
    const first = Object.keys(errs).sort((a, b) => fieldStep(a) - fieldStep(b))[0];
    go(fieldStep(first), first);
  }

  async function submit() {
    const errs = allErrors();
    if (Object.keys(errs).length) {
      s.errors = errs;
      renderBody();
      renderSteps();
      const first = Object.keys(errs).sort((a, b) => fieldStep(a) - fieldStep(b))[0];
      toast('A few answers need a look first.', { error: true });
      return go(fieldStep(first), first);
    }
    const btn = form.querySelector('[data-submit]');
    btn.disabled = true;
    btn.innerHTML = String(html`<span class="spinner"></span>Submitting…`);
    try {
      s.dirty = true;
      await queueSave();
      if (s.saveState === 'error') throw new ApiError(400, s.saveError);
      const d = await api.post(`/api/requests/${r.ref}/actions/submit`, {});
      s.dirty = false;
      cleanup();
      ctx.refreshCounts?.();
      ctx.navigate(`/requests/${d.request.ref}/submitted`, { replace: true });
    } catch (err) {
      btn.disabled = false;
      renderFoot();
      if (err.status === 422 && err.data?.errors) {
        toast(err.message, { error: true });
        applyServerErrors(err.data.errors);
      } else toast(err.message, { error: true });
    }
  }

  async function saveChanges(resubmit) {
    const errs = resubmit ? allErrors() : { ...stepErrors(SI.goal), ...stepErrors(SI.details), ...stepErrors(SI.message) };
    if (Object.keys(errs).length) {
      s.errors = errs;
      const first = Object.keys(errs).sort((a, b) => fieldStep(a) - fieldStep(b))[0];
      toast('A few answers need a look first.', { error: true });
      return go(fieldStep(first), first);
    }
    const btns = form.querySelectorAll('[data-savechanges], [data-resubmit]');
    btns.forEach((b) => (b.disabled = true));
    try {
      const p = payloadForSave();
      await api.patch(`/api/requests/${r.ref}`, p);
      s.dirty = false;
      if (resubmit) await api.post(`/api/requests/${r.ref}/actions/resubmit`, {});
      cleanup();
      toast(resubmit ? `${r.ref} resubmitted for approval.` : 'Changes saved. Everyone involved can see them.');
      ctx.refreshCounts?.();
      ctx.navigate(`/requests/${r.ref}`);
    } catch (err) {
      btns.forEach((b) => (b.disabled = false));
      if (err.status === 422 && err.data?.errors) applyServerErrors(err.data.errors);
      toast(err.message, { error: true });
    }
  }

  let cleaned = false;
  function cleanup() {
    if (cleaned) return;
    cleaned = true;
    clearInterval(savedTicker);
    clearInterval(activeTicker);
    ['keydown', 'pointerdown', 'input', 'scroll'].forEach((ev) => document.removeEventListener(ev, markUse, { capture: true }));
    document.removeEventListener('keydown', onShortcut);
    window.removeEventListener('beforeunload', beforeUnload);
    window.removeEventListener('scroll', onScroll);
    if (isDraft && (s.dirty || timer)) queueSave();
  }

  // Start on the first step with something missing when resuming a draft with content.
  // Keyboard: Ctrl/Cmd+Enter continues (or submits) from anywhere, Alt+← goes back, Esc closes what's open.
  function onShortcut(e) {
    if (document.querySelector('dialog[open]')) return;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (s.editing !== null) return closeEditInPlace();
      return form.requestSubmit(form.querySelector('[data-next], [data-submit], [data-resubmit], [type="submit"]'));
    }
    if (e.key === 'ArrowLeft' && e.altKey && s.step > 0) {
      e.preventDefault();
      return go(s.step - 1);
    }
    if (e.key === 'Escape') {
      if (s.editing !== null) return closeEditInPlace();
    }
  }
  document.addEventListener('keydown', onShortcut);
  form.addEventListener('change', (e) => {
    if (!e.target.matches('[data-project]')) return;
    if (e.target.value === '__new') {
      s.newProject = true;
      rerenderKeepFocus();
      return form.querySelector('#f-pname')?.focus();
    }
    s.newProject = false;
    setProject(e.target.value).then(() => rerenderKeepFocus());
  });
  // Enter in the new project's fields creates it (it must not move to the next step).
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && e.target.closest('.new-project')) {
      e.preventDefault();
      createProject();
    }
  });
  // Enter in a people field picks from the directory list; it must not move to the next step.
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && e.target.matches('input[data-people]')) e.preventDefault();
  });

  // Resuming a draft with answers: start on the first step with something missing.
  renderSaveState();
  if (isDraft && Object.keys(s.brief).some((k) => k !== 'own_words' && !k.startsWith('_') && k !== 'region')) {
    const firstIncomplete = STEPS.slice(0, SI.summary).findIndex((_, i) => Object.keys(stepErrors(i)).length);
    s.step = firstIncomplete === -1 ? SI.summary : firstIncomplete;
    s.reached = s.step;
  }
  renderSteps();
  renderBody();
  renderSide();
  if (isDraft && s.dirty) scheduleSave(); // a migrated or pre-filled draft is saved straight away
  if (s.step === 0) main.querySelector(s.title ? '#f-objective' : '#f-title')?.focus({ preventScroll: true });
  return cleanup;
}

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// =================================================================== after submitting
// What happens next, who acts next, when they'll hear back, and a link to track it. Route /requests/:ref/submitted.
async function submitted(main, ctx, ref) {
  main.innerHTML = String(spinner());
  const d = await api.get(`/api/requests/${encodeURIComponent(ref)}`);
  const r = d.request;
  if (r.status === 'draft') return ctx.navigate(`/requests/${r.ref}/edit`, { replace: true });
  const names = d.names || {};
  const approval = r.status === 'pending_approval';
  setTitle(`${r.ref} submitted`);
  main.innerHTML = String(
    html`<div class="page narrow done-page">
      <section class="done-card rise" aria-labelledby="done-h">
        <span class="done-ico" aria-hidden="true">${icon('check', 30)}</span>
        <p class="eyebrow">${r.ref} · ${r.type_name}</p>
        <h1 id="done-h" tabindex="-1">Your request is in</h1>
        <p class="lede">
          ${
            approval
              ? html`<strong>${nameOf(r.approver_email, names)}</strong> has been asked to approve it, by email and here.`
              : html`It went straight to the marketing team.`
          }
          You’ll get a notification at every step.
        </p>
        ${trackerHtml(r, { names, me: store.me })}
        <h2 class="h-small">What happens next</h2>
        <ol class="next-steps">
          ${
            approval
              ? html`<li>
                  <span class="ns-dot">1</span>${nameOf(r.approver_email, names)} approves it. If it waits more than 2 working days, they
                  get a reminder.
                </li>`
              : ''
          }
          <li><span class="ns-dot">${approval ? 2 : 1}</span>Marketing picks it up and gives you an estimated delivery date.</li>
          <li>
            <span class="ns-dot">${approval ? 3 : 2}</span>If they have a question, it shows up on your home page as “Waiting on you”.
          </li>
          <li><span class="ns-dot">${approval ? 4 : 3}</span>You review the work, ask for changes or accept it.</li>
        </ol>
        <div class="btn-row">
          <a class="btn primary lg" href="/requests/${r.ref}" data-link>${icon('eye', 18)}Track this request</a>
          <a class="btn lg" href="/" data-link>${icon('plus', 18)}Make another request</a>
        </div>
      </section>
    </div>`,
  );
  main.querySelector('#done-h')?.focus({ preventScroll: true });
}

// A title hint. Types can set `titleExample` in the catalog; otherwise a generic pattern.
function placeholderTitle(type) {
  return type.titleExample || `${type.name} for <audience, event or campaign>`;
}
