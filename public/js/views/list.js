// Request lists: Mine (incl. drafts), To approve, Following, Assigned to me and All requests (marketing).
// Filters live in the URL (?scope=&q=&status=&type=&sort=) so a filtered list can be shared or bookmarked.
// The approvals tab shows richer cards with inline Approve / Decline.

import { api } from '../lib/api.js';
import { store, isMarketing } from '../lib/store.js';
import {
  html,
  icon,
  requestRow,
  statusBadge,
  person,
  dueLabel,
  priorityLabel,
  dialog,
  toast,
  empty,
  spinner,
  debounce,
  setTitle,
  nameOf,
  ago,
  plural,
} from '../lib/ui.js';
import { STATUSES, nextAction } from '../shared/workflow.js';
import { CATEGORIES, TYPES, TYPE_BY_ID } from '../shared/catalog.js';
import { GROUPS, groupOf, stageTagHtml } from '../lib/brief-ui.js';

const DECIDED = [
  'final_review',
  'approved',
  'in_progress',
  'in_review',
  'on_hold',
  'needs_info',
  'completed',
  'cancelled',
  'rejected',
  'vetoed',
];

function tabsFor() {
  const t = [{ id: 'mine', label: 'Mine', href: '/requests?scope=mine' }];
  if (store.me.is_approver || store.me.final_reviewer || store.counts.approvals)
    t.push({
      id: 'approvals',
      label: 'To approve',
      href: '/approvals',
      n: (store.counts.approvals || 0) + (store.counts.final_review || 0),
    });
  t.push({ id: 'watching', label: 'Following', href: '/requests?scope=watching' });
  if (isMarketing()) {
    t.push({ id: 'assigned', label: 'Assigned to me', href: '/requests?scope=assigned' });
    t.push({ id: 'all', label: 'All requests', href: '/requests?scope=all' });
  }
  return t;
}

const TITLES = {
  mine: ['My requests', 'Everything you’ve asked marketing for: drafts you haven’t sent yet, work in progress, and what’s been delivered.'],
  approvals: ['Approvals', 'Requests from your team waiting for your go-ahead. Approved work goes to marketing.'],
  watching: [
    'Following',
    'Other people’s requests you follow, were added to, or that are in a project you belong to. Only the requester accepts or approves them.',
  ],
  assigned: ['Assigned to me', 'Work the marketing team has given you.'],
  all: ['All requests', 'Every submitted request across Yondr.'],
  involved: ['Search results', 'Requests you’re part of.'],
};

