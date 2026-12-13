// The requester profile form, shared by the "Your profile" page and the one-time "Confirm your details" card on a
// new request. Values from the company directory are shown read-only ("From the company directory"): the directory
// wins (src/lib/profile.ts). The vertical is worked out automatically and shown read-only, with "Not right? Let us
// know" (a correction an admin approves). The department is the person's selection, pre-filled from the staff
// directory when they haven't chosen one ("From the staff directory"). The rest the person fills in.

import { api } from './api.js';
import { store } from './store.js';
import { html, icon, nameOf, fmtDate, toast, person } from './ui.js';
import { DEPARTMENTS, REGION_DEPARTMENTS } from '../shared/catalog.js';
import { PERSON_VERTICALS } from '../shared/departments.js';

const FROM_DIR = html`<span class="src-tag">${icon('lock', 12)}From the company directory</span>`;
const TAGS = {
  directory: FROM_DIR,
  approved: html`<span class="src-tag">${icon('checkCircle', 12)}Approved by marketing</span>`,
  you: html`<span class="src-tag">${icon('user', 12)}Added by you</span>`,
  admin: html`<span class="src-tag">${icon('checkCircle', 12)}Set by marketing</span>`,
  import: html`<span class="src-tag">${icon('checkCircle', 12)}From the org chart</span>`,
};
const FROM_STAFF = html`<span class="src-tag">${icon('info', 12)}From the staff directory</span>`;

/**
 * One row: read-only when the directory has it, an input otherwise. The manager is read-only once known (whoever set
 * it): they approve your requests, so a change is a suggestion an admin approves (managerSuggestHtml).
 */
function row(p, key, label, control, shown, names, mgrOpen = false, readOnly = false) {
  const f = p[key];
  if (readOnly && !f?.value && key !== 'manager_email') return '';
  if (f?.source === 'directory' || (key === 'manager_email' && f?.value) || (readOnly && f?.value))
    return html`<div class="pf-row" data-pf="${key}">
      <span class="pf-k small muted">${label}</span>
      <span class="pf-v"
        ><strong>${shown ? shown(f.value, names) : f.value}</strong
        >${key === 'department' && f.source === 'directory' ? FROM_STAFF : TAGS[f.source] || ''}</span
      >
      ${key === 'manager_email' ? managerSuggestHtml(p, names, { open: mgrOpen }) : ''}
    </div>`;
  return html`<div class="field pf-row" data-pf="${key}">${control}</div>`;
}

/**
 * The profile fields. `prefix` keeps ids unique; `names` maps emails to names for the manager.
 * @param {any} p  store.profile
 */
export function profileFieldsHtml(p, { prefix = 'pf', names = {}, mgrOpen = false, vOpen = false, readOnly = false } = {}) {
  const ro = readOnly;
  const id = (k) => `${prefix}-${k}`;
  const rowR = (p2, key, label, control, shown, nm) => row(p2, key, label, control, shown, nm || names, mgrOpen, ro);
  const dept = p.department.value;
  const regionShown = REGION_DEPARTMENTS.includes(dept);
  return html`<div class="pf-grid">
    <div class="pf-row" data-pf="email">
      <span class="pf-k small muted">Email</span><span class="pf-v"><strong>${p.email}</strong></span>
    </div>
    ${rowR(
      p,
      'name',
      'Name',
      html`<label class="label" for="${id('name')}">Name</label
        ><input class="input" id="${id('name')}" name="name" value="${p.name.value}" maxlength="80" autocomplete="name" />`,
    )}
    ${rowR(
      p,
      'title',
      'Role or job title',
      html`<label class="label" for="${id('title')}">Role or job title</label
        ><input
          class="input"
          id="${id('title')}"
          name="title"
          value="${p.title.value}"
          maxlength="80"
          autocomplete="organization-title"
          placeholder="e.g. Account Executive"
        />`,
    )}
    ${verticalRowHtml(p, { vOpen })}
    ${
      ro
        ? rowR(p, 'department', 'Department', '')
        : html`<div class="field pf-row" data-pf="department">
            <label class="label" for="${id('department')}">Department</label>
            <select class="select" id="${id('department')}" name="department" data-pf-dept aria-describedby="${id('department')}-h">
              <option value="">Choose…</option>
              ${DEPARTMENTS.map((d) => html`<option ${d === dept ? 'selected' : ''}>${d}</option>`)}
            </select>
            <span class="hint" id="${id('department')}-h"
              >${p.department.source === 'directory' && dept ? html`${FROM_STAFF} Change it if it isn’t right.` : 'The team you work in.'}</span
            >
          </div>`
    }
    <div data-pf-region-wrap ${regionShown || p.region.source === 'directory' ? '' : 'hidden'}>
      ${rowR(
        p,
        'region',
        'Region',
        html`<label class="label" for="${id('region')}">Region</label
          ><input
            class="input"
            id="${id('region')}"
            name="region"
            value="${p.region.value}"
            maxlength="60"
            placeholder="Your sales region or territory"
            aria-describedby="${id('region')}-h"
          /><span class="hint" id="${id('region')}-h">Asked only in Sales and Account Relations.</span>`,
      )}
    </div>
    ${rowR(
      p,
      'manager_email',
      'Direct manager',
      html`<label class="label" for="${id('manager')}">Direct manager</label
        ><input
          class="input"
          id="${id('manager')}"
          name="manager_email"
          type="email"
          data-people
          autocomplete="off"
          value="${p.manager_email.value}"
          placeholder="Type their name"
          aria-describedby="${id('manager')}-h"
        /><span class="hint" id="${id('manager')}-h">They approve your requests.</span>`,
      (v, n) => person(v, n),
      names,
    )}
  </div>`;
}

