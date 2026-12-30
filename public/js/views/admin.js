// People & routing (marketing leads and admins):
//   People   roles (admins only; owners locked), approvers, managers, vertical and department, active; vertical
//            corrections people suggested; the vertical and department rules (public/js/shared/departments.js)
//   Routing  per request type: on/off, who gets approved work, whether approval is needed
//   Process  process settings (PROCESS_SETTINGS in shared/workflow.js): admins change them, leads see them
//   Media release forms  the official release templates and the Operations contact (admins change them; README
//            "Media releases"), and open requests that need a release
//   Audit    who changed what

import { api } from '../lib/api.js';
import { store, isLead, loadMe } from '../lib/store.js';
import {
  html,
  icon,
  avatar,
  dialog,
  confirmDialog,
  toast,
  empty,
  spinner,
  debounce,
  setTitle,
  ago,
  nameOf,
  person,
  fmtDateTime,
  plural,
} from '../lib/ui.js';
import { ROLES, ROLE_LABELS, PROCESS_SETTINGS } from '../shared/workflow.js';
import { TIMEZONES, hourLabel } from '../shared/final-review.js';
import { CATEGORIES, DEPARTMENTS, TYPE_BY_ID, VERTICALS, TEMPLATE_FILE_ACCEPT } from '../shared/catalog.js';
import { PERSON_VERTICALS } from '../shared/departments.js';
import { releaseChip, loadReleaseForms } from '../lib/release-ui.js';

const TABS = [
  ['people', 'People', 'users'],
  ['types', 'Routing', 'route'],
  ['process', 'Process', 'settings'],
  ['releases', 'Media release forms', 'camera'],
  ['audit', 'Audit log', 'clipboard'],
];
const ROLE_HINT = {
  requester: 'Requests work and reviews it',
  marketing: 'Sees all requests, produces and delivers work',
  lead: 'Also assigns work, approves for anyone, sets routing and sees team reports',
  admin: 'Also manages people and roles',
};

export default async function (main, ctx) {
  setTitle('People & routing');
  if (!isLead()) {
    main.innerHTML = String(
      html`<div class="page narrow">
        ${empty('Admins only', 'Marketing leads and admins manage people and routing. Ask one if something needs changing.', { art: 'lock' })}
      </div>`,
    );
    return;
  }
  const tab = ctx.params.tab || 'people';
  main.innerHTML = String(
    html`<div class="page wide admin">
      <div class="page-head">
        <div>
          <p class="eyebrow">Marketing</p>
          <h1>People &amp; routing</h1>
          <p class="lede">Who can do what, who approves, and where each kind of approved work goes.</p>
        </div>
      </div>
      <nav class="tabs" aria-label="Sections">
        ${TABS.map(([id, l, i]) => html`<a class="tab" href="/admin${id === 'people' ? '' : '/' + id}" data-link ${id === tab ? html`aria-current="page"` : ''}>${icon(i, 18)}${l}</a>`)}
      </nav>
      <div data-out>${spinner()}</div>
    </div>`,
  );
  const out = main.querySelector('[data-out]');
  if (tab === 'types') return routing(out);
  if (tab === 'process') return processTab(out);
  if (tab === 'releases') return releasesTab(out);
  return peopleTab(out, tab === 'audit');
}

// ------------------------------------------------------------------ people
// Manager changes requesters suggested (src/api/managers.ts): admins approve or decline each one.
async function managerChanges(panel) {
  let d;
  try {
    d = await api.get('/api/admin/manager-suggestions');
  } catch {
    panel.innerHTML = '';
    return;
  }
  const n = (e) => nameOf(e, d.names);
  const draw = () => {
    if (!d.pending.length && !d.decided.length) return (panel.innerHTML = '');
    panel.innerHTML = String(
      html`<section class="card pad mgr-changes" id="managers" aria-labelledby="mgr-changes-h">
        <div class="card-head">
          <h2 id="mgr-changes-h">Manager changes</h2>
          <span class="small muted">${d.pending.length ? `${d.pending.length} waiting for you` : 'Nothing waiting'}</span>
        </div>
        <p class="small muted">
          People suggest a different manager when the one we have is wrong. Their manager approves their requests, so the change waits for
          an admin. Approving it also moves their drafts to the new manager.
        </p>
        ${
          d.pending.length
            ? html`<ul class="mgr-list">
                ${d.pending.map(
                  (x) =>
                    html`<li class="mgr-item" data-mgr-id="${x.id}">
                      <div>
                        <strong>${person(x.email, d.names)}</strong>
                        <span class="small mgr-move"
                          >${x.current_manager ? html`${person(x.current_manager, d.names, { size: 'xs' })} → ` : ''}<strong
                            >${person(x.suggested_manager, d.names, { size: 'xs' })}</strong
                          ></span
                        >
                        <span class="tiny muted">${ago(x.created_at)}${x.note ? html` · “${x.note}”` : ''}</span>
                      </div>
                      <div class="btn-row">
                        <button
                          type="button"
                          class="btn sm primary"
                          data-mgr-decide="approve"
                          aria-label="Approve ${n(x.suggested_manager)} as ${n(x.email)}’s manager"
                        >
                          ${icon('check', 16)}Approve
                        </button>
                        <button
                          type="button"
                          class="btn sm ghost"
                          data-mgr-decide="decline"
                          aria-label="Decline ${n(x.suggested_manager)} as ${n(x.email)}’s manager"
                        >
                          Decline
                        </button>
                      </div>
                    </li>`,
                )}
              </ul>`
            : ''
        }
        ${
          d.decided.length
            ? html`<details class="mgr-done">
                <summary class="small">Recently decided (${d.decided.length})</summary>
                <ul class="small">
                  ${d.decided.map(
                    (x) =>
                      html`<li>
                        ${n(x.email)} → ${n(x.suggested_manager)}: <strong>${x.status === 'approved' ? 'approved' : 'declined'}</strong> by
                        ${n(x.decided_by)} ${ago(x.decided_at)}
                      </li>`,
                  )}
                </ul>
              </details>`
            : ''
        }
      </section>`,
    );
  };
  draw();
  if (location.hash === '#managers') panel.querySelector('#managers')?.scrollIntoView();
  panel.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-mgr-decide]');
    if (!b) return;
    const id = b.closest('[data-mgr-id]').dataset.mgrId;
    let note = '';
    if (b.dataset.mgrDecide === 'decline') {
      const v = await dialog({
        title: 'Decline this manager change?',
        text: 'They keep the manager they have. Tell them why, so they know what to do next.',
        body: html`<label class="label" for="mgr-why">Note <span class="opt">Optional</span></label
          ><textarea class="textarea" id="mgr-why" name="note" rows="3" maxlength="300"></textarea>`,
        confirm: 'Decline',
        tone: 'danger',
      });
      if (v === null) return;
      note = v.note || '';
    }
    b.disabled = true;
    try {
      const r = await api.post(`/api/admin/manager-suggestions/${id}`, { decision: b.dataset.mgrDecide, note });
      d.pending = r.pending;
      d.decided = r.decided;
      Object.assign(d.names, r.names);
      toast(b.dataset.mgrDecide === 'approve' ? 'Approved. Their requests now go to the new manager.' : 'Declined. They’ve been told.');
      draw();
      panel.querySelector('[data-mgr-decide]')?.focus();
    } catch (err) {
      b.disabled = false;
      toast(err.message, { error: true });
    }
  });
}