export default async function (main, ctx) {
  let scope = ctx.params.scope || ctx.query.scope || 'mine';
  if (!TITLES[scope]) scope = 'mine';
  if ((scope === 'all' || scope === 'assigned') && !isMarketing()) scope = 'involved';
  const q = {
    q: ctx.query.q || '',
    status: ctx.query.status || '',
    type: ctx.query.type || '',
    sort: ctx.query.sort || (scope === 'approvals' ? 'due' : 'updated'),
    view: ctx.query.view || 'waiting',
    stage: ctx.query.stage || '',
    project: ctx.query.project || '',
  };
  // Projects for the project filter (yours; everyone's for marketing).
  const projects = await api
    .get(`/api/projects?scope=${isMarketing() ? 'all' : 'mine'}&status=all`)
    .then((d) => d.items)
    .catch(() => []);
  const [title, lede] = TITLES[scope];
  setTitle(title);
  const tabs = tabsFor();
  const showTabs = tabs.some((t) => t.id === scope);

  main.innerHTML = String(
    html`<div class="page">
      <div class="page-head">
        <div>
          <p class="eyebrow">Requests</p>
          <h1>${title}</h1>
          <p class="lede">${lede}</p>
        </div>
        <a class="btn lime" href="/new" data-link>${icon('plus')}New request</a>
      </div>
      ${showTabs ? html`<nav class="tabs" aria-label="Lists">${tabs.map((t) => html`<a class="tab" href="${t.href}" data-link ${t.id === scope ? html`aria-current="page"` : ''}>${t.label}${t.n ? html`<span class="n">${t.n}</span>` : ''}</a>`)}</nav>` : ''}
      ${
        scope === 'approvals'
          ? html`<div class="filters">
              <div class="seg" role="group" aria-label="Show">
                <button type="button" data-view="waiting" aria-pressed="${q.view === 'waiting'}">Waiting on me</button>
                ${
                  store.me.final_reviewer
                    ? html`<button type="button" data-view="final" aria-pressed="${q.view === 'final'}">
                        In final review${store.counts.final_review ? html` <span class="n">${store.counts.final_review}</span>` : ''}
                      </button>`
                    : ''
                }
                <button type="button" data-view="decided" aria-pressed="${q.view === 'decided'}">Decided</button>
              </div>
            </div>`
          : ''
      }
      ${scope !== 'approvals' || q.view === 'decided' ? filterBar(q, scope, projects) : ''}
      <p class="result-count small muted" data-count aria-live="polite"></p>
      <div data-results>${spinner()}</div>
    </div>`,
  );

  const results = main.querySelector('[data-results]');
  const countEl = main.querySelector('[data-count]');
  let seq = 0;

  function syncUrl() {
    const p = new URLSearchParams();
    if (scope !== 'approvals' && scope !== 'mine') p.set('scope', scope);
    for (const k of ['q', 'status', 'type', 'sort', 'view', 'stage', 'project'])
      if (q[k] && !(k === 'view' && q[k] === 'waiting') && !(k === 'sort' && q[k] === 'updated')) p.set(k, q[k]);
    const base = scope === 'approvals' ? '/approvals' : '/requests';
    const url = base + (p.toString() ? '?' + p : '');
    history.replaceState({}, '', url);
  }

  async function load() {
    const id = ++seq;
    // "Clear" shows whenever a filter is on (search, status, type, stage chip or project).
    const clear = main.querySelector('[data-filters] [data-clear]');
    if (clear) clear.hidden = !(q.q || q.status || q.type || q.stage || q.project);
    // Approvals → In final review: the final reviewer's queue (the daily veto).
    const finalView = scope === 'approvals' && q.view === 'final';
    const p = new URLSearchParams({ scope: finalView ? 'final_review' : scope, sort: q.sort, limit: '300' });
    if (q.q) p.set('q', q.q);
    if (q.type) p.set('type', q.type);
    if (q.project) p.set('project', q.project);
    if (STAGE_STATUS[q.stage]) p.set('status', STAGE_STATUS[q.stage]);
    if (finalView) p.delete('status');
    else if (scope === 'approvals')
      p.set('status', q.view === 'decided' ? (q.status && q.status !== 'open' ? q.status : DECIDED.join(',')) : 'pending_approval');
    else if (q.status === 'open') p.set('open', '1');
    else if (q.status) p.set('status', q.status);
    try {
      const d = await api.get('/api/requests?' + p);
      if (id !== seq) return;
      let items = d.items;
      // "Waiting on you" is per person: the one next step from workflow.js.
      if (q.stage === 'waiting') items = items.filter((r) => nextAction(store.me, r) && nextAction(store.me, r).kind !== 'follow_up');
      countEl.textContent = items.length ? plural(items.length, 'request') + (items.length >= 300 ? ' (showing the first 300)' : '') : '';
      if (finalView) return renderFinal(items, d.names);
      if (scope === 'approvals' && q.view !== 'decided') return renderApprovals(items, d.names);
      if (!items.length) {
        results.innerHTML = String(emptyFor(scope, q));
        return;
      }
      if (scope === 'mine' || scope === 'watching') {
        results.innerHTML = String(groupedHtml(items, d.names));
        if (location.hash === '#drafts') main.querySelector('#grp-drafts')?.scrollIntoView();
        return;
      }
      results.innerHTML = String(
        html`<div class="card req-list">
          ${items.map((r, i) => requestRow(r, { me: store.me, names: d.names, showRequester: scope !== 'mine', i }))}
        </div>`,
      );
    } catch (e) {
      if (id !== seq) return;
      results.innerHTML = String(empty('We couldn’t load this list', e.message, { art: 'alert' }));
    }
  }

  // My requests and Following: Drafts · In progress · Delivered, each request tagged with where it is.
  function groupedHtml(items, names) {
    const groups = GROUPS.filter((g) => scope === 'mine' || g.id !== 'drafts');
    return html`${groups.map((g) => {
      const list = items.filter((r) => groupOf(r) === g.id);
      return html`<section class="grp" id="grp-${g.id}" aria-labelledby="grp-${g.id}-h" data-group="${g.id}">
        <div class="grp-head">
          <h2 id="grp-${g.id}-h" tabindex="-1">${g.label} <span class="n">${list.length}</span></h2>
          <p class="small muted">${g.hint}</p>
        </div>
        ${
          list.length
            ? html`<ul class="card g-list" role="list">
                ${list.map((r) => groupRow(r, names))}
              </ul>`
            : html`<p class="grp-empty small muted">
                ${g.id === 'drafts' ? 'No drafts.' : g.id === 'progress' ? 'Nothing in progress.' : 'Nothing delivered yet.'}
              </p>`
        }
      </section>`;
    })}`;
  }
  function groupRow(r, names) {
    const draft = r.status === 'draft';
    const why =
      scope === 'watching'
        ? r.i_follow
          ? 'You follow it'
          : r.project_name
            ? `In your project ${r.project_name}`
            : ''
        : r.project_name
          ? r.project_name
          : '';
    return html`<li class="g-row" data-ref="${r.ref}">
      <span class="type-ico sm">${icon(TYPE_BY_ID[r.type_id]?.icon || 'doc', 18)}</span>
      <div class="g-main">
        <a class="g-title" href="${draft ? `/requests/${r.ref}/edit` : `/requests/${r.ref}`}" data-link>${r.title || 'Untitled request'}</a>
        <span class="g-meta small muted"
          ><span class="ref">${r.ref}</span> ·
          ${r.type_name}${scope === 'watching' ? html` · ${nameOf(r.requester_email, names)}` : ''}${why ? html` · ${icon('board', 12)}${why}` : ''}</span
        >
      </div>
      <div class="g-tags">
        ${draft ? html`<span class="due">Saved ${ago(r.updated_at)}</span>` : html`${stageTagHtml(store.me, r)}${dueLabel(r.due_date, !['completed', 'cancelled', 'in_review'].includes(r.status))}`}
      </div>
      ${
        draft
          ? html`<div class="g-acts">
              <a class="btn sm primary" href="/requests/${r.ref}/edit" data-link aria-label="Resume ${r.title || r.ref}">Resume</a>
              <button
                type="button"
                class="btn sm ghost danger-text"
                data-del-draft="${r.ref}"
                aria-label="Delete draft ${r.title || r.ref}"
              >
                ${icon('trash', 16)}Delete
              </button>
            </div>`
          : ''
      }
    </li>`;
  }
  // Deleting a draft is a double opt-in: the button, then a dialog that needs a ticked "I understand".
  results.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-del-draft]');
    if (!b) return;
    const ref = b.dataset.delDraft;
    const title = b.closest('.g-row')?.querySelector('.g-title')?.textContent || ref;
    const v = await dialog({
      title: 'Delete this draft?',
      text: `“${title}” and everything in it, answers and files, will be deleted for good. It can’t be undone.`,
      body: html`<label class="checkbox"
        ><input type="checkbox" name="sure" required /> I understand: delete this draft and its files permanently</label
      >`,
      confirm: 'Delete draft',
      tone: 'danger',
    });
    if (!v?.sure) return b.focus();
    try {
      await api.del(`/api/requests/${encodeURIComponent(ref)}?confirm=delete`);
      toast('Draft deleted.');
      ctx.refreshCounts?.();
      await load();
      main.querySelector('#grp-drafts-h')?.focus?.();
    } catch (err) {
      toast(err.message, { error: true });
    }
  });

  async function renderApprovals(items, names) {
    if (!items.length) {
      results.innerHTML = String(
        empty(
          'Nothing waiting for you',
          'When someone on your team asks for marketing work, it lands here for your approval. You’ll also get an email.',
          { art: 'checkCircle' },
        ),
      );
      return;
    }
    // Pull each brief so the decision can be made right here (approval lists are short).
    const details = await Promise.all(items.slice(0, 30).map((r) => api.get(`/api/requests/${r.ref}`).catch(() => null)));
    results.innerHTML = String(html`<div class="approvals">${items.map((r, i) => approvalCard(r, details[i], names, i))}</div>`);
  }

  // Final review: what managers approved, waiting for the window. Veto (with a reason) or approve it now.
  async function renderFinal(items, names) {
    if (!items.length) {
      results.innerHTML = String(
        empty(
          'Nothing in final review',
          'Requests managers approve wait here until the window closes. You also get one email at the end of each working day that has some.',
          { art: 'checkCircle' },
        ),
      );
      return;
    }
    const details = await Promise.all(items.slice(0, 30).map((r) => api.get(`/api/requests/${r.ref}`).catch(() => null)));
    results.innerHTML = String(html`<div class="approvals">${items.map((r, i) => finalCard(r, details[i], names, i))}</div>`);
  }

  function finalCard(r, d, names, i) {
    const brief = d?.request?.brief || {};
    const obj = typeof brief.objective === 'string' ? brief.objective : '';
    const acts = d?.me?.actions || [];
    return html`<article class="card approval rise" style="--i:${Math.min(i, 8)}" data-ref="${r.ref}">
      <div class="approval-main">
        <div class="row wrap-gap">
          <span class="ref">${r.ref}</span><span class="small muted">${r.type_name}</span>${priorityLabel(r.priority)}
        </div>
        <h2 class="approval-title"><a href="/requests/${r.ref}" data-link>${r.title || 'Untitled request'}</a></h2>
        ${obj ? html`<p class="approval-obj">${obj.length > 260 ? obj.slice(0, 260) + '…' : obj}</p>` : ''}
        <dl class="approval-facts">
          <div>
            <dt>Requested by</dt>
            <dd>${person(r.requester_email, names)}</dd>
          </div>
          <div>
            <dt>Approved by</dt>
            <dd>${person(r.final_review_by || r.approver_email, names)}</dd>
          </div>
          <div>
            <dt>Needed</dt>
            <dd>${dueLabel(r.due_date)}</dd>
          </div>
          <div>
            <dt>Final review closes</dt>
            <dd>${r.final_review_closes_label}</dd>
          </div>
        </dl>
      </div>
      <div class="approval-actions">
        ${acts.includes('approve_now') ? html`<button type="button" class="btn primary" data-approve-now="${r.ref}">${icon('check', 18)}Approve now</button>` : ''}
        ${acts.includes('veto') ? html`<button type="button" class="btn" data-veto="${r.ref}">Veto…</button>` : ''}
        <a class="btn ghost" href="/requests/${r.ref}" data-link>Open brief${icon('arrowRight', 18)}</a>
      </div>
    </article>`;
  }

  results.addEventListener('click', async (e) => {
    const now = e.target.closest('[data-approve-now]');
    const veto = e.target.closest('[data-veto]');
    if (!now && !veto) return;
    const ref = now ? now.dataset.approveNow : veto.dataset.veto;
    const v = now
      ? await dialog({
          title: `Approve ${ref} now?`,
          text: 'It goes to the marketing team now instead of when final review closes, and the requester is told.',
          confirm: 'Approve now',
        })
      : await dialog({
          title: `Veto ${ref}?`,
          text: 'It won’t go to the marketing team. The requester and their manager see your reason, and the requester can revise it and resubmit it for approval.',
          confirm: 'Veto',
          tone: 'danger',
          body: html`<div class="field">
            <label class="label" for="veto-note">Why <span class="req">*</span></label
            ><textarea class="textarea" id="veto-note" name="note" rows="4" required></textarea>
          </div>`,
        });
    if (!v) return;
    const btn = now || veto;
    btn.disabled = true;
    try {
      await api.post(`/api/requests/${ref}/actions/${now ? 'approve_now' : 'veto'}`, now ? {} : { note: v.note || '' });
      toast(now ? `${ref} approved and sent to marketing.` : `${ref} vetoed. The requester and their manager have been told why.`);
      ctx.refreshCounts();
      load();
    } catch (err) {
      btn.disabled = false;
      toast(err.message, { error: true });
    }
  });

  function approvalCard(r, d, names, i) {
    const brief = d?.request?.brief || {};
    const obj = typeof brief.objective === 'string' ? brief.objective : '';
    const aud = Array.isArray(brief.audience) ? brief.audience.join(', ') : '';
    return html`<article class="card approval rise" style="--i:${Math.min(i, 8)}" data-ref="${r.ref}">
      <div class="approval-main">
        <div class="row wrap-gap">
          <span class="ref">${r.ref}</span><span class="small muted">${r.type_name}</span>${priorityLabel(r.priority)}
        </div>
        <h2 class="approval-title"><a href="/requests/${r.ref}" data-link>${r.title || 'Untitled request'}</a></h2>
        ${obj ? html`<p class="approval-obj">${obj.length > 260 ? obj.slice(0, 260) + '…' : obj}</p>` : ''}
        <dl class="approval-facts">
          <div>
            <dt>Requested by</dt>
            <dd>${person(r.requester_email, names)}</dd>
          </div>
          <div>
            <dt>Needed</dt>
            <dd>${dueLabel(r.due_date)}</dd>
          </div>
          ${
            aud
              ? html`<div>
                  <dt>Audience</dt>
                  <dd>${aud}</dd>
                </div>`
              : ''
          }
          <div>
            <dt>Brief</dt>
            <dd>
              <span class="score-pill ${r.brief_score >= 75 ? 'good' : r.brief_score >= 50 ? 'ok' : 'low'}"
                >${r.brief_score}% complete</span
              >
            </dd>
          </div>
          <div>
            <dt>Submitted</dt>
            <dd>${ago(r.submitted_at)}</dd>
          </div>
        </dl>
      </div>
      <div class="approval-actions">
        <button type="button" class="btn primary" data-approve="${r.ref}">${icon('check', 18)}Approve</button>
        <button type="button" class="btn" data-decline="${r.ref}">Decline</button>
        <a class="btn ghost" href="/requests/${r.ref}" data-link>Open brief${icon('arrowRight', 18)}</a>
      </div>
    </article>`;
  }

  results.addEventListener('click', async (e) => {
    const ap = e.target.closest('[data-approve]');
    const de = e.target.closest('[data-decline]');
    if (!ap && !de) return;
    const ref = (ap || de).dataset.approve || (ap || de).dataset.decline;
    const v = ap
      ? await dialog({
          title: `Approve ${ref}?`,
          text: 'It goes straight to the marketing team, and the requester is told.',
          confirm: 'Approve',
          body: html`<div class="field">
            <label class="label" for="ap-note">Note for the requester <span class="opt">optional</span></label
            ><textarea class="textarea" id="ap-note" name="note" rows="3" placeholder="e.g. Approved. Keep it under budget."></textarea>
          </div>`,
        })
      : await dialog({
          title: `Decline ${ref}?`,
          text: 'The requester can revise and resubmit, or cancel. Tell them what would get it approved.',
          confirm: 'Decline',
          tone: 'danger',
          body: html`<div class="field">
            <label class="label" for="de-note">Why <span class="req">*</span></label
            ><textarea class="textarea" id="de-note" name="note" rows="4" required></textarea>
          </div>`,
        });
    if (!v) return;
    const btn = ap || de;
    btn.disabled = true;
    try {
      await api.post(`/api/requests/${ref}/actions/${ap ? 'approve' : 'reject'}`, { note: v.note || '' });
      toast(ap ? `${ref} approved and sent to marketing.` : `${ref} declined. The requester has been told.`);
      ctx.refreshCounts();
      load();
    } catch (err) {
      btn.disabled = false;
      toast(err.message, { error: true });
    }
  });

  main.addEventListener('click', (e) => {
    const v = e.target.closest('[data-view]');
    if (!v) return;
    q.view = v.dataset.view;
    q.status = '';
    syncUrl();
    ctx.navigate(location.pathname + location.search, { replace: true });
  });

  const form = main.querySelector('[data-filters]');
  if (form) {
    const onSearch = debounce(() => {
      syncUrl();
      load();
    }, 300);
    form.addEventListener('input', (e) => {
      if (e.target.name === 'q') {
        q.q = e.target.value.trim();
        onSearch();
      }
    });
    form.addEventListener('change', (e) => {
      if (!['status', 'type', 'sort', 'project'].includes(e.target.name)) return;
      q[e.target.name] = e.target.value;
      syncUrl();
      load();
    });
    form.addEventListener('submit', (e) => e.preventDefault());
    form.addEventListener('click', (e) => {
      const b = e.target.closest('[data-stage]');
      if (!b) return;
      q.stage = q.stage === b.dataset.stage ? '' : b.dataset.stage;
      form.querySelectorAll('[data-stage]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.stage === q.stage)));
      if (q.stage) {
        q.status = '';
        form.status.value = '';
      }
      syncUrl();
      load();
    });
    form.querySelector('[data-clear]')?.addEventListener('click', () => {
      Object.assign(q, { q: '', status: '', type: '', sort: 'updated', stage: '', project: '' });
      form.querySelectorAll('[data-stage]').forEach((x) => x.setAttribute('aria-pressed', 'false'));
      form.reset();
      for (const el of form.elements) if (el.name && el.name in q) el.value = q[el.name];
      syncUrl();
      load();
    });
  }
  load();
}

