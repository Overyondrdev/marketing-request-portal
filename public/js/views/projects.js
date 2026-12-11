// Projects: several requests that belong together (e.g. "Back-to-school 2027": a flyer, a parent email, social posts).
//   /projects            your projects (marketing: everyone's too, with filters), and "New project"
//   /projects/:ref       one project: its requests with where each stands, progress, one timeline, "Add a request"
// Who sees and changes what: workflow.js (canViewProject, canEditProject), enforced by the Worker (src/api/projects.ts).

import { api } from '../lib/api.js';
import { store, isMarketing } from '../lib/store.js';
import {
  html,
  icon,
  empty,
  setTitle,
  plural,
  toast,
  dialog,
  fmtDate,
  nameOf,
  ago,
  person,
  spinner,
  debounce,
  avatar,
  confirmDialog,
  PRIORITY_LABEL,
} from '../lib/ui.js';
import { requestCard } from '../lib/brief-ui.js';
import { projectCard } from './home.js';
import { AUDIENCES, DEPARTMENTS } from '../shared/catalog.js';

// What a project is, and who sees it (owner, Dec 2026): on the Projects page, its empty state and the invite dialog.
export const PROJECTS_EXPLAINED =
  'Projects keep related requests together. Invite colleagues to add requests and follow progress. Only people you invite, and the Marketing team, can see it.';
const COLLAB_RULE =
  'People you invite see every request in the project, add their own and comment. Only the person who made a request accepts its work or answers for it.';

export default async function projects(main, ctx) {
  if (ctx.params.ref) return projectPage(main, ctx, ctx.params.ref.toUpperCase());
  return projectList(main, ctx);
}

/** The new/edit project form, in a dialog. Returns the saved project or null. */
async function projectDialog(p = null) {
  const picked = new Set(p?.audience || []);
  const v = await dialog({
    title: p ? 'Edit project' : 'New project',
    text: p ? '' : 'A project groups related requests, like everything for one event or campaign. Add requests to it as you go.',
    body: html`<div class="field">
        <label class="label" for="dlg-pname">Name<span class="req" aria-hidden="true"> *</span></label>
        <input
          class="input"
          id="dlg-pname"
          name="name"
          required
          maxlength="80"
          value="${p?.name || ''}"
          placeholder="e.g. Back-to-school 2027"
        />
      </div>
      <div class="field">
        <label class="label" for="dlg-pdate">Event or due date <span class="opt">Optional</span></label>
        <input class="input date" id="dlg-pdate" name="event_date" type="date" value="${p?.event_date || ''}" />
      </div>
      <div class="field">
        <label class="label" for="dlg-pdesc">The shared goal <span class="opt">Optional</span></label>
        <p class="hint" id="dlg-pdesc-h">Requests you add to the project start with this goal, ready to edit.</p>
        <textarea class="textarea" id="dlg-pdesc" name="description" rows="3" maxlength="1000" aria-describedby="dlg-pdesc-h">
${p?.description || ''}</textarea>
      </div>
      <fieldset class="field fgroup">
        <legend class="label">Who it’s for <span class="opt">Optional</span></legend>
        <div class="chips">
          ${AUDIENCES.map(
            (a) =>
              html`<label class="chip"
                ><input
                  type="checkbox"
                  name="audience"
                  value="${a}"
                  ${p?.audience?.includes(a) ? 'checked' : ''}
                />${icon('check', 14)}<span>${a}</span></label
              >`,
          )}
        </div>
      </fieldset>`,
    confirm: p ? 'Save' : 'Create project',
    wide: true,
    onOpen: (dlg) => {
      dlg.addEventListener('change', (e) => {
        if (e.target.name === 'audience') e.target.checked ? picked.add(e.target.value) : picked.delete(e.target.value);
      });
      dlg.querySelector('#dlg-pname')?.focus();
    },
  });
  if (v === null) return null;
  const audience = [...picked];
  const data = { name: (v.name || '').trim(), event_date: v.event_date || null, description: v.description || '', audience };
  try {
    const d = p ? await api.patch(`/api/projects/${p.ref}`, data) : await api.post('/api/projects', data);
    return d.project;
  } catch (e) {
    toast(e.message, { error: true });
    return null;
  }
}