async function peopleTab(out, auditOnly) {
  let d;
  try {
    d = await api.get('/api/admin/people');
  } catch (e) {
    out.innerHTML = String(empty('We couldn’t load people', e.message, { art: 'alert' }));
    return;
  }
  if (auditOnly) return auditTab(out, d.audit, d.people);
  let q = '';
  let roleFilter = '';
  const names = Object.fromEntries(d.people.map((p) => [p.email, p.name]));

  out.innerHTML = String(
    html`${
        d.can_edit_roles
          ? html`<div data-mgr-panel></div>
              <div data-v-panel></div>`
          : ''
      }
      <div class="filters">
        <div class="filter-search">
          <label class="visually-hidden" for="pq">Search people</label>${icon('search', 18)}<input
            class="input"
            id="pq"
            type="search"
            placeholder="Search name, email, vertical or department"
            autocomplete="off"
          />
        </div>
        <label class="visually-hidden" for="prole">Role</label>
        <select class="select" id="prole">
          <option value="">All roles</option>
          ${ROLES.map((r) => html`<option value="${r}">${ROLE_LABELS[r]}</option>`)}
          <option value="approver">Approvers</option>
          <option value="no_approval">No approval needed</option>
        </select>
        ${d.can_edit_roles ? html`<button type="button" class="btn" data-import>${icon('upload', 18)}Import reporting lines</button>` : ''}
        <button type="button" class="btn primary" data-add>${icon('plus', 18)}Add person</button>
      </div>
      <div class="role-key">
        ${ROLES.map((r) => html`<span><strong>${ROLE_LABELS[r]}</strong> ${ROLE_HINT[r]}</span>`)}<span
          ><strong>Approver</strong> Can be chosen to approve requests (usually managers)</span
        >
      </div>
      ${!d.can_edit_roles ? html`<p class="small muted">Only admins can change roles. You can set approvers, managers and departments.</p>` : ''}
      <p class="result-count small muted" data-count></p>
      <div class="table-wrap card">
        <table class="table people-table">
          <thead>
            <tr>
              <th scope="col">Person</th>
              <th scope="col">Vertical</th>
              <th scope="col">Department</th>
              <th scope="col">Manager</th>
              <th scope="col">Role</th>
              <th scope="col">Approver</th>
              <th scope="col">Active</th>
              <th scope="col" class="num">Requests</th>
              <th scope="col" class="num">Open work</th>
              <th scope="col"><span class="visually-hidden">Edit</span></th>
            </tr>
          </thead>
          <tbody data-rows></tbody>
        </table>
      </div>
      <div data-rules></div>`,
  );

  const mgrPanel = out.querySelector('[data-mgr-panel]');
  if (mgrPanel) managerChanges(mgrPanel);
  const vPanel = out.querySelector('[data-v-panel]');
  if (vPanel)
    verticalChanges(vPanel, async () => {
      d = await api.get('/api/admin/people');
      rows();
    });
  rulesPanel(out.querySelector('[data-rules]'), async () => {
    d = await api.get('/api/admin/people');
    rows();
  });
  const tbody = out.querySelector('[data-rows]');
  function rows() {
    const ql = q.toLowerCase();
    const list = d.people.filter(
      (p) =>
        (!ql ||
          [p.name, p.email, p.department, p.department_auto, p.vertical, p.vertical_auto, p.title].join(' ').toLowerCase().includes(ql)) &&
        (!roleFilter || (roleFilter === 'approver' ? p.is_approver : roleFilter === 'no_approval' ? p.no_approval : p.role === roleFilter)),
    );
    out.querySelector('[data-count]').textContent = `${list.length} ${list.length === 1 ? 'person' : 'people'}`;
    tbody.innerHTML = String(
      html`${
        list.length
          ? list.map((p) => {
              const me = p.email === store.me.email;
              const lockRole = !d.can_edit_roles || p.owner || me;
              return html`<tr data-email="${p.email}" class="${p.active === 0 ? 'inactive' : ''}">
                <th scope="row">
                  <span class="person"
                    >${avatar(p.email, p.name, 'sm')}<span class="stack tight"
                      ><span class="nm"
                        >${p.name || nameOf(p.email)}${me ? ' (you)' : ''}${p.owner ? html` <span class="badge plain t-done">Owner</span>` : ''}${
                          p.no_approval && p.active !== 0 ? html` <span class="badge plain">No approval needed</span>` : ''
                        }${
                          p.skip_final_review && p.active !== 0
                            ? html` <span class="badge plain" title="Their approvals skip final review">Straight to work</span>`
                            : ''
                        }${
                          p.approver_email && p.active !== 0
                            ? html` <span class="badge plain" title="Their requests are approved by ${nameOf(p.approver_email, names)}"
                                >Approved by ${nameOf(p.approver_email, names)}</span
                              >`
                            : ''
                        }</span
                      ><span class="tiny muted">${p.title ? `${p.title} · ` : ''}${p.email}</span></span
                    ></span
                  >
                </th>
                <td class="nowrap">${placeCell(p, 'vertical')}</td>
                <td class="nowrap">${placeCell(p, 'department')}</td>
                <td class="nowrap">
                  ${p.manager_email ? person(p.manager_email, names, { size: 'xs' }) : html`<span class="muted">—</span>`}
                </td>
                <td>
                  ${
                    lockRole
                      ? html`<span
                          class="role-pill r-${p.role}"
                          title="${p.owner ? 'Owners are always admins' : me ? 'You can’t change your own role' : 'Only admins can change roles'}"
                          >${ROLE_LABELS[p.role]}</span
                        >`
                      : html`<label class="visually-hidden" for="role-${p.email}">Role for ${p.name}</label
                          ><select class="select sm" id="role-${p.email}" data-field="role">
                            ${ROLES.map((r) => html`<option value="${r}" ${p.role === r ? 'selected' : ''}>${ROLE_LABELS[r]}</option>`)}
                          </select>`
                  }
                </td>
                <td>
                  <label class="switch"
                    ><input
                      type="checkbox"
                      role="switch"
                      data-field="is_approver"
                      ${p.is_approver ? 'checked' : ''}
                      ${p.owner ? 'disabled' : ''}
                      aria-label="${p.name} can approve requests" /><span></span
                  ></label>
                </td>
                <td>
                  <label class="switch"
                    ><input
                      type="checkbox"
                      role="switch"
                      data-field="active"
                      ${p.active !== 0 ? 'checked' : ''}
                      ${me || p.owner ? 'disabled' : ''}
                      aria-label="${p.name} is active" /><span></span
                  ></label>
                </td>
                <td class="num">${p.requests ?? 0}</td>
                <td class="num">${p.open_assigned ?? 0}</td>
                <td><button type="button" class="icon-btn" data-edit aria-label="Edit ${p.name}">${icon('edit', 18)}</button></td>
              </tr>`;
            })
          : html`<tr>
              <td colspan="10">${empty('No one matches', 'Try another search, or add the person.', { art: 'search' })}</td>
            </tr>`
      }`,
    );
  }
  rows();

  async function save(email, body, msg) {
    try {
      d = await api.put(`/api/admin/people/${encodeURIComponent(email)}`, body);
      Object.assign(names, Object.fromEntries(d.people.map((p) => [p.email, p.name])));
      rows();
      toast(msg);
      return true;
    } catch (e) {
      toast(e.message, { error: true });
      rows();
      return false;
    }
  }

  tbody.addEventListener('change', async (e) => {
    const f = e.target.dataset.field;
    if (!f) return;
    const tr = e.target.closest('tr');
    const p = d.people.find((x) => x.email === tr.dataset.email);
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    if (f === 'active' && !v) {
      const ok = await confirmDialog(
        `Deactivate ${p.name}?`,
        `They lose their role${p.is_approver ? ' and approver flag' : ''} and can no longer act on requests. Their requests stay, and anything waiting on them can be reassigned. Reactivating gives them plain access back.`,
        'Deactivate',
      );
      if (!ok) return rows();
    }
    const msg =
      f === 'role'
        ? `${p.name} is now ${ROLE_LABELS[v].toLowerCase()}.`
        : f === 'is_approver'
          ? `${p.name} ${v ? 'can now approve requests' : 'is no longer an approver'}.`
          : `${p.name} is ${v ? 'active' : 'deactivated'}.`;
    save(p.email, { [f]: v }, msg);
  });
  tbody.addEventListener('click', async (e) => {
    if (!e.target.closest('[data-edit]')) return;
    const p = d.people.find((x) => x.email === e.target.closest('tr').dataset.email);
    const v = await personDialog(p, d);
    if (v) save(p.email, v, `${v.name || p.name} updated.`);
  });
  out.querySelector('#pq').addEventListener(
    'input',
    debounce((e) => {
      q = e.target.value.trim();
      rows();
    }, 150),
  );
  out.querySelector('#prole').addEventListener('change', (e) => {
    roleFilter = e.target.value;
    rows();
  });
  out.querySelector('[data-import]')?.addEventListener('click', async () => {
    if (await importLines()) {
      d = await api.get('/api/admin/people');
      Object.assign(names, Object.fromEntries(d.people.map((p) => [p.email, p.name])));
      rows();
    }
  });
  out.querySelector('[data-add]').addEventListener('click', async () => {
    const v = await personDialog(null, d);
    if (!v) return;
    const email = v.email.trim().toLowerCase();
    delete v.email;
    if (!d.can_edit_roles) delete v.role;
    save(email, v, `${v.name || email} added.`);
  });
}

