// The requester profile form, shared by the "Your profile" page and the one-time "Confirm your details" card on a
// new request. Values from the company directory are shown read-only ("From the company directory"): the directory
// wins (src/lib/profile.ts). The rest the person fills in. Nothing is guessed.

import { api } from './api.js';
import { store } from './store.js';
import { html, icon, nameOf } from './ui.js';
import { VERTICALS, DEPARTMENTS, REGION_DEPARTMENTS } from '../shared/catalog.js';

const FROM_DIR = html`<span class="src-tag">${icon('lock', 12)}From the company directory</span>`;

/** One row: read-only when the directory has it, an input otherwise. */
function row(p, key, label, control, shown, names) {
  const f = p[key];
  if (f?.source === 'directory')
    return html`<div class="pf-row" data-pf="${key}">
      <span class="pf-k small muted">${label}</span>
      <span class="pf-v"><strong>${shown ? shown(f.value, names) : f.value}</strong>${FROM_DIR}</span>
    </div>`;
  return html`<div class="field pf-row" data-pf="${key}">${control}</div>`;
}

/**
 * The profile fields. `prefix` keeps ids unique; `names` maps emails to names for the manager.
 * @param {any} p  store.profile
 */
export function profileFieldsHtml(p, { prefix = 'pf', names = {} } = {}) {
  const id = (k) => `${prefix}-${k}`;
  const dept = p.department.value;
  const regionShown = REGION_DEPARTMENTS.includes(dept);
  return html`<div class="pf-grid">
    <div class="pf-row" data-pf="email">
      <span class="pf-k small muted">Email</span><span class="pf-v"><strong>${p.email}</strong></span>
    </div>
    ${row(
      p,
      'name',
      'Name',
      html`<label class="label" for="${id('name')}">Name</label
        ><input class="input" id="${id('name')}" name="name" value="${p.name.value}" maxlength="80" autocomplete="name" />`,
    )}
    ${row(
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
    ${row(
      p,
      'vertical',
      'Vertical',
      html`<label class="label" for="${id('vertical')}">Vertical</label>
        <select class="select" id="${id('vertical')}" name="vertical" aria-describedby="${id('vertical')}-h">
          <option value="">Not in a vertical</option>
          ${VERTICALS.map((v) => html`<option ${v === p.vertical.value ? 'selected' : ''}>${v}</option>`)}
        </select>
        <span class="hint" id="${id('vertical')}-h"
          >${p.department.source === 'directory' ? 'Leave it if you don’t work in one of these verticals.' : 'If you don’t work in a vertical, choose your department.'}</span
        >`,
    )}
    ${row(
      p,
      'department',
      'Department',
      html`<label class="label" for="${id('department')}">Department</label>
        <select class="select" id="${id('department')}" name="department" data-pf-dept>
          <option value="">Choose…</option>
          ${DEPARTMENTS.map((d) => html`<option ${d === dept ? 'selected' : ''}>${d}</option>`)}
        </select>`,
    )}
    <div data-pf-region-wrap ${regionShown || p.region.source === 'directory' ? '' : 'hidden'}>
      ${row(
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
    ${row(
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
      (v, n) => nameOf(v, n),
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
  for (const name of ['name', 'title', 'vertical', 'department', 'region', 'manager_email']) {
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
