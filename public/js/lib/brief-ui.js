// Shared pieces of the redesigned intake and tracking: the five-step tracker, the compact request card (Home), and
// the readable brief (the summary before submitting and the request page). Rules come from workflow.js and
// catalog.js; nothing here is type-specific.

import { releaseChip } from './release-ui.js';
import { html, icon, avatar, nameOf, fmtDate, formatDue } from './ui.js';
import { TRACKER, trackerOf, nextAction, STATUSES, stageTag, groupOf } from '../shared/workflow.js';
import { BASE_FIELDS, FLOW_STEPS, visibleFields, formatAnswer, stepOf, PRIORITIES, FILE_PURPOSES } from '../shared/catalog.js';

/**
 * The tracker: five plain steps and a sentence about now.
 * @param {any} r  a request (status, prior_status, approver/assignee emails)
 * @param {{ names?: Record<string,string>, compact?: boolean, dates?: Record<string,string|null>, me?: any, id?: string }} [o]
 */
export function trackerHtml(r, { names = {}, compact = false, dates = {}, me = null, id = '' } = {}) {
  const t = trackerOf(r, (e) => nameOf(e, names), me?.email);
  const done = r.status === 'completed';
  const label = (s) => (s.id === 'review' && me && r.requester_email !== me.email ? 'Requester review' : s.label);
  const steps = TRACKER.map((s, i) => {
    const state = done || i < t.index ? 'done' : i === t.index ? 'current' : 'todo';
    return { ...s, label: label(s), state, when: state !== 'todo' ? dates[s.id] : null };
  });
  const current = steps[t.index];
  if (compact)
    return html`<div class="trk compact ${t.tone ? `tone-${t.tone}` : ''}">
      <ol class="trk-bar" aria-label="Progress: ${current ? `step ${t.index + 1} of 5, ${current.label}` : t.note}">
        ${steps.map((s) => html`<li class="trk-seg ${s.state}"><span class="visually-hidden">${s.label}${s.state === 'done' ? ' (done)' : s.state === 'current' ? ' (now)' : ''}</span></li>`)}
      </ol>
      <p class="trk-now"><strong>${current ? current.label : STATUSES[r.status]?.label || r.status}</strong> · ${t.note}</p>
    </div>`;
  return html`<nav class="trk full ${t.tone ? `tone-${t.tone}` : ''}" aria-label="Progress" ${id ? html`id="${id}"` : ''}>
    <ol>
      ${steps.map(
        (s, i) =>
          html`<li class="trk-step ${s.state}" ${s.state === 'current' && !done ? html`aria-current="step"` : ''}>
            <span class="trk-dot" aria-hidden="true">${s.state === 'done' ? icon('check', 14) : i + 1}</span>
            <span class="trk-text"
              ><span class="trk-label">${s.label}</span>${s.when ? html`<span class="trk-date">${fmtDate(s.when)}</span>` : ''}</span
            >
            ${s.state === 'done' ? html`<span class="visually-hidden">(done)</span>` : ''}
          </li>`,
      )}
    </ol>
    <p class="trk-note" role="status">
      ${icon(t.tone === 'warn' ? 'question' : t.tone === 'bad' ? 'alert' : 'info', 16)}<span>${t.note}</span>
    </p>
  </nav>`;
}

/** A compact card for "Your requests": title, tracker, who's on it, due date and the one next action. */
export function requestCard(r, { me, names = {}, i = 0, showRequester = false } = {}) {
  const next = nextAction(me, r);
  const who = r.assignee_email && !['draft', 'pending_approval', 'rejected'].includes(r.status) ? r.assignee_email : null;
  const open = STATUSES[r.status]?.open;
  const href = `/requests/${r.ref}${next?.kind === 'answer' ? '#your-move' : ''}`;
  return html`<li class="rcard rise ${next ? 'has-next' : ''}" style="--i:${Math.min(i, 8)}">
    <div class="rcard-top">
      <a class="rcard-title" href="${href}" data-link>${r.title || 'Untitled request'}</a>
      ${next ? html`<a class="next-chip" href="${href}" data-link>${icon('arrowRight', 14)}${next.label}</a>` : ''}
    </div>
    <p class="rcard-meta small">
      <span class="ref">${r.ref}</span
      ><span>${r.type_name}</span
      >${showRequester ? html`<span>From ${nameOf(r.requester_email, names)}</span>` : ''}${r.project_name ? html`<span class="proj-tag">${icon('board', 13)}${r.project_name}</span>` : ''}
    </p>
    <p class="rcard-tags">${stageTagHtml(me, r)}</p>
    ${trackerHtml(r, { names, compact: true, me })}
    <p class="rcard-facts small">
      ${who ? html`<span class="fact">${avatar(who, nameOf(who, names), 'xs')}<span>${nameOf(who, names)}</span></span>` : html`<span class="fact muted">${icon('user', 14)}Not assigned yet</span>`}
      ${r.due_date ? html`<span class="fact ${r.overdue && open ? 'late' : ''}">${icon('calendar', 14)}${formatDue(r.due_date, open && r.status !== 'in_review')}</span>` : ''}
      ${r.estimated_date && open && r.status !== 'in_review' ? html`<span class="fact">${icon('clock', 14)}Estimated ${fmtDate(r.estimated_date)}</span>` : ''}
      ${r.followup_open ? html`<span class="fact quiet">${icon('bell', 14)}Update asked for</span>` : ''}
    </p>
  </li>`;
}