// ------------------------------------------------------------------ import reporting lines (admins)
// Paste an org chart (src/api/reporting-lines.ts): preview first, then apply only after confirming.
const FIELD_LABEL = {
  name: 'name',
  manager_email: 'manager',
  vertical: 'vertical',
  department: 'department',
  region: 'region',
  title: 'title',
  territory: 'territory',
};
async function importLines() {
  let text = '';
  let source = '';
  for (;;) {
    const v = await dialog({
      title: 'Import reporting lines',
      text: 'Paste rows from a spreadsheet or a CSV: one person per row. Names are matched to the Yondr directory; nothing changes until you confirm the preview.',
      confirm: 'Preview',
      wide: true,
      body: html`<div class="field">
          <label class="label" for="rl-text">Rows <span class="req">*</span></label
          ><textarea class="textarea mono" id="rl-text" name="text" rows="10" required autofocus spellcheck="false">${text}</textarea
          ><span class="hint"
            >Columns, with or without a header row: <strong>name or email</strong>, <strong>manager</strong> (name or email), vertical,
            region, title, territory, department. Blank cells change nothing; a vertical or department someone chose stays. A person’s
            manager approves their requests.</span
          >
        </div>
        <div class="field">
          <label class="label" for="rl-source">What is this? (for the audit log)</label
          ><input
            class="input"
            id="rl-source"
            name="source"
            maxlength="200"
            value="${source}"
            placeholder="e.g. Org chart: Sales, from the VP"
          />
        </div>`,
    });
    if (!v) return false;
    text = v.text;
    source = v.source;
    let p;
    try {
      p = await api.post('/api/admin/reporting-lines/preview', { text });
    } catch (e) {
      toast(e.message, { error: true });
      continue;
    }
    const s = p.summary;
    const ready = p.rows.filter((r) => r.status === 'ready');
    const unresolved = p.rows.filter((r) => r.status === 'unresolved');
    const change = (k, c) =>
      k === 'manager_email'
        ? html`<li>manager → <strong>${c.to}</strong>${c.from ? html` <span class="muted">(was ${c.from})</span>` : ''}</li>`
        : html`<li>
            ${FIELD_LABEL[k] || k} → <strong>${c.to}</strong>${c.from ? html` <span class="muted">(was ${c.from})</span>` : ''}
          </li>`;
    const go = await dialog({
      title: 'Check the import',
      text: `${s.rows} rows: ${s.ready} to update${s.new_people ? ` (${s.new_people} not in the portal yet)` : ''}, ${s.unchanged} already up to date, ${s.unresolved} unresolved.`,
      wide: true,
      confirm: ready.length || p.approvers.length ? `Apply ${ready.length} ${ready.length === 1 ? 'change' : 'changes'}` : 'Done',
      alt: 'Back to edit',
      tone: 'primary',
      body: html`<div class="rl-preview">
        ${
          unresolved.length
            ? html`<section aria-labelledby="rl-unres">
                <h3 id="rl-unres" class="rl-h">Unresolved (nothing is written for these)</h3>
                <ul class="rl-list">
                  ${unresolved.map(
                    (r) =>
                      html`<li class="rl-bad">
                        <strong>Row ${r.line}: ${r.input.person || '—'}</strong>${r.input.manager ? html` → ${r.input.manager}` : ''}
                        <ul>
                          ${r.problems.map((x) => html`<li>${x}</li>`)}
                        </ul>
                        ${r.candidates.length ? html`<p class="small muted">Did you mean: ${r.candidates.map((c) => `${c.name} (${c.email})`).join('; ')}?</p>` : ''}
                      </li>`,
                  )}
                </ul>
              </section>`
            : ''
        }
        ${
          p.approvers.length
            ? html`<section aria-labelledby="rl-appr">
                <h3 id="rl-appr" class="rl-h">Become approvers</h3>
                <p class="small">
                  ${p.approvers.map((a) => `${a.name} (${a.email})`).join('; ')}: they manage someone here and can’t approve yet.
                </p>
              </section>`
            : ''
        }
        ${
          ready.length
            ? html`<section aria-labelledby="rl-ready">
                <h3 id="rl-ready" class="rl-h">Changes</h3>
                <ul class="rl-list">
                  ${ready.map(
                    (r) =>
                      html`<li>
                        <strong>${r.person.name}</strong>
                        <span class="tiny muted">${r.person.email}${r.is_new ? ' · new to the portal' : ''}</span>
                        <ul>
                          ${Object.entries(r.changes).map(([k, c]) => change(k, c))}
                          ${(r.kept || []).map((k) => html`<li class="muted">${k}</li>`)}
                        </ul>
                      </li>`,
                  )}
                </ul>
              </section>`
            : html`<p class="small muted">Nothing to change.</p>`
        }
      </div>`,
    });
    if (go === 'alt') continue;
    if (!go || (!ready.length && !p.approvers.length)) return false;
    try {
      const r = await api.post('/api/admin/reporting-lines/apply', { text, source, confirm: true });
      toast(
        `Imported: ${r.applied} updated${r.approvers ? `, ${r.approvers} new approvers` : ''}${r.unresolved.length ? `, ${r.unresolved.length} unresolved` : ''}.`,
      );
      return true;
    } catch (e) {
      toast(e.message, { error: true });
    }
  }
}

function personDialog(p, d) {
  return dialog({
    title: p ? `Edit ${p.name}` : 'Add a person',
    text: p
      ? p.email
      : 'They can sign in with their Yondr email straight away. Adding them first lets you set their role and manager before they arrive.',
    confirm: p ? 'Save' : 'Add person',
    body: html`<div class="grid cols-2 dialog-grid">
      ${
        p
          ? ''
          : html`<div class="field span-2">
              <label class="label" for="pd-email">Email <span class="req">*</span></label
              ><input
                class="input"
                id="pd-email"
                name="email"
                type="email"
                data-people
                required
                pattern="[^@\\s]+@overyondr\\.com"
                placeholder="Type their name"
                autofocus
              /><span class="hint">Pick them from the Yondr directory, or type an @overyondr.com address.</span>
            </div>`
      }
      <div class="field">
        <label class="label" for="pd-name">Name</label
        ><input class="input" id="pd-name" name="name" value="${p?.name || ''}" maxlength="80" />
      </div>
      <div class="field">
        <label class="label" for="pd-title">Job title</label
        ><input class="input" id="pd-title" name="title" value="${p?.title || ''}" maxlength="80" />
      </div>
      <div class="field">
        <label class="label" for="pd-vertical">Vertical</label
        ><select class="select" id="pd-vertical" name="vertical" aria-describedby="pd-vertical-h">
          <option value="">Automatic${auto(p, 'vertical') ? ` (${auto(p, 'vertical')})` : ''}</option>
          ${PERSON_VERTICALS.map((x) => html`<option ${chosen(p, 'vertical') === x ? 'selected' : ''}>${x}</option>`)}
        </select>
        <span class="hint" id="pd-vertical-h">Worked out from the staff directory. Choose one only to override it.</span>
      </div>
      <div class="field">
        <label class="label" for="pd-dept">Department</label
        ><select class="select" id="pd-dept" name="department" aria-describedby="pd-dept-h">
          <option value="">${auto(p, 'department') ? `Automatic (${auto(p, 'department')})` : '—'}</option>
          ${DEPARTMENTS.map((x) => html`<option ${chosen(p, 'department') === x ? 'selected' : ''}>${x}</option>`)}
        </select>
        <span class="hint" id="pd-dept-h"
          >${chosen(p, 'department') && p?.department_source === 'you' ? 'They chose this themselves.' : 'Pre-filled from the staff directory until someone chooses.'}</span
        >
      </div>
      <div class="field">
        <label class="label" for="pd-region">Region</label
        ><input class="input" id="pd-region" name="region" value="${p?.region || ''}" maxlength="60" placeholder="e.g. Western US" />
      </div>
      <div class="field">
        <label class="label" for="pd-territory">Territory</label
        ><input class="input" id="pd-territory" name="territory" value="${p?.territory || ''}" maxlength="80" placeholder="e.g. CA/HI" />
      </div>
      <div class="field">
        <label class="label" for="pd-mgr">Manager (default approver)</label
        ><input
          class="input"
          id="pd-mgr"
          name="manager_email"
          type="email"
          data-people
          value="${p?.manager_email || ''}"
          placeholder="Type their name"
        />
      </div>
      ${
        d.can_edit_roles && !p?.owner && p?.email !== store.me.email
          ? html`<div class="field">
              <label class="label" for="pd-role">Role</label
              ><select class="select" id="pd-role" name="role">
                ${ROLES.map((r) => html`<option value="${r}" ${(p?.role || 'requester') === r ? 'selected' : ''}>${ROLE_LABELS[r]}</option>`)}
              </select>
            </div>`
          : ''
      }
      <div class="field switch-field">
        <label class="switch"
          ><input
            type="checkbox"
            role="switch"
            name="is_approver"
            ${p?.is_approver ? 'checked' : ''}
            ${p?.owner ? 'disabled' : ''}
          /><span></span>Can approve requests</label
        >
      </div>
      ${
        d.can_edit_roles
          ? html`<div class="field switch-field">
                <label class="switch"
                  ><input
                    type="checkbox"
                    role="switch"
                    name="no_approval"
                    aria-describedby="pd-noappr-h"
                    ${p?.no_approval ? 'checked' : ''}
                  /><span></span>No approval needed</label
                >
                <span class="hint" id="pd-noappr-h">Their requests go straight to the marketing queue, like a marketing lead’s.</span>
              </div>
              <div class="field switch-field">
                <label class="switch"
                  ><input
                    type="checkbox"
                    role="switch"
                    name="skip_final_review"
                    aria-describedby="pd-skipfr-h"
                    ${p?.skip_final_review ? 'checked' : ''}
                  /><span></span>Approvals go straight to work (no final review)</label
                >
                <span class="hint" id="pd-skipfr-h"
                  >A request they approve goes to the marketing team without waiting for final review.</span
                >
              </div>
              <div class="field">
                <label class="label" for="pd-approver">Their requests are approved by</label>
                <input
                  class="input"
                  id="pd-approver"
                  name="approver_email"
                  type="email"
                  data-people
                  autocomplete="off"
                  placeholder="Their manager (type a name to choose someone else)"
                  value="${p?.approver_email || ''}"
                  aria-describedby="pd-appr-h"
                />
                <span class="hint" id="pd-appr-h"
                  >Instead of their manager or their vertical's approver, e.g. for leaders whose manager doesn't approve requests in the
                  portal. Empty: the usual routing.</span
                >
              </div>`
          : ''
      }
    </div>`,
    // Picking a new person from the Yondr directory fills in their name and job title too.
    onOpen: (dlg) =>
      dlg.querySelector('#pd-email')?.addEventListener('people:select', (e) => {
        const { name, title } = e.detail || {};
        if (name) dlg.querySelector('#pd-name').value = name;
        if (title && !dlg.querySelector('#pd-title').value) dlg.querySelector('#pd-title').value = title;
      }),
  }).then((v) => {
    if (!v) return null;
    if (p?.owner) delete v.is_approver;
    if (!d.can_edit_roles) {
      delete v.no_approval;
      delete v.skip_final_review;
      delete v.approver_email;
    } else if (!v.approver_email) v.approver_email = null;
    if (!v.manager_email) v.manager_email = null;
    return v;
  });
}