/** Show the region only for Sales and Account Relations, as the department changes. */
export function wireProfileFields(root) {
  root.addEventListener('change', (e) => {
    if (!e.target.matches('[data-pf-dept]')) return;
    const wrap = root.querySelector('[data-pf-region-wrap]');
    if (wrap) wrap.hidden = !REGION_DEPARTMENTS.includes(e.target.value);
  });
}

/** What the person typed (only the fields the directory doesn't have), ready for PATCH /api/me. */
export function readProfileFields(root) {
  const out = {};
  for (const name of ['name', 'title', 'department', 'region', 'manager_email']) {
    const el = root.querySelector(`[name="${name}"]`);
    if (!el) continue;
    if (name === 'region' && el.closest('[data-pf-region-wrap]')?.hidden) continue;
    out[name] = el.value.trim();
  }
  if ('manager_email' in out) out.manager_email = out.manager_email.toLowerCase() || null;
  return out;
}

/** Save; refreshes store.me and store.profile. Returns the new profile. */
export async function saveProfileFields(values, { confirm = false } = {}) {
  const d = await api.patch('/api/me', { ...values, ...(confirm ? { profile_confirmed: true } : {}) });
  Object.assign(store.me, d.me);
  store.profile = d.profile;
  return d.profile;
}

// ------------------------------------------------------------------ the vertical (automatic) and its corrections
// The vertical isn't the person's choice: it comes from the staff directory (their title, team and reporting line), an
// imported org chart or an admin. "Not right? Let us know" sends a correction that a marketing admin approves
// (src/api/verticals.ts); until then requests route by the vertical shown.

const VTAG = {
  directory: FROM_STAFF,
  admin: TAGS.admin,
  import: TAGS.import,
};

/** "Vertical: Education" with where it comes from, and the correction link or the pending correction. */
export function verticalRowHtml(p, { vOpen = false } = {}) {
  const v = p.vertical || { value: '', source: '' };
  if (!v.value) return '';
  const s = p.vertical_suggestion;
  let extra = '';
  if (s)
    extra = html`<div class="mgr-suggest pending" data-v-suggest role="status">
      ${icon('clock', 14)}<span
        >You said your vertical is <strong>${s.suggested_vertical}</strong> on ${fmtDate(s.created_at)}. A marketing admin will check
        it.</span
      >
      <button type="button" class="link-btn small" data-v-withdraw>Withdraw</button>
    </div>`;
  else if (!vOpen)
    extra = html`<div class="mgr-suggest" data-v-suggest>
      <button type="button" class="link-btn small quiet" data-v-open aria-expanded="false">Not right? Let us know</button>
    </div>`;
  else
    extra = html`<div class="mgr-suggest open" data-v-suggest role="group" aria-labelledby="v-h">
      <p class="small" id="v-h">
        <strong>Which vertical are you in?</strong> A marketing admin checks it, because requests route by vertical.
      </p>
      <div class="mgr-fields">
        <div class="sub">
          <label class="small" for="v-new">Vertical</label>
          <select class="select sm" id="v-new">
            ${PERSON_VERTICALS.filter((x) => x !== v.value).map((x) => html`<option>${x}</option>`)}
          </select>
        </div>
        <div class="sub grow">
          <label class="small" for="v-note">Note <span class="opt">Optional</span></label>
          <input class="input sm" id="v-note" maxlength="300" placeholder="e.g. I moved to the Commercial team in November" />
        </div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn sm primary" data-v-send>${icon('check', 16)}Send</button>
        <button type="button" class="btn sm ghost" data-v-cancel>Cancel</button>
      </div>
    </div>`;
  return html`<div class="pf-row" data-pf="vertical">
    <span class="pf-k small muted">Vertical</span>
    <span class="pf-v"><strong>${v.value}</strong>${VTAG[v.source] || ''}</span>
    ${extra}
  </div>`;
}