// =================================================================== list
async function projectList(main, ctx) {
  setTitle('Projects');
  const mk = isMarketing();
  const q = {
    scope: mk && ctx.query.scope === 'all' ? 'all' : 'mine',
    q: ctx.query.q || '',
    owner: ctx.query.owner || '',
    department: ctx.query.department || '',
    status: ctx.query.status || 'open',
  };
  main.innerHTML = String(
    html`<div class="page">
      <div class="page-head">
        <div>
          <p class="eyebrow">Projects</p>
          <h1>${q.scope === 'all' ? 'All projects' : 'Your projects'}</h1>
          <p class="lede">${PROJECTS_EXPLAINED}</p>
        </div>
        <button type="button" class="btn lime" data-new-project>${icon('plus')}New project</button>
      </div>
      ${
        mk
          ? html`<nav class="tabs" aria-label="Projects">
              <a class="tab" href="/projects" data-link ${q.scope === 'mine' ? html`aria-current="page"` : ''}>Mine</a>
              <a class="tab" href="/projects?scope=all" data-link ${q.scope === 'all' ? html`aria-current="page"` : ''}>All projects</a>
            </nav>`
          : ''
      }
      <form class="filters" data-pfilters role="search">
        <div class="filter-search">
          <label class="visually-hidden" for="pf-q">Search projects</label>${icon('search', 18)}
          <input class="input" id="pf-q" name="q" type="search" value="${q.q}" placeholder="Search projects" autocomplete="off" />
        </div>
        ${
          q.scope === 'all'
            ? html`<label class="visually-hidden" for="pf-owner">Requester</label>
                <select class="select" id="pf-owner" name="owner" data-owner>
                  <option value="">Any requester</option>
                </select>
                <label class="visually-hidden" for="pf-dept">Department</label>
                <select class="select" id="pf-dept" name="department">
                  <option value="">Any department</option>
                  ${DEPARTMENTS.map((x) => html`<option ${q.department === x ? 'selected' : ''}>${x}</option>`)}
                </select>`
            : ''
        }
        <label class="visually-hidden" for="pf-status">Status</label>
        <select class="select" id="pf-status" name="status">
          ${[
            ['open', 'In progress'],
            ['done', 'Done'],
            ['archived', 'Archived'],
            ['all', 'Any status'],
          ].map(([v, l]) => html`<option value="${v}" ${q.status === v ? 'selected' : ''}>${l}</option>`)}
        </select>
      </form>
      <p class="result-count small muted" data-count aria-live="polite"></p>
      <div data-results>${spinner()}</div>
    </div>`,
  );
  const results = main.querySelector('[data-results]');
  const count = main.querySelector('[data-count]');
  let owners = null;
  let seq = 0;
  const sync = () => {
    const p = new URLSearchParams();
    for (const k of ['scope', 'q', 'owner', 'department', 'status'])
      if (q[k] && !(k === 'scope' && q[k] === 'mine') && !(k === 'status' && q[k] === 'open')) p.set(k, q[k]);
    history.replaceState({}, '', '/projects' + (p.toString() ? '?' + p : ''));
  };
  async function load() {
    const id = ++seq;
    const p = new URLSearchParams({ scope: q.scope, status: q.status });
    for (const k of ['q', 'owner', 'department']) if (q[k]) p.set(k, q[k]);
    try {
      const d = await api.get('/api/projects?' + p);
      if (id !== seq) return;
      if (q.scope === 'all' && !owners) {
        owners = Object.entries(d.names).sort((a, b) => a[1].localeCompare(b[1]));
        const sel = main.querySelector('[data-owner]');
        if (sel)
          sel.innerHTML = String(
            html`<option value="">Any requester</option>
              ${owners.map(([e, n]) => html`<option value="${e}" ${q.owner === e ? 'selected' : ''}>${n}</option>`)}`,
          );
      }
      count.textContent = d.items.length ? plural(d.items.length, 'project') : '';
      if (!d.items.length) {
        results.innerHTML = String(
          q.q || q.owner || q.department || q.status !== 'open'
            ? empty('No projects match', 'Try a different search or filter.', { art: 'search' })
            : empty('No projects yet', `${PROJECTS_EXPLAINED} Start one for an event, a launch or a campaign.`, {
                art: 'board',
                action: html`<button type="button" class="btn primary" data-new-project>${icon('plus')}Start a project</button>`,
              }),
        );
        return;
      }
      results.innerHTML = String(
        q.scope === 'all'
          ? html`<div class="card table-wrap" tabindex="0" role="region" aria-label="All projects">
              <table class="table">
                <thead>
                  <tr>
                    <th scope="col">Project</th>
                    <th scope="col">Requester</th>
                    <th scope="col">Date</th>
                    <th scope="col">Progress</th>
                    <th scope="col">Next due</th>
                  </tr>
                </thead>
                <tbody>
                  ${d.items.map(
                    (p) =>
                      html`<tr>
                        <td>
                          <a href="/projects/${p.ref}" data-link><strong>${p.name}</strong></a
                          ><span class="tiny muted"> ${p.ref}</span>
                        </td>
                        <td>
                          ${nameOf(p.owner_email, d.names)}${p.department ? html`<span class="tiny muted"> · ${p.department}</span>` : ''}
                        </td>
                        <td>${p.event_date ? fmtDate(p.event_date) : '—'}</td>
                        <td>${p.total ? `${p.done} of ${p.total} done` : 'No requests'}</td>
                        <td>${p.next_due ? fmtDate(p.next_due) : '—'}</td>
                      </tr>`,
                  )}
                </tbody>
              </table>
            </div>`
          : html`<ul class="pcards" role="list">
              ${d.items.map((p, i) => projectCard(p, i))}
            </ul>`,
      );
    } catch (e) {
      if (id !== seq) return;
      results.innerHTML = String(
        empty('We couldn’t load projects', e.message, {
          art: 'alert',
          action: html`<button type="button" class="btn primary" data-retry>Try again</button>`,
        }),
      );
    }
  }
  const form = main.querySelector('[data-pfilters]');
  const onSearch = debounce(() => (sync(), load()), 300);
  form.addEventListener('input', (e) => {
    if (e.target.name === 'q') {
      q.q = e.target.value.trim();
      onSearch();
    }
  });
  form.addEventListener('change', (e) => {
    if (!['owner', 'department', 'status'].includes(e.target.name)) return;
    q[e.target.name] = e.target.value;
    sync();
    load();
  });
  form.addEventListener('submit', (e) => e.preventDefault());
  main.addEventListener('click', async (e) => {
    if (e.target.closest('[data-retry]')) return load();
    if (!e.target.closest('[data-new-project]')) return;
    const p = await projectDialog();
    if (p) {
      toast(`Project “${p.name}” created. Add its first request.`);
      ctx.refreshCounts?.();
      ctx.navigate(`/projects/${p.ref}`);
    }
  });
  await load();
  if (ctx.query.new === '1') {
    history.replaceState({}, '', '/projects');
    main.querySelector('[data-new-project]')?.click();
  }
}