// ------------------------------------------------------------------ vertical and department
// A person's vertical is worked out automatically, their department is their selection; both are pre-filled from the
// staff directory (public/js/shared/departments.js). "Automatic" = nothing decided, so what the directory says shows.
// The add field of a vertical_people setting: Approver by vertical keeps its original ids (pv-commercial, …).
const pvId = (key, vt) => `pv-${key === 'vertical_approvers' ? '' : key.replace(/_/g, '-') + '-'}${vt.replace(/\W+/g, '-').toLowerCase()}`;
const chosen = (p, f) => (p && p[f] && p[`${f}_source`] !== 'directory' ? p[f] : '');
const auto = (p, f) => (p ? p[`${f}_auto`] || (p[`${f}_source`] === 'directory' ? p[f] : '') || '' : '');
function placeCell(p, f) {
  const c = chosen(p, f);
  if (c) return html`${c}`;
  const a = auto(p, f);
  return a ? html`<span class="muted" title="From the staff directory">${a}</span>` : html`<span class="muted">—</span>`;
}

// Vertical corrections people suggested (src/api/verticals.ts): admins approve or decline each one.
async function verticalChanges(panel, onDecided) {
  let d;
  try {
    d = await api.get('/api/admin/vertical-suggestions');
  } catch {
    panel.innerHTML = '';
    return;
  }
  const n = (e) => nameOf(e, d.names);
  const draw = () => {
    if (!d.pending.length && !d.decided.length) return (panel.innerHTML = '');
    panel.innerHTML = String(
      html`<section class="card pad mgr-changes" id="verticals" aria-labelledby="v-changes-h">
        <div class="card-head">
          <h2 id="v-changes-h">Vertical corrections</h2>
          <span class="small muted">${d.pending.length ? `${d.pending.length} waiting for you` : 'Nothing waiting'}</span>
        </div>
        <p class="small muted">
          Verticals are worked out from the staff directory. When one is wrong, the person tells us here. Requests route by vertical, so the
          change waits for an admin.
        </p>
        ${
          d.pending.length
            ? html`<ul class="mgr-list">
                ${d.pending.map(
                  (x) =>
                    html`<li class="mgr-item" data-v-id="${x.id}">
                      <div>
                        <strong>${person(x.email, d.names)}</strong>
                        <span class="small mgr-move"
                          >${x.current_vertical ? `${x.current_vertical} → ` : ''}<strong>${x.suggested_vertical}</strong></span
                        >
                        <span class="tiny muted">${ago(x.created_at)}${x.note ? html` · “${x.note}”` : ''}</span>
                      </div>
                      <div class="btn-row">
                        <button
                          type="button"
                          class="btn sm primary"
                          data-v-decide="approve"
                          aria-label="Approve ${x.suggested_vertical} for ${n(x.email)}"
                        >
                          ${icon('check', 16)}Approve
                        </button>
                        <button
                          type="button"
                          class="btn sm ghost"
                          data-v-decide="decline"
                          aria-label="Decline ${x.suggested_vertical} for ${n(x.email)}"
                        >
                          Decline
                        </button>
                      </div>
                    </li>`,
                )}
              </ul>`
            : ''
        }
        ${
          d.decided.length
            ? html`<details class="mgr-done">
                <summary class="small">Recently decided (${d.decided.length})</summary>
                <ul class="small">
                  ${d.decided.map(
                    (x) =>
                      html`<li>
                        ${n(x.email)} → ${x.suggested_vertical}: <strong>${x.status === 'approved' ? 'approved' : 'declined'}</strong> by
                        ${n(x.decided_by)} ${ago(x.decided_at)}
                      </li>`,
                  )}
                </ul>
              </details>`
            : ''
        }
      </section>`,
    );
  };
  draw();
  if (location.hash === '#verticals') panel.querySelector('#verticals')?.scrollIntoView();
  panel.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-v-decide]');
    if (!b) return;
    const id = b.closest('[data-v-id]').dataset.vId;
    let note = '';
    if (b.dataset.vDecide === 'decline') {
      const v = await dialog({
        title: 'Decline this vertical correction?',
        text: 'Their vertical stays as it is. Tell them why, so they know what to do next.',
        body: html`<label class="label" for="v-why">Note <span class="opt">Optional</span></label
          ><textarea class="textarea" id="v-why" name="note" rows="3" maxlength="300"></textarea>`,
        confirm: 'Decline',
        tone: 'danger',
      });
      if (v === null) return;
      note = v.note || '';
    }
    b.disabled = true;
    try {
      d = await api.post(`/api/admin/vertical-suggestions/${id}`, { decision: b.dataset.vDecide, note });
      toast(b.dataset.vDecide === 'approve' ? 'Approved. Their requests now route by the new vertical.' : 'Declined. They’ve been told.');
      draw();
      onDecided?.();
      panel.querySelector('[data-v-decide]')?.focus();
    } catch (err) {
      b.disabled = false;
      toast(err.message, { error: true });
    }
  });
}