// The four stages people think in (chips), mapped to statuses; "Waiting on you" is worked out per person.
const STAGES4 = [
  ['waiting', 'Waiting on you'],
  ['progress', 'In progress'],
  ['review', 'Ready for review'],
  ['done', 'Done'],
];
const STAGE_STATUS = {
  progress: 'pending_approval,final_review,needs_info,rejected,vetoed,approved,in_progress,on_hold',
  review: 'in_review',
  done: 'completed',
};

function filterBar(q, scope, projects = []) {
  const statuses = Object.entries(STATUSES).filter(([s]) => scope === 'mine' || s !== 'draft');
  return html`<form class="filters" data-filters role="search">
    <div class="chips stage-chips" role="group" aria-label="Stage">
      ${STAGES4.map(([id, l]) => html`<button type="button" class="chip" data-stage="${id}" aria-pressed="${q.stage === id}">${l}</button>`)}
    </div>
    <div class="filter-search">
      <label class="visually-hidden" for="f-q">Search these requests</label>${icon('search', 18)}
      <input
        class="input"
        id="f-q"
        name="q"
        type="search"
        value="${q.q}"
        placeholder="Search title, ref, requester or brief"
        autocomplete="off"
      />
    </div>
    <label class="visually-hidden" for="f-status">Status</label>
    <select class="select" id="f-status" name="status">
      <option value="">Any status</option>
      <option value="open" ${q.status === 'open' ? 'selected' : ''}>Open</option>
      ${statuses.map(([s, v]) => html`<option value="${s}" ${q.status === s ? 'selected' : ''}>${v.label}</option>`)}
    </select>
    <label class="visually-hidden" for="f-type">Type</label>
    <select class="select" id="f-type" name="type">
      <option value="">Any type</option>
      ${CATEGORIES.map((c) => html`<optgroup label="${c.name}">${TYPES.filter((t) => t.category === c.id).map((t) => html`<option value="${t.id}" ${q.type === t.id ? 'selected' : ''}>${t.name}</option>`)}</optgroup>`)}
    </select>
    ${
      projects.length
        ? html`<label class="visually-hidden" for="f-project">Project</label>
            <select class="select" id="f-project" name="project">
              <option value="">Any project</option>
              <option value="none" ${q.project === 'none' ? 'selected' : ''}>No project</option>
              ${projects.map((p) => html`<option value="${p.ref}" ${q.project === p.ref ? 'selected' : ''}>${p.name}</option>`)}
            </select>`
        : ''
    }
    <label class="visually-hidden" for="f-sort">Sort</label>
    <select class="select" id="f-sort" name="sort">
      ${[
        ['updated', 'Recently updated'],
        ['due', 'Due date'],
        ['created', 'Newest'],
        ['priority', 'Priority'],
      ].map(([v, l]) => html`<option value="${v}" ${q.sort === v ? 'selected' : ''}>${l}</option>`)}
    </select>
    ${q.q || q.status || q.type || q.stage || q.project ? html`<button type="button" class="btn ghost sm" data-clear>Clear</button>` : html`<button type="button" class="btn ghost sm" data-clear hidden>Clear</button>`}
  </form>`;
}

function emptyFor(scope, q) {
  const filtered = q.q || q.status || q.type || q.stage || q.project;
  if (filtered) return empty('No requests match', 'Try a different search or clear the filters.', { art: 'search' });
  const cta = html`<a class="btn lime" href="/new" data-link>${icon('plus')}Start a request</a>`;
  if (scope === 'mine')
    return empty(
      'You haven’t asked for anything yet',
      'Need a deck, ads, a booth kit or copy? Start a request: it takes a few minutes, and you can follow it all the way to delivery.',
      { art: 'sparkle', action: cta },
    );
  if (scope === 'watching')
    return empty('You’re not following any requests', 'Open a request and choose Follow to get its updates here.', { art: 'eye' });
  if (scope === 'assigned')
    return empty('Nothing assigned to you', 'Pick up work from the queue, or a lead will assign it.', {
      art: 'board',
      action: html`<a class="btn" href="/queue" data-link>Open the work queue</a>`,
    });
  return empty('No requests yet', 'Requests appear here once they’re submitted.', { art: 'inbox', action: cta });
}