// ------------------------------------------------------------------ the readable brief

const has = (v) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length);

const PURPOSE_LABEL = Object.fromEntries(FILE_PURPOSES.map((p) => [p.value, p.label]));
/** A file's purpose and note, e.g. "Use in the design: the cover photo". */
export const purposeText = (f) => [PURPOSE_LABEL[f.purpose] || '', f.purpose_note || ''].filter(Boolean).join(': ');
/** The reference files, each with why it's there. */
function filesRow(files, errs) {
  const bad = files.find((f) => errs[`file-${f.id}`]);
  if (bad)
    return html`<div class="bd-row bad wide">
      <dt>Files</dt>
      <dd>
        <button type="button" class="link-btn bad-text" data-fix="file-${bad.id}">
          ${icon('alert', 14)}${bad.name}: ${errs[`file-${bad.id}`]}
        </button>
      </dd>
    </div>`;
  if (!files.length) return '';
  return html`<div class="bd-row wide">
    <dt>Files</dt>
    <dd>
      <ul class="bd-files">
        ${files.map(
          (f) =>
            html`<li>
              ${
                f.library_asset_id
                  ? html`<a href="${f.library_url}" target="_blank" rel="noopener"><strong>${f.name}</strong></a
                      ><span class="small muted"> · <span class="lib-tag">In the Asset Library</span></span>`
                  : html`<strong>${f.name}</strong>`
              }${purposeText(f) ? html`<span class="small muted"> · ${purposeText(f)}</span>` : ''}
            </li>`,
        )}
      </ul>
    </dd>
  </div>`;
}
/** Who asked, and from where (the profile; on a submitted request, as it was when they submitted). */
function requesterSec(p, names) {
  const items = [
    ['Name', p.name],
    ['Role', p.title],
    [p.vertical ? 'Vertical' : 'Department', p.vertical || p.department],
    ...(p.vertical && p.department ? [['Department', p.department]] : []),
    ['Region', p.region],
    ['Manager', p.manager ? nameOf(p.manager, names) : ''],
  ].filter(([, v]) => v);
  if (!items.length) return '';
  return html`<section class="bd-sec" data-sec="requester" aria-labelledby="bd-requester">
    <div class="bd-head"><h3 id="bd-requester">${icon('user', 18)}Requested by</h3></div>
    <dl class="bd-list">
      ${items.map(
        ([k, v]) =>
          html`<div class="bd-row">
            <dt>${k}</dt>
            <dd>${v}</dd>
          </div>`,
      )}
    </dl>
  </section>`;
}

/**
 * The brief as a manager and a designer read it: Goal, Audience, Deliverables, Message, References, Timing,
 * Approvals. Sections map to the brief's steps (catalog FLOW_STEPS) so editing a section edits that step.
 * @param {any} type
 * @param {{ title: string, brief: any, due_date?: string, priority?: string, approver?: string, needsApproval?: boolean,
 *   department?: string, watchers?: any[], files?: any[], names?: Record<string,string>, errors?: Record<string,string>,
 *   editable?: boolean, showTitle?: boolean, project?: string, answer?: (f: any, v: any) => any }} b
 */