// =================================================================== one project
async function projectPage(main, ctx, ref) {
  main.innerHTML = String(spinner());
  let d;
  try {
    d = await api.get(`/api/projects/${ref}`);
  } catch (e) {
    main.innerHTML = String(
      html`<div class="page narrow">
        ${empty(e.status === 404 ? 'We couldn’t find that project' : 'Something went wrong', e.status === 404 ? 'It may not be shared with you.' : e.message, { art: 'compass', action: html`<a class="btn primary" href="/projects" data-link>See your projects</a>` })}
      </div>`,
    );
    return;
  }
  const me = store.me;
  // Who's in it: the owner and the people they invited (collaborators).
  function peopleHtml() {
    const p = d.project;
    const members = d.members || [];
    return html`<section class="home-sec proj-people" aria-labelledby="pp-h">
      <div class="sec-head">
        <h2 id="pp-h" tabindex="-1">People <span class="count-pill">${members.length + 1}</span></h2>
        ${d.me.can_manage ? html`<button type="button" class="btn sm" data-invite>${icon('plus', 16)}Invite people</button>` : ''}
      </div>
      <p class="small muted pp-rule">${COLLAB_RULE} Only the people here, and the Marketing team, can see this project.</p>
      <ul class="pp-list" role="list">
        <li class="pp">
          ${avatar(p.owner_email, nameOf(p.owner_email, d.names), 'sm')}
          <span class="pp-name">${nameOf(p.owner_email, d.names)}${p.owner_email === me.email ? ' (you)' : ''}</span>
          <span class="pp-role tiny">Owner</span>
        </li>
        ${members.map(
          (m) =>
            html`<li class="pp">
              ${avatar(m.email, nameOf(m.email, d.names), 'sm')}
              <span class="pp-name">${nameOf(m.email, d.names)}${m.email === me.email ? ' (you)' : ''}</span>
              <span class="pp-role tiny">Collaborator</span>
              ${
                d.me.can_manage
                  ? html`<button
                      type="button"
                      class="btn sm ghost"
                      data-remove-member="${m.email}"
                      aria-label="Remove ${nameOf(m.email, d.names)} from the project"
                    >
                      Remove
                    </button>`
                  : m.email === me.email
                    ? html`<button type="button" class="btn sm ghost" data-remove-member="${m.email}">Leave project</button>`
                    : ''
              }
            </li>`,
        )}
      </ul>
      ${
        !members.length && d.me.can_manage
          ? html`<p class="small pp-empty">
              Working on this with others? <button type="button" class="link-btn" data-invite>Invite them</button> to add their requests
              here.
            </p>`
          : ''
      }
    </section>`;
  }
  async function invite() {
    const v = await dialog({
      title: 'Invite people to this project',
      text: PROJECTS_EXPLAINED,
      body: html`<div class="field">
          <label class="label" for="inv-email">Who? <span class="small muted">Type a name and pick them</span></label>
          <input class="input" id="inv-email" name="email" type="email" data-people autocomplete="off" required placeholder="Type a name" />
        </div>
        <p class="small muted">${COLLAB_RULE} They’re told by email and in the portal.</p>`,
      confirm: 'Invite',
    });
    if (!v?.email) return;
    try {
      d = await api.post(`/api/projects/${ref}/members`, { email: v.email.trim().toLowerCase() });
      draw();
      toast(`${nameOf(v.email.trim().toLowerCase(), d.names)} can now see and add to this project.`);
      main.querySelector('[data-invite]')?.focus();
    } catch (e) {
      toast(e.message, { error: true });
    }
  }
  async function removeMember(email) {
    const self = email === me.email;
    const ok = await confirmDialog(
      self ? 'Leave this project?' : `Remove ${nameOf(email, d.names)}?`,
      self
        ? 'You’ll no longer see the other requests in it. Your own requests stay yours.'
        : 'They’ll no longer see the other requests in it. Their own requests stay theirs and stay in the project.',
      self ? 'Leave' : 'Remove',
      'danger',
    );
    if (!ok) return;
    try {
      const res = await api.del(`/api/projects/${ref}/members?email=${encodeURIComponent(email)}`);
      if (res.left) {
        toast('You left the project.');
        ctx.refreshCounts?.();
        return ctx.navigate('/projects');
      }
      d = res;
      draw();
      toast('Removed.');
      main.querySelector('#pp-h')?.focus?.();
    } catch (e) {
      toast(e.message, { error: true });
    }
  }
  const draw = () => {
    const p = d.project;
    setTitle(p.name);
    const pct = d.progress.total ? Math.round((d.progress.done / d.progress.total) * 100) : 0;
    const open = d.requests.filter((r) => !['completed', 'cancelled'].includes(r.status));
    const inProgress = open.filter((r) => r.status !== 'draft').length;
    const drafts = open.length - inProgress;
    const closed = d.requests.filter((r) => ['completed', 'cancelled'].includes(r.status));
    main.innerHTML = String(
      html`<div class="page project-page">
        <a class="rq-back small" href="/projects" data-link>${icon('arrowLeft', 16)}Projects</a>
        <header class="proj-head">
          <div class="proj-title">
            <p class="eyebrow">Project · ${p.ref}${p.archived_at ? ' · Archived' : ''}</p>
            <h1>${p.name}</h1>
            <p class="proj-facts small">
              <span>${person(p.owner_email, d.names, { you: me.email })}</span>
              ${p.event_date ? html`<span>${icon('calendar', 16)}${fmtDate(p.event_date, { weekday: true, year: true })}</span>` : ''}
              ${p.audience.length ? html`<span>${icon('users', 16)}${p.audience.join(', ')}</span>` : ''}
            </p>
            ${p.description ? html`<p class="proj-desc">${p.description}</p>` : ''}
          </div>
          <div class="btn-row">
            ${d.me.can_add ? html`<a class="btn lime" href="/new?project=${p.ref}" data-link>${icon('plus', 18)}Add a request to this project</a>` : ''}
            ${d.me.can_edit ? html`<button type="button" class="btn" data-edit-project>${icon('edit', 16)}Edit</button>` : ''}
          </div>
        </header>
        <section class="proj-progress card pad" aria-label="Project progress">
          <div class="spread">
            <strong>${d.progress.total ? `${d.progress.done} of ${plural(d.progress.total, 'request')} done` : 'No requests yet'}</strong>
            <span class="small muted"
              >${[inProgress ? `${inProgress} in progress` : '', drafts ? plural(drafts, 'draft') : ''].filter(Boolean).join(' · ')}</span
            >
          </div>
          <div class="fp-bar" role="progressbar" aria-label="Project progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
            <span style="--w:${Math.max(pct, 2)}%"></span>
          </div>
        </section>
        ${peopleHtml()}
        <section class="home-sec" aria-labelledby="pr-h">
          <div class="sec-head"><h2 id="pr-h">Requests</h2></div>
          ${
            d.requests.length
              ? html`<ul class="rcards" role="list">
                  ${[...open, ...closed].map((r, i) => requestCard(r, { me, names: d.names, i, showRequester: r.requester_email !== me.email }))}
                </ul>`
              : html`<p class="muted">
                  ${d.me.can_add ? 'Nothing here yet. Add the first request: it starts with this project’s goal and audience.' : 'Nothing here yet.'}
                </p>`
          }
        </section>
        <section class="home-sec" aria-labelledby="tl-h">
          <div class="sec-head"><h2 id="tl-h">Timeline</h2></div>
          ${
            d.timeline.length
              ? html`<ol class="timeline card pad">
                  ${d.timeline.map(
                    (e) =>
                      html`<li>
                        <span class="tl-dot" aria-hidden="true"></span>
                        <span
                          ><strong>${e.actor_email === me.email ? 'You' : nameOf(e.actor_email, d.names)}</strong>
                          ${describe(e, d.names, me)} ·
                          <a href="/requests/${e.ref}" data-link>${e.title || e.ref}</a>
                          <span class="tiny muted">${ago(e.created_at)}</span></span
                        >
                      </li>`,
                  )}
                </ol>`
              : html`<p class="muted small">Updates on this project’s requests show up here.</p>`
          }
        </section>
      </div>`,
    );
  };
  draw();
  main.addEventListener('click', (e) => {
    if (e.target.closest('[data-invite]')) return invite();
    const rm = e.target.closest('[data-remove-member]');
    if (rm) return removeMember(rm.dataset.removeMember);
  });
  main.addEventListener('click', async (e) => {
    if (!e.target.closest('[data-edit-project]')) return;
    const p = await projectDialog(d.project);
    if (!p) return;
    d = await api.get(`/api/projects/${ref}`);
    draw();
    toast('Project saved.');
    ctx.refreshCounts?.();
    main.querySelector('[data-edit-project]')?.focus();
  });
}

