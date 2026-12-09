// Home: "What do you need from Marketing?" One intent field that suggests the right request type as you type, the
// common types as cards, drafts to pick up, and your requests with where each one stands and what you need to do.

import { api } from '../lib/api.js';
import { store, isMarketing, loadSettings } from '../lib/store.js';
import { html, icon, empty, setTitle, plural, toast, ago, confirmDialog, fmtDate } from '../lib/ui.js';
import { requestCard } from '../lib/brief-ui.js';
import { TYPE_BY_ID, FEATURED, TYPES, suggestTypes, typesFor } from '../shared/catalog.js';
import { nextAction } from '../shared/workflow.js';

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}
/** A project as a card: name, date, progress ("2 of 3 done"), next due date, and adding a request to it. */
export function projectCard(p, i = 0) {
  const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
  return html`<li class="pcard rise" style="--i:${Math.min(i, 8)}">
    <a class="pcard-name" href="/projects/${p.ref}" data-link>${p.name}</a>
    <p class="pcard-meta small">
      ${p.event_date ? html`<span>${icon('calendar', 14)}${fmtDate(p.event_date, { weekday: true })}</span>` : ''}
      ${p.next_due ? html`<span>${icon('clock', 14)}Next due ${fmtDate(p.next_due)}</span>` : ''}
    </p>
    <div class="pcard-progress">
      <span class="mini-bar" role="img" aria-label="${p.done} of ${p.total} done"><span style="--w:${pct}%"></span></span>
      <span class="small">${p.total ? `${p.done} of ${plural(p.total, 'request')} done` : 'No requests yet'}</span>
    </div>
    ${p.can_edit ? html`<a class="small pcard-add" href="/new?project=${p.ref}" data-link>${icon('plus', 14)}Add a request</a>` : ''}
  </li>`;
}

const titleFrom = (q) => {
  const t = q.trim().replace(/\s+/g, ' ').slice(0, 120);
  return t ? t[0].toUpperCase() + t.slice(1) : '';
};

