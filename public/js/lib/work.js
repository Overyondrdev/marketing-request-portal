// "Your work": the person's requests and projects in one compact, scannable column (wide screens) or sheet (phones).
// What waits on them is pinned at the top, then each project with its requests, then "Other requests". Marketing also
// sees the updates people asked them for and their overdue work. Data: GET /api/work (src/api/projects.ts).

import { api } from './api.js';
import { html, icon, fmtDate, nameOf, plural, daysUntil } from './ui.js';
import { TRACKER, trackerOf, nextAction } from '../shared/workflow.js';

let cache = null;
let cachedAt = 0;

/** Forget the cached data (after the person changes something). */
export function invalidateWork() {
  cache = null;
}

/** Load (cached for 20 s) and draw into the rail. Returns the data, or null when it couldn't load. */
export async function renderWork(el, me, { force = false } = {}) {
  if (!el) return null;
  if (!cache || force || Date.now() - cachedAt > 20_000) {
    if (!cache)
      el.innerHTML = String(
        html`<div class="work-head"><h2 id="work-h">Your work</h2></div>
          <div class="wk-loading"></div>`,
      );
    try {
      cache = await api.get('/api/work');
      cachedAt = Date.now();
    } catch (e) {
      el.innerHTML = String(
        html`<div class="work-head"><h2 id="work-h">Your work</h2></div>
          <p class="small muted">Your work couldn’t load. <button type="button" class="link-btn" data-work-retry>Try again</button></p>`,
      );
      return null;
    }
  }
  el.innerHTML = String(workHtml(cache, me));
  return cache;
}

/** The short status word for a chip, from the five-step tracker. */
function chip(r, names, me) {
  const t = trackerOf(r, (e) => nameOf(e, names), me.email);
  const label =
    r.status === 'needs_info'
      ? 'Question'
      : r.status === 'rejected'
        ? 'Not approved'
        : r.status === 'on_hold'
          ? 'On hold'
          : r.status === 'cancelled'
            ? 'Cancelled'
            : TRACKER[t.index]?.id === 'review'
              ? 'Review'
              : TRACKER[t.index]?.label || 'Draft';
  const tone =
    t.tone ||
    (r.status === 'completed' ? 'done' : r.status === 'in_review' ? 'review' : t.index <= 0 ? 'wait' : t.index === 1 ? 'info' : 'go');
  return html`<span class="st-chip st-${tone}">${label}</span>`;
}

function due(r) {
  if (!r.due_date || ['completed', 'cancelled'].includes(r.status)) return '';
  const n = daysUntil(r.due_date);
  return html`<span class="wk-due ${n < 0 ? 'late' : n <= 3 ? 'soon' : ''}" title="Due ${fmtDate(r.due_date, { weekday: true })}"
    >${n < 0 ? `${-n}d late` : fmtDate(r.due_date)}</span
  >`;
}

function row(r, d, me, { next = false } = {}) {
  const n = nextAction(me, r);
  return html`<li class="wk-row">
    ${chip(r, d.names, me)}
    <a class="wk-title" href="/requests/${r.ref}${n?.kind === 'answer' ? '#your-move' : ''}" data-link>${r.title || r.ref}</a>
    ${due(r)}
    ${
      next && n
        ? html`<span class="wk-next">${icon('arrowRight', 12)}${n.label}</span>`
        : r.followup_open && me.email === r.requester_email
          ? html`<span class="wk-meta">Update asked for</span>`
          : r.quiet_days
            ? html`<span class="wk-meta quiet">No update for ${r.quiet_days} days</span>`
            : ''
    }
  </li>`;
}

function workHtml(d, me) {
  const sec = (id, title, list, opts = {}) =>
    list.length
      ? html`<section class="wk-sec ${opts.cls || ''}" aria-labelledby="wk-${id}">
          <h3 id="wk-${id}">${title}${opts.count ? html` <span class="count-pill">${list.length}</span>` : ''}</h3>
          <ul class="wk-list">
            ${list.map((r) => row(r, d, me, opts))}
          </ul>
        </section>`
      : '';
  const empty = !d.waiting.length && !d.projects.length && !d.other.length && !d.followups.length;
  return html`<div class="work-head">
      <h2 id="work-h">Your work</h2>
      <button type="button" class="icon-btn work-close" data-close-work aria-label="Close your work">${icon('x', 18)}</button>
    </div>
    ${
      empty
        ? html`<p class="small muted wk-empty">
            Nothing in progress yet. Requests you make, and their projects, show up here with where they stand.
          </p>`
        : ''
    }
    ${sec('waiting', 'Waiting on you', d.waiting, { count: true, next: true, cls: 'pinned' })}
    ${sec(
      'followups',
      'Updates asked for',
      d.followups.filter((r) => !d.waiting.some((w) => w.id === r.id)),
      { count: true },
    )}
    ${sec('overdue', 'Overdue', d.overdue, { count: true })}
    <section class="wk-sec" aria-labelledby="wk-projects">
      <div class="wk-sec-head">
        <h3 id="wk-projects">Projects</h3>
        <a class="small" href="/projects" data-link>All projects</a>
      </div>
      ${
        d.projects.length
          ? d.projects.map(
              (p) =>
                html`<details class="wk-proj" open>
                  <summary>
                    <span class="wk-proj-name">${p.name}</span>
                    <span class="wk-proj-meta tiny"
                      >${[
                        p.waiting ? `${p.waiting} waiting on you` : '',
                        p.next_due ? `next due ${fmtDate(p.next_due)}` : '',
                        p.requests.length ? `${p.done} of ${plural(p.requests.length, 'request')} done` : 'No requests yet',
                      ]
                        .filter(Boolean)
                        .join(' · ')}</span
                    >
                  </summary>
                  ${
                    p.requests.length
                      ? html`<ul class="wk-list">
                          ${p.requests.map((r) => row(r, d, me))}
                        </ul>`
                      : ''
                  }
                  <p class="wk-proj-links tiny">
                    <a href="/projects/${p.ref}" data-link>Open project</a>
                    ${p.owner_email === me.email ? html`<a href="/new?project=${p.ref}" data-link>${icon('plus', 12)}Add a request</a>` : ''}
                  </p>
                </details>`,
            )
          : html`<p class="tiny muted">
              Group related requests, like everything for one event, into a project. <a href="/projects?new=1" data-link>Start a project</a>
            </p>`
      }
    </section>
    ${sec('other', 'Other requests', d.other)}`;
}

/** How many things wait on the person (for the "Your work" button's badge). */
export const waitingCount = () =>
  cache ? cache.waiting.length + (cache.followups || []).filter((r) => !cache.waiting.some((w) => w.id === r.id)).length : 0;
