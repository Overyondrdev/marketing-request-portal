// The "Yondr Tasks" card on a request page (README "Yondr Tasks"): once approved, the request is a project in Yondr
// Tasks. Progress (status, % done, next due date, "Open in Tasks") comes from Tasks AS THE VIEWER: people who can't see
// the project there get the request's own status only. GET /api/requests/:ref/tasks (src/lib/tasks.ts).
import { html, icon, fmtDate } from './ui.js';

/** The card, or '' when the request has no Tasks project. `t` = the endpoint's answer (null while loading). */
export function tasksCard(t, r, me) {
  if (!t || !t.linked) return '';
  const head = html`<div class="card-head"><h2 id="h-tasks">Yondr Tasks</h2></div>`;
  if (t.state === 'held')
    return html`<section class="card rq-card rq-tasks" aria-labelledby="h-tasks">
      ${head}
      <div class="card-body">
        <p class="small muted">The project in Yondr Tasks is set up once the media release is verified.</p>
      </div>
    </section>`;
  if (t.state === 'pending')
    return html`<section class="card rq-card rq-tasks" aria-labelledby="h-tasks">
      ${head}
      <div class="card-body">
        <p class="small muted">Setting up the project in Yondr Tasks. This happens automatically; check back in a minute.</p>
      </div>
    </section>`;
  if (t.state === 'failed')
    return html`<section class="card rq-card rq-tasks" aria-labelledby="h-tasks">
      ${head}
      <div class="card-body">
        <p class="small">Yondr Tasks couldn’t set up the project. A marketing lead can create it there by hand.</p>
      </div>
    </section>`;
  const p = t.progress;
  // Delivered or cancelled here: the request's own state, never the project's task count (the project is told too).
  if (t.closed)
    return html`<section class="card rq-card rq-tasks" aria-labelledby="h-tasks">
      ${head}
      <div class="card-body rq-tasks-body">
        <p class="rq-tasks-status">
          ${t.closed === 'delivered' ? html`${icon('check', 16)}<b>Delivered</b>` : html`<b>Cancelled</b>`}<span class="small muted"
            >${t.closed === 'delivered' ? 'The work was delivered here; the project in Yondr Tasks is wrapped up.' : 'This request was cancelled; its project in Yondr Tasks is archived.'}</span
          >
        </p>
        ${p ? html`<a class="btn sm" href="${p.url}" target="_blank" rel="noopener">${icon('external', 16)}Open in Tasks</a>` : ''}
      </div>
    </section>`;
  const ready =
    t.ready_to_deliver && r.assignee_email === me.email
      ? html`<p class="rq-tasks-ready" role="status">
          ${icon('check', 16)}<span>Every task is done in Yondr Tasks. Send the work for review, or mark it delivered.</span>
        </p>`
      : '';
  if (!p)
    return html`<section class="card rq-card rq-tasks" aria-labelledby="h-tasks">
      ${head}
      <div class="card-body">
        <p class="small muted">The marketing team is working on this in Yondr Tasks. Its status here: <b>${r.status_label}</b>.</p>
        ${ready}
      </div>
    </section>`;
  return html`<section class="card rq-card rq-tasks" aria-labelledby="h-tasks">
    ${head}
    <div class="card-body rq-tasks-body">
      <p class="rq-tasks-status">
        <b>${p.status || (p.complete ? 'Complete' : 'In progress')}</b><span class="small muted">${p.done} of ${p.total} tasks done</span>
      </p>
      <progress class="rq-tasks-bar" max="100" value="${p.percent}" aria-label="Done in Yondr Tasks">${p.percent}%</progress>
      <p class="small">
        <span class="muted">${p.percent}% done</span>${
          p.next_due ? html` · Next due <b>${fmtDate(p.next_due.date)}</b>${p.next_due.title ? html`: ${p.next_due.title}` : ''}` : ''
        }
      </p>
      ${ready}
      <a class="btn sm" href="${p.url}" target="_blank" rel="noopener">${icon('external', 16)}Open in Tasks</a>
    </div>
  </section>`;
}

/**
 * The plan (the marketing task framework, src/lib/plan.ts): each step, who does it and when it's due, as planned at
 * approval from the team's workload. Progress itself lives in Yondr Tasks (the card above).
 * @param {any[]} steps @param {Record<string,string>} names @param {(e:string,n:Record<string,string>)=>string} nameOf
 */
export function planCard(steps, names, nameOf, { end = null, due = null, printUrl = '', typeId = '' } = {}) {
  if (!steps || !steps.length) return '';
  const T = { P: 'Product', G: 'Growth', B: 'Brand', Q: 'Requester', X: 'Outside marketing', L: 'Marketing lead' };
  const day = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : '');
  const late = end && due && end > due;
  return html`<section class="card rq-card rq-plan" aria-labelledby="h-plan">
    <div class="card-head"><h2 id="h-plan">The plan</h2></div>
    <div class="card-body">
      <p class="small muted">
        ${end ? html`Planned to be ready by <strong>${day(end)}</strong>${late ? html` (after the requested ${day(due)}; the owner will agree a date with you)` : ''}.` : ''}
        <a href="/process${typeId ? '#' + typeId : ''}" target="_blank" rel="noopener">How this works</a>
      </p>
      <ol class="plan-steps">
        ${steps.map(
          (s) =>
            html`<li class="${s.after_delivery ? 'muted' : ''}">
              <span class="plan-t">${s.title}</span>
              <span class="small muted"
                >${s.assignee_email ? nameOf(s.assignee_email, names) : T[s.team] || ''}${s.after_delivery ? ' · after delivery' : s.due_date ? ` · ${day(s.due_date)}` : ''}</span
              >
              ${s.step_id === 'order_prints' && printUrl ? html`<a class="small" href="${printUrl}" target="_blank" rel="noopener">Open the print portal</a>` : ''}
            </li>`,
        )}
      </ol>
    </div>
  </section>`;
}