export default async function home(main, ctx) {
  setTitle('');
  const me = store.me;
  const first = (me.name || '').split(' ')[0];
  main.innerHTML = String(
    html`<div class="page home2">
      <section class="intent rise" aria-labelledby="intent-h">
        <p class="eyebrow">${greeting()}${first ? `, ${first}` : ''}</p>
        <h1 id="intent-h">What do you need from Marketing?</h1>
        <form class="intent-box" data-intent role="search" autocomplete="off">
          <label class="visually-hidden" for="need">Describe what you need</label>
          ${icon('search', 22)}
          <input
            id="need"
            name="q"
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="false"
            aria-controls="need-list"
            aria-describedby="need-hint"
            placeholder="e.g. a flyer for back-to-school night"
            maxlength="120"
          />
          <button class="btn primary" type="submit">Start<span class="visually-hidden"> a request</span>${icon('arrowRight', 18)}</button>
          <ul class="intent-list" id="need-list" role="listbox" aria-label="Suggested request types" hidden></ul>
        </form>
        <p class="intent-hint small" id="need-hint">
          Type a few words. We’ll suggest the right kind of request, and you’ll brief it in a few minutes.
        </p>
      </section>
      <div class="home-body" data-body>
        <div class="type-cards">${FEATURED.map(() => html`<div class="tcard ph" aria-hidden="true"></div>`)}</div>
      </div>
    </div>`,
  );

  const form = main.querySelector('[data-intent]');
  const input = main.querySelector('#need');
  const list = main.querySelector('#need-list');
  let settings = {};
  let enabled = TYPES;
  let options = [];
  let active = -1;

  // ---------------------------------------------------------------- intent combobox
  function suggestions(q) {
    const found = suggestTypes(
      q,
      enabled.filter((t) => t.id !== 'other'),
    );
    return [
      ...found.map((t) => ({ id: t.id, label: t.name, hint: t.summary, icon: t.icon })),
      { id: 'other', label: 'Something else', hint: 'Describe it and marketing will route it', icon: 'sparkle' },
    ];
  }
  function paint() {
    const q = input.value.trim();
    if (!q) return close();
    options = suggestions(q);
    list.innerHTML = String(
      html`${options.map(
        (o, i) =>
          html`<li
            id="need-opt-${i}"
            role="option"
            class="intent-opt ${o.id === 'other' ? 'other' : ''}"
            aria-selected="${i === active}"
            data-type="${o.id}"
          >
            <span class="type-ico sm">${icon(o.icon, 18)}</span
            ><span class="io-txt"><strong>${o.label}</strong><span class="small muted">${o.hint}</span></span
            >${i === 0 && o.id !== 'other' ? html`<span class="io-best small">Best match</span>` : ''}
          </li>`,
      )}`,
    );
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (active >= 0) input.setAttribute('aria-activedescendant', `need-opt-${active}`);
    else input.removeAttribute('aria-activedescendant');
  }
  function close() {
    list.hidden = true;
    active = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }
  async function start(typeId) {
    const title = titleFrom(input.value);
    close();
    input.disabled = true;
    try {
      const d = await api.post('/api/requests', { type_id: typeId, ...(title ? { title } : {}) });
      ctx.navigate(`/requests/${d.request.ref}/edit`);
    } catch (e) {
      input.disabled = false;
      toast(e.message, { error: true });
    }
  }
  input.addEventListener('input', () => {
    active = -1;
    paint();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (list.hidden) paint();
      if (!options.length) return;
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
      paint();
    } else if (e.key === 'Escape') {
      if (!list.hidden) {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else input.value = '';
    }
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
  list.addEventListener('mousedown', (e) => e.preventDefault());
  list.addEventListener('click', (e) => {
    const li = e.target.closest('[data-type]');
    if (li) start(li.dataset.type);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q) return ctx.navigate('/new');
    const opts = suggestions(q);
    start((active >= 0 ? options[active] : opts[0]).id);
  });

  // ---------------------------------------------------------------- data
  const [d, projects] = await Promise.all([
    api.get('/api/home'),
    api
      .get('/api/projects?scope=mine')
      .then((x) => x.items)
      .catch(() => []),
    loadSettings()
      .then((s) => {
        settings = s || {};
        enabled = typesFor({}, TYPES).filter((t) => settings[t.id]?.enabled !== false);
      })
      .catch(() => {}),
  ]);
  const names = d.names;
  const usual = d.usual || {};
  const body = main.querySelector('[data-body]');
  const drafts = d.mine.filter((r) => r.status === 'draft');
  // What needs you first, then the rest by latest change (the API sends them newest first).
  const needsMe = (r) => (nextAction(me, r) ? 0 : 1);
  const openMine = d.mine.filter((r) => !['completed', 'cancelled', 'draft'].includes(r.status)).sort((a, b) => needsMe(a) - needsMe(b));
  const recentDone = d.mine.filter((r) => r.status === 'completed');
  const waiting = d.waiting.filter((r) => r.requester_email !== me.email);
  const t = d.team;
  const isNew = !d.mine.length && !d.waiting.length && !d.watching.length;

  const typeCard = (t, i) =>
    html`<li class="tcard rise" style="--i:${i}">
      <a href="/new/${t.id}" data-link class="tcard-link">
        <span class="type-ico">${icon(t.icon, 22)}</span>
        <span class="tcard-name">${t.name}</span>
        <span class="tcard-sum small">${t.summary}</span>
        ${usual[t.id] ? html`<span class="tcard-time small">${icon('clock', 14)}Usually about ${plural(usual[t.id].days, 'working day')}</span>` : ''}
      </a>
    </li>`;
  const featured = FEATURED.map((id) => TYPE_BY_ID[id]).filter((t) => t && enabled.includes(t));

  body.innerHTML = String(
    html`<section class="home-sec" aria-labelledby="types-h">
        <div class="sec-head">
          <h2 id="types-h">Popular requests</h2>
          <a class="small" href="/new" data-link>All ${enabled.length} request types</a>
        </div>
        <ul class="type-cards" role="list">
          ${featured.map(typeCard)}
          <li class="tcard other rise" style="--i:${featured.length}">
            <a href="/new/other" data-link class="tcard-link">
              <span class="type-ico">${icon('sparkle', 22)}</span>
              <span class="tcard-name">Something else</span>
              <span class="tcard-sum small">Not on the list? Describe it in your own words and marketing will route it.</span>
            </a>
          </li>
        </ul>
      </section>

      ${
        waiting.length
          ? html`<section class="home-sec home-mine" id="waiting" aria-labelledby="w-h">
              <div class="sec-head">
                <h2 id="w-h">Waiting on you <span class="count-pill">${waiting.length}</span></h2>
                ${me.is_approver ? html`<a class="small" href="/approvals" data-link>All approvals</a>` : ''}
              </div>
              <ul class="rcards" role="list">
                ${waiting.slice(0, 6).map((r, i) => requestCard(r, { me, names, i, showRequester: true }))}
              </ul>
            </section>`
          : ''
      }
      ${
        drafts.length
          ? html`<section class="home-sec" aria-labelledby="d-h">
              <div class="sec-head">
                <h2 id="d-h">Drafts <span class="count-pill">${drafts.length}</span></h2>
              </div>
              <ul class="drafts2" role="list" data-drafts>
                ${drafts.slice(0, 6).map(
                  (r) =>
                    html`<li class="draft2">
                      <span class="type-ico sm">${icon(TYPE_BY_ID[r.type_id]?.icon || 'doc', 18)}</span>
                      <span class="draft2-txt"
                        ><strong>${r.title || 'Untitled request'}</strong
                        ><span class="small muted">${r.type_name} · saved ${ago(r.updated_at)}</span></span
                      >
                      <a class="btn sm primary" href="/requests/${r.ref}/edit" data-link aria-label="Resume ${r.title || r.ref}">Resume</a>
                    </li>`,
                )}
              </ul>
              <p class="small">
                <a href="/requests#drafts" data-link>${drafts.length > 6 ? `All ${drafts.length} drafts` : 'Manage drafts'}</a>
              </p>
            </section>`
          : ''
      }
      ${
        projects.length
          ? html`<section class="home-sec" aria-labelledby="p-h">
              <div class="sec-head">
                <h2 id="p-h">Your projects</h2>
                <a class="small" href="/projects" data-link>All projects</a>
              </div>
              <ul class="pcards" role="list">
                ${projects.slice(0, 6).map((p, i) => projectCard(p, i))}
              </ul>
            </section>`
          : ''
      }
      ${
        isNew
          ? html`<section class="welcome2 rise" aria-labelledby="welcome-h">
              <h2 id="welcome-h">Welcome. Here’s how it works</h2>
              <ol class="welcome-steps">
                <li>
                  <span class="ws-n">1</span
                  ><span><strong>Tell us what you need.</strong> A few focused questions, about 3–5 minutes.</span>
                </li>
                <li>
                  <span class="ws-n">2</span><span><strong>Your manager approves it.</strong> One click for them, by email or here.</span>
                </li>
                <li>
                  <span class="ws-n">3</span
                  ><span><strong>Follow it here.</strong> See who’s on it, answer questions, review and accept the work.</span>
                </li>
              </ol>
              <button type="button" class="btn primary" data-focus-need>${icon('plus', 18)}Make your first request</button>
            </section>`
          : html`<section class="home-sec home-mine" aria-labelledby="m-h">
                <div class="sec-head">
                  <h2 id="m-h">In progress <span class="count-pill">${openMine.length}</span></h2>
                  <a class="small" href="/requests" data-link>My requests</a>
                </div>
                ${
                  openMine.length
                    ? html`<ul class="rcards" role="list">
                        ${openMine.slice(0, 9).map((r, i) => requestCard(r, { me, names, i }))}
                      </ul>`
                    : html`<p class="muted small home-none">Nothing in progress. Submitted requests show up here with where they stand.</p>`
                }
              </section>
              ${
                recentDone.length
                  ? html`<section class="home-sec home-mine" aria-labelledby="dl-h">
                      <div class="sec-head">
                        <h2 id="dl-h">Delivered</h2>
                        <a class="small" href="/requests#grp-delivered" data-link>All delivered</a>
                      </div>
                      <ul class="rcards" role="list">
                        ${recentDone.slice(0, 3).map((r, i) => requestCard(r, { me, names, i }))}
                      </ul>
                    </section>`
                  : ''
              }`
      }
      ${
        d.watching.length
          ? html`<section class="home-sec home-mine" aria-labelledby="f-h">
              <div class="sec-head">
                <h2 id="f-h">Following</h2>
                <a class="small" href="/requests?scope=watching" data-link>All you follow</a>
              </div>
              <ul class="rcards" role="list">
                ${d.watching.slice(0, 6).map((r, i) => requestCard(r, { me, names, i, showRequester: true }))}
              </ul>
            </section>`
          : ''
      }
      ${
        t
          ? html`<section class="home-sec team-line" aria-labelledby="t-h">
              <h2 id="t-h" class="visually-hidden">Marketing team</h2>
              <a class="tl-item ${t.unassigned ? 'alert' : ''}" href="/queue" data-link><strong>${t.unassigned || 0}</strong> unassigned</a>
              <a class="tl-item" href="/queue" data-link><strong>${t.active || 0}</strong> in production</a>
              <a class="tl-item ${t.overdue ? 'alert' : ''}" href="/requests?scope=all&overdue=1" data-link
                ><strong>${t.overdue || 0}</strong> overdue</a
              >
              <a class="tl-item" href="/queue" data-link><strong>${t.due_this_week || 0}</strong> due in 7 days</a>
            </section>`
          : ''
      }
      ${
        !me.manager_email && !isMarketing()
          ? html`<p class="callout small rise">
              ${icon('route', 18)}<span
                >Set your manager in <a href="/settings" data-link>Settings</a> and your requests go to them for approval
                automatically.</span
              >
            </p>`
          : ''
      }`,
  );

  body.querySelector('[data-focus-need]')?.addEventListener('click', () => input.focus());
  if (!matchMedia('(max-width: 640px)').matches) input.focus({ preventScroll: true });
}