/** What happened, in a few words, for the project timeline. */
function describe(e, names, me) {
  const t = e.detail || {};
  const who = (x) => (x === me.email ? 'you' : nameOf(x, names));
  const verbs = {
    created: 'started',
    submit: e.to_status === 'approved' ? 'submitted (no approval needed)' : 'submitted for approval',
    resubmit: 'resubmitted',
    approve: 'approved',
    reject: 'declined',
    assign: t.assignee ? `assigned to ${who(t.assignee)}` : 'assigned',
    start: `started work${t.estimated_date ? `, estimated ${fmtDate(t.estimated_date)}` : ''}`,
    estimate: `changed the estimate to ${fmtDate(t.estimated_date)}`,
    deliver: 'sent work for review',
    request_changes: 'asked for changes',
    accept: 'accepted and closed',
    complete: 'marked delivered',
    hold: 'put on hold',
    resume: 'resumed',
    resumed: 'picked up again',
    cancel: 'cancelled',
    reopen: 'reopened',
    asked: 'asked a question',
    answered: 'answered a question',
    follow_up: 'asked for an update',
    rate: `rated it ${t.rating}/5`,
    file_added: `added ${t.name || 'a file'}`,
    file_removed: `removed ${t.name || 'a file'}`,
    edited: t.priority ? `set priority to ${PRIORITY_LABEL[t.priority.to] || t.priority.to}` : 'edited',
  };
  return verbs[e.action] || e.action.replace(/_/g, ' ');
}