/** Wire the correction link: open/cancel redraw through `redraw(open, focusSelector)`; send and withdraw save. */
export function wireVerticalSuggest(root, redraw) {
  root.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-v-open],[data-v-cancel],[data-v-send],[data-v-withdraw]');
    if (!t) return;
    if (t.matches('[data-v-open]')) return redraw(true, '#v-new');
    if (t.matches('[data-v-cancel]')) return redraw(false, '[data-v-open]');
    t.disabled = true;
    try {
      const d = t.matches('[data-v-send]')
        ? await api.post('/api/me/vertical-suggestion', {
            vertical: root.querySelector('#v-new').value,
            note: root.querySelector('#v-note').value.trim(),
          })
        : await api.del('/api/me/vertical-suggestion');
      store.profile = d.profile;
      toast(t.matches('[data-v-send]') ? 'Thanks. A marketing admin will check it.' : 'Withdrawn.');
      redraw(false, t.matches('[data-v-send]') ? '[data-v-withdraw]' : '[data-v-open]');
    } catch (err) {
      t.disabled = false;
      toast(err.message, { error: true });
    }
  });
  // Enter in the correction's note must not submit the surrounding form.
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.closest?.('[data-v-suggest].open')) {
      e.preventDefault();
      root.querySelector('[data-v-send]')?.click();
    }
  });
}

// ------------------------------------------------------------------ suggesting a different manager
// Your manager approves your requests, so you can't just change them: you suggest someone, and a marketing admin
// approves or declines it (src/api/managers.ts). Until then your requests go to the manager you have.

/** The pending suggestion, or a "Suggest a different manager" button that opens a small inline form. */
export function managerSuggestHtml(p, names = {}, { open = false } = {}) {
  const s = p.manager_suggestion;
  if (s)
    return html`<div class="mgr-suggest pending" data-mgr-suggest role="status">
      ${icon('clock', 14)}<span
        >You suggested <strong>${person(s.suggested_manager, names, { size: 'xs' })}</strong> on ${fmtDate(s.created_at)}. A marketing admin
        will approve it; until then your requests go to ${nameOf(p.manager_email.value, names)}.</span
      >
      <button type="button" class="link-btn small" data-mgr-withdraw>Withdraw</button>
    </div>`;
  if (!open)
    return html`<div class="mgr-suggest" data-mgr-suggest>
      <button type="button" class="link-btn small" data-mgr-open aria-expanded="false">Not your manager? Suggest a change</button>
    </div>`;
  return html`<div class="mgr-suggest open" data-mgr-suggest role="group" aria-labelledby="mgr-h">
    <p class="small" id="mgr-h">
      <strong>Suggest a different manager.</strong> A marketing admin approves the change, because your manager approves your requests.
    </p>
    <div class="mgr-fields">
      <div class="sub">
        <label class="small" for="mgr-new">Your manager</label>
        <input class="input sm" id="mgr-new" type="email" data-people autocomplete="off" placeholder="Type their name" />
      </div>
      <div class="sub grow">
        <label class="small" for="mgr-note">Note <span class="opt">Optional</span></label>
        <input class="input sm" id="mgr-note" maxlength="300" placeholder="e.g. I moved to the Commercial team in November" />
      </div>
    </div>
    <div class="btn-row">
      <button type="button" class="btn sm primary" data-mgr-send>${icon('check', 16)}Send suggestion</button>
      <button type="button" class="btn sm ghost" data-mgr-cancel>Cancel</button>
    </div>
  </div>`;
}

/**
 * Wire the suggestion controls inside `root`. `redraw(open)` re-renders the caller (open = show the form).
 * @param {HTMLElement} root
 * @param {(open: boolean, focus?: string) => void} redraw
 */
export function wireManagerSuggest(root, redraw) {
  const send = async (btn) => {
    const input = root.querySelector('#mgr-new');
    const email = (input?.value || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      toast('Type your manager’s name and pick them from the list.', { error: true });
      return input?.focus();
    }
    btn.disabled = true;
    try {
      const d = await api.post('/api/me/manager-suggestion', { manager_email: email, note: root.querySelector('#mgr-note')?.value || '' });
      store.profile = d.profile;
      redraw(false, '[data-mgr-withdraw]');
      toast('Thanks. A marketing admin will look at it.');
    } catch (e) {
      btn.disabled = false;
      toast(e.message, { error: true });
    }
  };
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || !root.contains(b)) return;
    if ('mgrOpen' in b.dataset) return redraw(true, '#mgr-new');
    if ('mgrCancel' in b.dataset) return redraw(false, '[data-mgr-open]');
    if ('mgrSend' in b.dataset) return send(b);
    if ('mgrWithdraw' in b.dataset) {
      try {
        const d = await api.del('/api/me/manager-suggestion');
        store.profile = d.profile;
        redraw(false, '[data-mgr-open]');
        toast('Suggestion withdrawn.');
      } catch (err) {
        toast(err.message, { error: true });
      }
    }
  });
  // Enter in the suggestion's fields must not submit the surrounding form.
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.closest?.('.mgr-suggest.open') && !e.target.matches('input[data-people]')) {
      e.preventDefault();
      send(root.querySelector('[data-mgr-send]'));
    }
  });
}