export function briefDoc(type, b) {
  const brief = b.brief || {};
  const names = b.names || {};
  const errs = b.errors || {};
  const vis = visibleFields(type, brief);
  const val = (f) => (b.answer ? b.answer(f, brief[f.id]) : formatAnswer(f, brief[f.id]));
  // "Is there a specific number…? Yes" says nothing once the number itself is there.
  const rows = (fields) =>
    fields
      .filter((f) => !(f.id === 'has_count' && brief.has_count === 'yes' && has(brief.count)))
      .filter((f) => !f.assist && (has(brief[f.id]) || errs[f.id]))
      .map((f) => row(f.label.replace(/\?$/, ''), has(brief[f.id]) ? val(f) : '', f.id, f.type === 'textarea'));
  const row = (label, value, id, wide = false) =>
    errs[id]
      ? html`<div class="bd-row bad ${wide ? 'wide' : ''}">
          <dt>${label}</dt>
          <dd><button type="button" class="link-btn bad-text" data-fix="${id}">${icon('alert', 14)}${errs[id]}</button></dd>
        </div>`
      : value
        ? html`<div class="bd-row ${wide ? 'wide' : ''}">
            <dt>${label}</dt>
            <dd>${value}</dd>
          </div>`
        : '';
  const byStep = (step) => vis.filter((f) => stepOf(f) === step);
  const goal = byStep('goal').filter((f) => f.id === 'objective');
  const audience = byStep('goal').filter((f) => f.id !== 'objective');
  const sec = (id, step, title, ic, inner, extra = '') =>
    html`<section class="bd-sec" data-sec="${id}" aria-labelledby="bd-${id}">
      <div class="bd-head">
        <h3 id="bd-${id}">${icon(ic, 18)}${title}</h3>
        ${b.editable ? html`<button type="button" class="btn sm ghost" data-edit-step="${step}" aria-label="Edit ${title.toLowerCase()}">${icon('edit', 16)}Edit</button>` : ''}
      </div>
      ${extra}
      ${b.editable && !String(html`${inner}`).trim() ? html`<p class="bd-none small">None added</p>` : html`<dl class="bd-list">${inner}</dl>`}
    </section>`;
  const due = b.due_date ? fmtDate(b.due_date, { weekday: true, year: true }) : '';
  const prio = PRIORITIES.find((p) => p.value === b.priority);
  const own = brief.own_words;
  return html`<article class="brief-doc" aria-label="The brief">
    ${
      b.showTitle === false
        ? ''
        : html`<header class="bd-title">
            <p class="eyebrow">${type.name}${b.project ? html` · ${b.project}` : ''}</p>
            ${errs.title ? html`<p><button type="button" class="link-btn bad-text" data-fix="title">${icon('alert', 14)}${errs.title}</button></p>` : html`<h2 class="bd-h">${b.title || 'Untitled request'}</h2>`}
          </header>`
    }
    ${sec('goal', 'goal', 'Goal', 'target', rows(goal))} ${sec('audience', 'goal', 'Audience', 'users', rows(audience))}
    ${sec('deliverables', 'details', 'Deliverables', 'shapes', rows(byStep('details')), html`<p class="bd-note small">${icon('checkCircle', 14)}<span>You’ll get: ${type.deliverables}</span></p>`)}
    ${sec('message', 'message', 'Key message and must-haves', 'message', rows(byStep('message')))}
    ${sec('references', 'references', 'Examples and files', 'link', html`${rows(byStep('references'))}${filesRow(b.files || [], errs)}`)}
    ${sec(
      'timing',
      'timing',
      'Deadline',
      'calendar',
      html`${row('Needed by', due, 'due_date')}${rows(byStep('timing'))}${row('Priority', prio ? `${prio.label}: ${prio.hint}` : '', 'priority')}`,
    )}
    ${sec(
      'approvals',
      'timing',
      'Approvals and people',
      'checkCircle',
      html`${b.needsApproval ? row('Approver', b.approver ? nameOf(b.approver, names) : '', 'approver_email') : row('Approval', 'Not needed: goes straight to marketing', 'x')}
      ${row('Following', (b.watchers || []).map((w) => nameOf(w.email, names)).join(', '), 'watchers')}`,
    )}
    ${b.requester ? requesterSec(b.requester, names) : ''}
    ${
      own
        ? html`<details class="bd-own">
            <summary>${icon('chat', 16)}${b.editable ? 'In your own words' : 'In the requester’s own words'}</summary>
            <p class="rq-pre">${own}</p>
          </details>`
        : ''
    }
  </article>`;
}

export { FLOW_STEPS, BASE_FIELDS };

/** The tag for where a request is, in the requester's words, plus an Overdue / quiet flag (workflow.js stageTag). */
export function stageTagHtml(me, r) {
  const t = stageTag(me, r);
  return html`<span class="stage-tag t-${t.tone}">${t.tag}</span
    >${t.flag ? html`<span class="stage-flag ${r.overdue ? 'bad' : ''}">${icon(r.overdue ? 'alert' : 'clock', 12)}${t.flag}</span>` : ''}${releaseFlag(r)}`;
}
/** "Release needed / awaiting check / different release needed" on open requests (README "Media releases"). */
export function releaseFlag(r) {
  if (!['needed', 'uploaded', 'changes'].includes(r.release_state) || ['completed', 'cancelled'].includes(r.status)) return '';
  return releaseChip(r.release_state, { short: true });
}

/** The three groups people think in: Drafts · In progress · Delivered (Following has no drafts). */
export const GROUPS = [
  { id: 'drafts', label: 'Drafts', hint: 'Saved as you typed. Only you can see them.' },
  { id: 'progress', label: 'In progress', hint: 'Sent, and on its way: approval, the queue, the work and your review.' },
  { id: 'delivered', label: 'Delivered', hint: 'Finished or closed.' },
];
export { groupOf };