// The rules that work out vertical and department (owners and admins change them; leads see them). Stored as data
// (setting `profile_rules`, audited), so a change from HR needs no code.
async function rulesPanel(box, onSynced) {
  if (!box) return;
  let d;
  try {
    d = await api.get('/api/admin/profile-rules');
  } catch {
    box.innerHTML = '';
    return;
  }
  const list = (a) => (a || []).join(', ');
  const counts = (o) =>
    Object.entries(o || {})
      .filter(([, n]) => n)
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `${k} ${n}`)
      .join(' · ');
  const group = (g, names, title, hint) =>
    html`<fieldset class="rules-group">
      <legend>${title}</legend>
      <p class="small muted">${hint}</p>
      <div class="table-wrap">
        <table class="table rules-table">
          <thead>
            <tr>
              <th scope="col">${g === 'verticals' ? 'Vertical' : 'Department'}</th>
              <th scope="col">Words in a job title</th>
              <th scope="col">Other names (directory team, org chart)</th>
            </tr>
          </thead>
          <tbody>
            ${names.map((name) => {
              const r = d.rules[g][name] || { titles: [], aliases: [] };
              const k = `${g}-${name}`.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
              return html`<tr data-rule="${g}" data-name="${name}">
                <th scope="row">${name}</th>
                <td>
                  <label class="visually-hidden" for="rt-${k}">Words in a job title for ${name}</label
                  ><input
                    class="input sm"
                    id="rt-${k}"
                    data-titles
                    value="${list(r.titles)}"
                    placeholder="Words in a job title"
                    ${d.can_edit ? '' : 'readonly'}
                  />
                </td>
                <td>
                  <label class="visually-hidden" for="ra-${k}">Other names for ${name}</label
                  ><input
                    class="input sm"
                    id="ra-${k}"
                    data-aliases
                    value="${list(r.aliases)}"
                    placeholder="Other names"
                    ${d.can_edit ? '' : 'readonly'}
                  />
                </td>
              </tr>`;
            })}
          </tbody>
        </table>
      </div>
    </fieldset>`;
  const draw = () => {
    const pv = d.preview;
    box.innerHTML = String(
      html`<section class="card pad rules-card" id="rules" aria-labelledby="rules-h">
        <div class="card-head">
          <h2 id="rules-h">Vertical and department rules</h2>
          <span class="small muted"
            >${d.updated_at ? `Changed by ${nameOf(d.updated_by)} ${ago(d.updated_at)}` : 'The standard rules'}</span
          >
        </div>
        <p class="small muted">
          Everyone’s vertical is worked out automatically, and their department is pre-filled, from the staff directory: its team column,
          then their job title, then their manager’s. Anyone who fits none of the four verticals is Inside Team. What a person, an admin or
          an imported org chart chose is never replaced. Separate words with commas; the longest matching word wins, and a tie fills in
          nothing. “=President” matches only that exact title.
        </p>
        <p class="small"><strong>Today:</strong> ${counts(pv.totals.vertical)}.</p>
        <p class="small">
          <strong>Departments:</strong>
          ${counts(pv.totals.department) || 'none yet'}${pv.department.unknown ? ` · not known ${pv.department.unknown}` : ''}.
        </p>
        <form data-rules-form>
          ${group('verticals', d.verticals, 'Verticals', 'Inside Team is for anyone who fits none of the four. Requests route by vertical (Process → Approver by vertical); Inside Team goes to the manager.')}
          ${group('departments', d.departments, 'Departments', 'The list people choose from. Only the words and other names change here.')}
          ${
            d.can_edit
              ? html`<div class="btn-row">
                  <button type="submit" class="btn primary">${icon('check', 18)}Save rules</button>
                  <button type="button" class="btn" data-rules-sync>${icon('refresh', 18)}Fill in from the directory now</button>
                  <span class="small muted"
                    >${pv.changed ? `${pv.changed} ${pv.changed === 1 ? 'person' : 'people'} would be updated.` : 'Everyone is up to date.'}</span
                  >
                </div>`
              : html`<p class="small muted">Only admins can change the rules.</p>`
          }
        </form>
      </section>`,
    );
  };
  draw();
  box.addEventListener('submit', async (e) => {
    if (!e.target.matches('[data-rules-form]')) return;
    e.preventDefault();
    const rules = { verticals: {}, departments: {} };
    for (const tr of box.querySelectorAll('[data-rule]'))
      rules[tr.dataset.rule][tr.dataset.name] = {
        titles: tr.querySelector('[data-titles]').value.split(','),
        aliases: tr.querySelector('[data-aliases]').value.split(','),
      };
    try {
      d = await api.put('/api/admin/profile-rules', { rules });
      draw();
      toast('Rules saved. Pre-filled values follow them from now on.');
    } catch (err) {
      toast(err.message, { error: true });
    }
  });
  box.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-rules-sync]');
    if (!b) return;
    b.disabled = true;
    try {
      const r = await api.post('/api/admin/profile-rules/sync', {});
      toast(
        r.changed
          ? `Updated ${r.changed} ${r.changed === 1 ? 'person' : 'people'} from the staff directory.`
          : 'Everyone is already up to date.',
      );
      d = await api.get('/api/admin/profile-rules');
      draw();
      onSynced?.();
    } catch (err) {
      b.disabled = false;
      toast(err.message, { error: true });
    }
  });
}

function auditTab(out, audit, people) {
  const names = Object.fromEntries(people.map((p) => [p.email, p.name]));
  const typeName = (id) => TYPE_BY_ID[id]?.name || id;
  const describe = (a) => {
    let det = {};
    try {
      det = JSON.parse(a.detail || '{}');
    } catch {}
    if (a.action === 'person_updated') {
      const { source, via, reason, note, ...rest } = det;
      const why = [source, reason, note].filter(Boolean).join(', ');
      const parts = Object.entries(rest)
        .map(([k, v]) =>
          k === 'role'
            ? `role → ${ROLE_LABELS[v] || v}`
            : k === 'is_approver'
              ? v
                ? 'made an approver'
                : 'removed as approver'
              : k === 'no_approval'
                ? v
                  ? 'marked “No approval needed”'
                  : 'needs approval again'
                : k === 'skip_final_review'
                  ? v
                    ? 'approvals now go straight to work'
                    : 'approvals go to final review again'
                  : k === 'active'
                    ? v
                      ? 'reactivated'
                      : 'deactivated'
                    : k === 'manager_email'
                      ? `manager → ${v ? nameOf(v, names) : 'none'}`
                      : k === 'approver_email'
                        ? `requests approved by → ${v ? nameOf(v, names) : 'the usual routing'}`
                        : k.endsWith('_source')
                          ? ''
                          : `${k.replace('_', ' ')} → ${v ?? (k === 'vertical' ? 'automatic' : '—')}`,
        )
        .filter(Boolean);
      return html`updated <strong>${nameOf(a.target, names)}</strong>:
        ${parts.join(', ')}${why ? html` <span class="muted">(${why})</span>` : ''}`;
    }
    if (a.action === 'vertical.approved' || a.action === 'vertical.declined')
      return html`${a.action === 'vertical.approved' ? 'approved' : 'declined'} <strong>${nameOf(a.target, names)}</strong>’s vertical
        correction: ${det.from || '—'} → ${det.to}`;
    if (a.action === 'profile_rules_updated')
      return html`changed the vertical and department rules:
      ${Object.keys(det.changed || {}).join(', ') || 'no change'}${det.note ? html` <span class="muted">(${det.note})</span>` : ''}`;
    if (a.action === 'profiles_synced')
      return html`filled in vertical and department from the staff directory for ${det.changed ?? 0}
      ${det.changed === 1 ? 'person' : 'people'}${det.reason ? html` <span class="muted">(${det.reason})</span>` : ''}`;
    if (a.action === 'reporting_lines_imported') {
      return html`imported reporting lines${det.source ? html` (${det.source})` : ''}: ${det.updated ?? 0}
      updated${det.new_approvers ? `, ${det.new_approvers} new approvers` : ''}${det.unresolved ? `, ${det.unresolved} unresolved` : ''}`;
    }
    if (a.action === 'type_updated') {
      return html`changed routing for <strong>${typeName(a.target)}</strong>: ${det.enabled ? 'on' : 'off'},
        ${det.default_assignee ? `goes to ${nameOf(det.default_assignee, names)}` : 'lead triages'}${det.requires_approval === null || det.requires_approval === undefined ? '' : det.requires_approval ? ', approval required' : ', no approval'}`;
    }
    if (a.action === 'release_ops_contact')
      return html`${a.target ? html`made <strong>${nameOf(a.target, names)}</strong> the Operations contact for media releases` : 'cleared the Operations contact for media releases'}${det.note ? html` <span class="muted">(${det.note})</span>` : ''}`;
    if (a.action === 'process_updated') {
      const { note, ...changed } = det;
      const parts = Object.entries(changed).map(([k, v]) => {
        const t = PROCESS_SETTINGS[k]?.type;
        if (t === 'vertical_people')
          return `“${PROCESS_SETTINGS[k]?.label || k}” to ${
            Object.keys(v || {}).length
              ? Object.entries(v)
                  .map(([vt, e]) => `${vt}: ${nameOf(e, names)}`)
                  .join(', ')
              : PROCESS_SETTINGS[k]?.emptySummary || 'managers approve'
          }`;
        const to = Array.isArray(v)
          ? v.length
            ? v.map((e) => nameOf(e, names)).join(', ')
            : 'nobody'
          : t === 'hour'
            ? hourLabel(v)
            : typeof v === 'number' || typeof v === 'string'
              ? v
              : v
                ? 'on'
                : 'off';
        return `“${PROCESS_SETTINGS[k]?.label || k}” ${Array.isArray(v) || t === 'hour' || typeof v !== 'boolean' ? `to ${to}` : to}`;
      });
      return html`changed the process: ${parts.join(', ')}${note ? html` <span class="muted">(${note})</span>` : ''}`;
    }
    return html`${a.action} ${a.target || ''}`;
  };
  out.innerHTML = String(
    audit.length
      ? html`<ol class="card audit">
          ${audit.map(
            (a) =>
              html`<li>
                ${avatar(a.actor_email, names[a.actor_email], 'sm')}
                <div>
                  <p><strong>${nameOf(a.actor_email, names)}</strong> ${describe(a)}</p>
                  <p class="tiny muted" title="${fmtDateTime(a.created_at)}">${ago(a.created_at)}</p>
                </div>
              </li>`,
          )}
        </ol>`
      : empty('No changes yet', 'Role, approver and routing changes are recorded here.', { art: 'clipboard' }),
  );
}

// ------------------------------------------------------------------ routing
async function routing(out) {
  let d, team;
  try {
    [d, team] = await Promise.all([api.get('/api/admin/types'), api.get('/api/admin/people')]);
  } catch (e) {
    out.innerHTML = String(empty('We couldn’t load routing', e.message, { art: 'alert' }));
    return;
  }
  const makers = team.people.filter((p) => p.role !== 'requester' && p.active !== 0);
  const draw = () => {
    out.innerHTML = String(
      html`<p class="lede small muted routing-lede">
          When a request is approved it goes to the type’s default owner, who gets an alert to start. With no owner set, it waits in the
          queue and marketing leads are alerted to assign it.
        </p>
        ${CATEGORIES.map((c) => {
          const types = d.types.filter((t) => t.category === c.id);
          if (!types.length) return '';
          return html`<section class="card routing-group">
            <div class="card-head">
              <h2>${c.name}</h2>
              <span class="small muted">${c.blurb}</span>
            </div>
            <div class="table-wrap">
              <table class="table routing-table">
                <thead>
                  <tr>
                    <th scope="col">Request type</th>
                    <th scope="col">Available</th>
                    <th scope="col">Approved work goes to</th>
                    <th scope="col">Manager approval</th>
                  </tr>
                </thead>
                <tbody>
                  ${types.map((t) => {
                    const s = t.settings || {};
                    const enabled = s.enabled === undefined || s.enabled === null ? true : !!s.enabled;
                    const appr =
                      s.requires_approval === null || s.requires_approval === undefined ? 'default' : s.requires_approval ? 'yes' : 'no';
                    return html`<tr data-type="${t.id}" class="${enabled ? '' : 'inactive'}">
                      <th scope="row"><span class="type-cell">${icon(TYPE_BY_ID[t.id]?.icon || 'doc', 18)}${t.name}</span></th>
                      <td>
                        <label class="switch"
                          ><input
                            type="checkbox"
                            role="switch"
                            data-f="enabled"
                            ${enabled ? 'checked' : ''}
                            aria-label="${t.name} available to request" /><span></span
                        ></label>
                      </td>
                      <td>
                        <span class="as-cell"
                          ><span data-as-av
                            >${s.default_assignee ? avatar(s.default_assignee, nameOf(s.default_assignee, Object.fromEntries(makers.map((m) => [m.email, m.name]))), 'sm') : ''}</span
                          ><label class="visually-hidden" for="as-${t.id}">Default owner for ${t.name}</label
                          ><select class="select sm" id="as-${t.id}" data-f="default_assignee">
                            <option value="">Lead triages</option>
                            ${makers.map((m) => html`<option value="${m.email}" ${s.default_assignee === m.email ? 'selected' : ''}>${m.name}</option>`)}
                          </select></span
                        >
                      </td>
                      <td>
                        <label class="visually-hidden" for="ap-${t.id}">Approval for ${t.name}</label
                        ><select class="select sm" id="ap-${t.id}" data-f="requires_approval">
                          <option value="default" ${appr === 'default' ? 'selected' : ''}>
                            Default (${t.requiresApproval ? 'required' : 'not needed'})
                          </option>
                          <option value="yes" ${appr === 'yes' ? 'selected' : ''}>Always required</option>
                          <option value="no" ${appr === 'no' ? 'selected' : ''}>Not needed</option>
                        </select>
                      </td>
                    </tr>`;
                  })}
                </tbody>
              </table>
            </div>
          </section>`;
        })}`,
    );
  };
  draw();
  out.addEventListener('change', async (e) => {
    const f = e.target.dataset.f;
    if (!f) return;
    const id = e.target.closest('tr').dataset.type;
    let v = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    if (f === 'default_assignee') v = v || null;
    if (f === 'requires_approval') v = v === 'default' ? null : v === 'yes';
    try {
      d = await api.put(`/api/admin/types/${id}`, { [f]: v });
      const t = d.types.find((x) => x.id === id);
      toast(
        f === 'enabled'
          ? `${t.name} is ${v ? 'available' : 'hidden from the request form'}.`
          : f === 'default_assignee'
            ? `${t.name}: approved work goes to ${v ? nameOf(v, Object.fromEntries(makers.map((m) => [m.email, m.name]))) : 'the queue for a lead to assign'}.`
            : `${t.name} updated.`,
      );
      const row = out.querySelector(`tr[data-type="${id}"]`);
      if (f === 'enabled') row.classList.toggle('inactive', !v);
      if (f === 'default_assignee') {
        const av = row.querySelector('[data-as-av]');
        if (av) av.innerHTML = v ? String(avatar(v, nameOf(v, Object.fromEntries(makers.map((m) => [m.email, m.name]))), 'sm')) : '';
      }
    } catch (err) {
      toast(err.message, { error: true });
      draw();
    }
  });
}

// ------------------------------------------------------------------ process settings
async function processTab(out) {
  let d;
  let names = {};
  try {
    d = await api.get('/api/admin/process');
    names = d.names || {};
  } catch (e) {
    out.innerHTML = String(empty('We couldn’t load the process settings', e.message, { art: 'alert' }));
    return;
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const shown = (x, v) =>
    x.type === 'number'
      ? v
      : x.type === 'hour'
        ? hourLabel(v)
        : x.type === 'timezone' || x.type === 'url'
          ? v || 'not set'
          : x.type === 'people'
            ? v.length
              ? v.length + ' people'
              : 'nobody'
            : x.type === 'vertical_people'
              ? Object.keys(v).length
                ? Object.entries(v)
                    .map(([k, e]) => `${k}: ${nameOf(e, names)}`)
                    .join(', ')
                : PROCESS_SETTINGS[x.key]?.emptySummary || 'managers approve'
              : v
                ? 'on'
                : 'off';
  // The control for one setting: a switch, a number, an hour, a time zone, or people (the directory picker).
  const control = (x) => {
    const dis = d.can_edit ? '' : 'disabled';
    if (x.type === 'number')
      return html`<input
        class="input num process-num"
        type="number"
        inputmode="numeric"
        min="${x.min}"
        max="${x.max}"
        step="1"
        data-key="${x.key}"
        data-num
        value="${x.value}"
        aria-labelledby="pl-${x.key}"
        aria-describedby="ph-${x.key}"
        ${dis}
      />`;
    if (x.type === 'hour')
      return html`<select
        class="select process-sel"
        data-key="${x.key}"
        data-num
        aria-labelledby="pl-${x.key}"
        aria-describedby="ph-${x.key}"
        ${dis}
      >
        ${Array.from({ length: 24 }, (_, h) => html`<option value="${h}" ${h === x.value ? 'selected' : ''}>${hourLabel(h)}</option>`)}
      </select>`;
    if (x.type === 'timezone') {
      const list = TIMEZONES.some(([z]) => z === x.value) ? TIMEZONES : [[x.value, x.value], ...TIMEZONES];
      return html`<select
        class="select process-sel"
        data-key="${x.key}"
        aria-labelledby="pl-${x.key}"
        aria-describedby="ph-${x.key}"
        ${dis}
      >
        ${list.map(([z, l]) => html`<option value="${z}" ${z === x.value ? 'selected' : ''}>${l}</option>`)}
      </select>`;
    }
    if (x.type === 'people')
      return html`<div class="process-people" role="group" aria-labelledby="pl-${x.key}">
        <ul class="chips-list" aria-label="${x.label}">
          ${
            x.value.length
              ? x.value.map(
                  (e) =>
                    html`<li class="person-chip">
                      ${person(e, names)}
                      ${d.can_edit ? html`<button type="button" class="icon-btn sm" data-remove-person="${e}" data-for="${x.key}" aria-label="Remove ${nameOf(e, names)}" title="Remove">${icon('x', 16)}</button>` : ''}
                    </li>`,
                )
              : html`<li class="small muted">${PROCESS_SETTINGS[x.key]?.emptyText || 'Nobody yet: final review is off.'}</li>`
          }
        </ul>
        ${
          d.can_edit && x.value.length < (x.max || 10)
            ? html`<form class="row add-person" data-add-person="${x.key}">
                <label class="visually-hidden" for="pp-${x.key}">${PROCESS_SETTINGS[x.key]?.addLabel || 'Add a final reviewer'}</label>
                <input
                  class="input sm"
                  id="pp-${x.key}"
                  name="email"
                  type="email"
                  data-people
                  autocomplete="off"
                  placeholder="Add someone (type a name)"
                />
                <button type="submit" class="btn sm">Add</button>
              </form>`
            : ''
        }
      </div>`;
    if (x.type === 'vertical_people')
      // Approver by vertical: one person per vertical (directory picker), or empty for manager approval.
      return html`<ul
        class="process-people ${x.key === 'vertical_approvers' ? 'vertical-approvers' : 'vertical-people'}"
        aria-labelledby="pl-${x.key}"
      >
        ${(PROCESS_SETTINGS[x.key]?.keys || VERTICALS).map((vt) => {
          const e = x.value[vt];
          const id = pvId(x.key, vt);
          return html`<li class="vertical-approver">
            <p class="small"><strong>${vt}</strong></p>
            ${
              e
                ? html`<div class="person-chip">
                    ${person(e, names)}
                    ${d.can_edit ? html`<button type="button" class="icon-btn sm" data-remove-vertical="${vt}" data-for="${x.key}" aria-label="Remove ${nameOf(e, names)} as the ${vt} ${x.key === 'vertical_approvers' ? 'approver' : 'second approver'}" title="Remove">${icon('x', 16)}</button>` : ''}
                  </div>`
                : d.can_edit
                  ? html`<form class="row add-person" data-add-vertical="${vt}" data-for="${x.key}">
                      <label class="visually-hidden" for="${id}"
                        >${PROCESS_SETTINGS[x.key]?.slot ? `${PROCESS_SETTINGS[x.key].slot} of ${vt}` : `${x.key === 'vertical_approvers' ? 'Approver' : 'Second approver'} for ${vt} requests`}</label
                      >
                      <input
                        class="input sm"
                        id="${id}"
                        name="email"
                        type="email"
                        data-people
                        autocomplete="off"
                        placeholder="Add someone (type a name)"
                      />
                      <button type="submit" class="btn sm">Add</button>
                    </form>`
                  : html`<p class="small muted">${PROCESS_SETTINGS[x.key]?.emptyText || 'The requester’s manager approves.'}</p>`
            }
          </li>`;
        })}
      </ul>`;
    if (x.type === 'url')
      return html`<form class="row add-person process-url" data-url-key="${x.key}">
        <input
          class="input sm"
          type="url"
          name="url"
          inputmode="url"
          placeholder="https://…"
          value="${x.value}"
          aria-labelledby="pl-${x.key}"
          aria-describedby="ph-${x.key}"
          ${dis}
        />
        ${d.can_edit ? html`<button type="submit" class="btn sm">Save</button>` : ''}
      </form>`;
    return html`<label class="switch"
      ><input
        type="checkbox"
        role="switch"
        data-key="${x.key}"
        aria-labelledby="pl-${x.key}"
        aria-describedby="ph-${x.key}"
        ${x.value ? 'checked' : ''}
        ${dis} /><span></span
    ></label>`;
  };
  const draw = () => {
    out.innerHTML = String(
      html`<p class="lede small muted routing-lede">
          Choices about how requests move through the process. Each starts as the portal has always worked; the owner decides changes.
          ${d.can_edit ? '' : 'Only admins can change them.'}
        </p>
        <section class="card">
          <ul class="process-list">
            ${d.settings.map(
              (x, i) =>
                html`${x.group && x.group !== d.settings[i - 1]?.group ? html`<li class="process-group"><h2 class="h3">${x.group}</h2></li>` : ''}
                  <li class="process-item ${x.type === 'people' || x.type === 'vertical_people' || x.type === 'url' ? 'wide' : ''}">
                    <div class="process-text">
                      <p class="process-label" id="pl-${x.key}"><strong>${x.label}</strong></p>
                      <p class="small muted" id="ph-${x.key}">${x.help}</p>
                      <p class="tiny muted">
                        ${same(x.value, x.default) ? 'As the portal has always worked (the default).' : `Changed from the default (${shown(x, x.default)}).`}
                        ${x.updated_by ? ` Last changed by ${nameOf(x.updated_by, names)} ${ago(x.updated_at)}.` : ''}
                      </p>
                    </div>
                    ${control(x)}
                  </li>`,
            )}
          </ul>
        </section>`,
    );
  };
  draw();
  const save = async (key, v, focus) => {
    try {
      d = await api.put('/api/admin/process', { [key]: v });
      names = { ...names, ...(d.names || {}) };
      draw();
      const x = d.settings.find((s) => s.key === key);
      toast(
        `${PROCESS_SETTINGS[key]?.label || 'Setting'}: ${x ? (x.type === 'people' ? x.value.map((e) => nameOf(e, names)).join(', ') || 'nobody' : shown(x, x.value)) : 'saved'}.`,
      );
      loadMe().catch(() => {});
      out.querySelector(focus)?.focus();
    } catch (err) {
      toast(err.message, { error: true });
      draw();
    }
  };
  out.addEventListener('change', async (e) => {
    const key = e.target.dataset.key;
    if (!key) return;
    const x = d.settings.find((s) => s.key === key);
    const v = 'num' in e.target.dataset ? Number(e.target.value) : x?.type === 'timezone' ? e.target.value : e.target.checked;
    save(key, v, `[data-key="${key}"]`);
  });
  // People settings (Final reviewers): add from the directory picker, remove with the ×. Approver by vertical: one
  // person per vertical, the same way.
  out.addEventListener('submit', (e) => {
    const fu = e.target.closest('[data-url-key]');
    if (fu) {
      e.preventDefault();
      return save(fu.dataset.urlKey, String(fu.url.value || '').trim(), `[data-url-key="${fu.dataset.urlKey}"] input`);
    }
    const fv = e.target.closest('[data-add-vertical]');
    if (fv) {
      e.preventDefault();
      const email = String(fv.email.value || '')
        .trim()
        .toLowerCase();
      if (!email) return;
      const key = fv.dataset.for;
      const x = d.settings.find((s) => s.key === key);
      return save(
        key,
        { ...x.value, [fv.dataset.addVertical]: email },
        `[data-for="${key}"][data-remove-vertical="${fv.dataset.addVertical}"]`,
      );
    }
    const f = e.target.closest('[data-add-person]');
    if (!f) return;
    e.preventDefault();
    const key = f.dataset.addPerson;
    const email = String(f.email.value || '')
      .trim()
      .toLowerCase();
    if (!email) return;
    const x = d.settings.find((s) => s.key === key);
    if (x.value.includes(email)) return toast('Already on the list.');
    save(key, [...x.value, email], `#pp-${key}`);
  });
  out.addEventListener('click', (e) => {
    const bv = e.target.closest('[data-remove-vertical]');
    if (bv) {
      const key = bv.dataset.for;
      const x = d.settings.find((s) => s.key === key);
      const next = { ...x.value };
      delete next[bv.dataset.removeVertical];
      return save(key, next, `#${pvId(key, bv.dataset.removeVertical)}`);
    }
    const b = e.target.closest('[data-remove-person]');
    if (!b) return;
    const key = b.dataset.for;
    const x = d.settings.find((s) => s.key === key);
    save(
      key,
      x.value.filter((v) => v !== b.dataset.removePerson),
      `#pp-${key}`,
    );
  });
}

// ------------------------------------------------------------------ media release forms
// The official release forms requesters download on the brief (owners and admins upload them; never deleted, only
// switched off), the Operations contact requesters can ask while there are none, and open requests that need a release.
async function releasesTab(out) {
  let d, q;
  try {
    [d, q] = await Promise.all([api.get('/api/release-templates'), api.get('/api/admin/releases')]);
  } catch (e) {
    out.innerHTML = String(empty('We couldn’t load the media release forms', e.message, { art: 'alert' }));
    return;
  }
  const can = d.can_manage;
  const nm = (e) => nameOf(e, { ...d.names, ...q.names });
  const putFile = async (path, file) => {
    const res = await fetch(path, {
      method: 'PUT',
      headers: { 'x-requested-with': 'mrp', 'content-type': file.type || 'application/octet-stream' },
      body: file,
      credentials: 'same-origin',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'The upload failed.');
    return data;
  };
  const draw = () => {
    const active = d.templates.filter((t) => t.active);
    out.innerHTML = String(
      html`<p class="lede small muted routing-lede">
          Work that makes new photos or video needs signed media releases before it starts. Requesters download these forms on the brief,
          upload the signed copies, and a marketing lead, admin or the assignee checks them.
          ${can ? '' : 'Only owners and admins change the forms and the Operations contact.'}
        </p>
        ${
          !active.length
            ? html`<div class="rel-setup-banner" role="status">
                ${icon('info', 18)}<span
                  >No release forms yet, so the brief tells requesters: “Ask the Operations team for the current media release form.”
                  ${can ? 'Upload the forms below to offer them as downloads instead.' : ''}</span
                >
              </div>`
            : ''
        }
        <section class="card pad rel-admin" aria-labelledby="rf-h">
          <div class="card-head">
            <h2 id="rf-h">Release forms</h2>
            <span class="small muted">${plural(active.length, 'active form')}</span>
          </div>
          ${
            d.templates.length
              ? html`<ul class="rel-tpl-list">
                  ${d.templates.map(
                    (t) =>
                      html`<li class="rel-tpl ${t.active ? '' : 'off'}" data-tpl="${t.id}">
                        <div class="rel-tpl-main">
                          <p><strong>${t.title}</strong> ${t.active ? '' : html`<span class="badge t-muted plain">Switched off</span>`}</p>
                          ${t.note ? html`<p class="small">${t.note}</p>` : ''}
                          <p class="tiny muted">
                            <a href="/api/release-templates/${t.id}" download>${t.file_name}</a> · ${bytesText(t.size)} ·
                            ${t.updated_at ? `updated by ${nm(t.updated_by)} ${ago(t.updated_at)}` : `added by ${nm(t.created_by)} ${ago(t.created_at)}`}
                          </p>
                        </div>
                        ${
                          can
                            ? html`<div class="btn-row">
                                <button type="button" class="btn sm ghost" data-tpl-edit="${t.id}" aria-label="Edit ${t.title}">
                                  ${icon('edit', 16)}Edit
                                </button>
                                <label class="btn sm ghost" for="tf-${t.id}"
                                  >${icon('upload', 16)}Replace file<input
                                    id="tf-${t.id}"
                                    type="file"
                                    class="visually-hidden"
                                    accept="${TEMPLATE_FILE_ACCEPT}"
                                    data-tpl-file="${t.id}"
                                /></label>
                                <label class="switch small"
                                  ><input
                                    type="checkbox"
                                    role="switch"
                                    data-tpl-active="${t.id}"
                                    ${t.active ? 'checked' : ''}
                                    aria-label="${t.title} offered on the brief"
                                  /><span></span>Offered</label
                                >
                              </div>`
                            : ''
                        }
                      </li>`,
                  )}
                </ul>`
              : html`<p class="small muted">None yet.</p>`
          }
          ${
            can
              ? html`<form class="rel-tpl-new" data-tpl-new novalidate>
                  <h3 class="h-small">Add a form</h3>
                  <div class="rel-tpl-grid">
                    <div class="field">
                      <label class="label" for="tn-title">Name</label>
                      <input class="input" id="tn-title" name="title" maxlength="80" required placeholder="e.g. Adult release" />
                    </div>
                    <div class="field">
                      <label class="label" for="tn-note">When to use it</label>
                      <input
                        class="input"
                        id="tn-note"
                        name="note"
                        maxlength="300"
                        placeholder="e.g. For adults who appear in photos or video"
                      />
                    </div>
                    <div class="field">
                      <label class="label" for="tn-file">File <span class="opt">PDF or Word</span></label>
                      <input class="input" id="tn-file" name="file" type="file" accept="${TEMPLATE_FILE_ACCEPT}" required />
                    </div>
                  </div>
                  <button type="submit" class="btn primary sm">${icon('upload', 16)}Add the form</button>
                </form>`
              : ''
          }
        </section>
        <section class="card pad rel-admin" aria-labelledby="ro-h">
          <div class="card-head"><h2 id="ro-h">Operations contact for media releases</h2></div>
          <p class="small muted">
            While there are no forms here, requesters can ask this person or team for the current form (they get an email and a
            notification). With nobody set, the brief shows the advice without a button.
          </p>
          ${
            d.ops_contact
              ? html`<p class="rel-contact">
                  ${icon('user', 16)}<strong>${d.ops_contact.name || d.ops_contact.email}</strong>
                  <span class="small muted">${d.ops_contact.email}</span>
                </p>`
              : html`<p class="small"><strong>Not set.</strong></p>`
          }
          ${
            can
              ? html`<form class="rel-contact-form" data-contact novalidate>
                  <label class="label" for="ro-email">Person or team address</label>
                  <div class="rel-contact-row">
                    <input
                      class="input"
                      id="ro-email"
                      name="email"
                      type="email"
                      data-people
                      autocomplete="off"
                      placeholder="Type a name, or a team email"
                      value="${d.ops_contact?.email || ''}"
                    />
                    <button type="submit" class="btn sm primary">Save</button>
                    ${d.ops_contact ? html`<button type="button" class="btn sm ghost" data-contact-clear>Clear</button>` : ''}
                  </div>
                </form>`
              : ''
          }
        </section>
        <section class="card pad rel-admin" aria-labelledby="rq-h">
          <div class="card-head">
            <h2 id="rq-h">Open requests with photos or video</h2>
            <span class="small muted">${plural(q.items.length, 'request')}</span>
          </div>
          ${
            q.items.length
              ? html`<ul class="rel-queue">
                  ${q.items.map(
                    (x) =>
                      html`<li>
                        <a href="/requests/${x.ref}" data-link><span class="ref">${x.ref}</span> ${x.title || 'Untitled request'}</a>
                        <span class="small muted"
                          >${x.type_name} · ${nm(x.requester_email)}${x.assignee_email ? ` → ${nm(x.assignee_email)}` : ''}</span
                        >
                        <span class="rel-queue-tags"
                          >${releaseChip(x.release_state, { short: true })}${x.legacy ? html`<span class="badge t-muted plain" title="Started before releases were required: nothing waits for it">Started before the rule</span>` : ''}</span
                        >
                      </li>`,
                  )}
                </ul>`
              : html`<p class="small muted">None right now.</p>`
          }
        </section>`,
    );
  };
  const bytesText = (n) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);
  draw();
  const done = (nd, msg) => {
    d = nd;
    loadReleaseForms(true);
    draw();
    if (msg) toast(msg);
  };
  out.addEventListener('submit', async (e) => {
    const f = e.target;
    if (f.matches('[data-tpl-new]')) {
      e.preventDefault();
      const title = f.title.value.trim();
      const file = f.file.files[0];
      if (title.length < 2 || !file) return toast('Add a name and the file.', { error: true });
      const btn = f.querySelector('[type=submit]');
      btn.disabled = true;
      try {
        done(
          await putFile(
            `/api/release-templates?title=${encodeURIComponent(title)}&note=${encodeURIComponent(f.note.value.trim())}&name=${encodeURIComponent(file.name)}`,
            file,
          ),
          `${title} added. Requesters can download it on the brief.`,
        );
      } catch (err) {
        toast(err.message, { error: true });
        btn.disabled = false;
      }
    } else if (f.matches('[data-contact]')) {
      e.preventDefault();
      const email = f.email.value.trim().toLowerCase();
      try {
        done(
          await api.put('/api/admin/release-contact', { email: email || null }),
          email ? 'Operations contact saved.' : 'Operations contact cleared.',
        );
      } catch (err) {
        toast(err.message, { error: true });
      }
    }
  });
  out.addEventListener('change', async (e) => {
    const t = e.target;
    try {
      if (t.dataset.tplActive) {
        done(
          await api.patch(`/api/release-templates/${t.dataset.tplActive}`, { active: t.checked }),
          t.checked ? 'Offered on the brief again.' : 'Switched off. Requests that used it keep it.',
        );
        out.querySelector(`[data-tpl-active="${t.dataset.tplActive}"]`)?.focus();
      } else if (t.dataset.tplFile && t.files?.[0]) {
        done(
          await putFile(`/api/release-templates/${t.dataset.tplFile}/file?name=${encodeURIComponent(t.files[0].name)}`, t.files[0]),
          'File replaced.',
        );
      }
    } catch (err) {
      toast(err.message, { error: true });
      draw();
    }
  });
  out.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if ('contactClear' in b.dataset) {
      try {
        done(await api.put('/api/admin/release-contact', { email: null }), 'Operations contact cleared.');
      } catch (err) {
        toast(err.message, { error: true });
      }
    } else if (b.dataset.tplEdit) {
      const t = d.templates.find((x) => x.id === b.dataset.tplEdit);
      const v = await dialog({
        title: `Edit ${t.title}`,
        body: html`<div class="field">
            <label class="label" for="te-title">Name</label
            ><input class="input" id="te-title" name="title" maxlength="80" required value="${t.title}" />
          </div>
          <div class="field">
            <label class="label" for="te-note">When to use it</label
            ><input class="input" id="te-note" name="note" maxlength="300" value="${t.note || ''}" />
          </div>`,
        confirm: 'Save',
      });
      if (!v) return;
      try {
        done(await api.patch(`/api/release-templates/${t.id}`, { title: v.title, note: v.note }), 'Saved.');
      } catch (err) {
        toast(err.message, { error: true });
      }
    }
  });
}
