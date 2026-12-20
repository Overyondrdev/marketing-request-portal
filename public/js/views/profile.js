// Your profile: who you are and where you work, shown on every request you make (a snapshot at submit) so marketing
// knows who asked and your manager approves. The company directory's values are read-only here; the rest you fill in.
// Rules: src/lib/profile.ts. The profile picture at the foot of the sidebar opens this page: who you are, then your
// Email settings in place (#email, lib/email-settings-ui.js; every email links here), then your details.

import { api } from '../lib/api.js';
import { store, loadPeople } from '../lib/store.js';
import { html, icon, setTitle, toast, spinner, avatar } from '../lib/ui.js';
import { ROLE_LABELS } from '../shared/workflow.js';
import { emailSettingsHtml, wireEmailSettings } from '../lib/email-settings-ui.js';
import {
  profileFieldsHtml,
  readProfileFields,
  saveProfileFields,
  wireProfileFields,
  wireManagerSuggest,
  wireVerticalSuggest,
} from '../lib/profile-ui.js';

export default async function profile(main) {
  setTitle('Your profile');
  main.innerHTML = String(spinner());
  const [d, people] = await Promise.all([api.get('/api/me'), loadPeople().catch(() => [])]);
  store.profile = d.profile;
  const names = Object.fromEntries(people.map((p) => [p.email, p.name]));
  let mgrOpen = false;
  let vOpen = false;
  // Drawn once: the page, and Email settings (so a redraw of the details never loses a choice not yet saved).
  main.innerHTML = String(
    html`<div class="page narrow">
      <div class="page-head" data-head></div>
      <div class="pf-stack">
        ${emailSettingsHtml(store.me)}
        <section aria-labelledby="details-h">
          <h2 class="h3" id="details-h">Your details</h2>
          <p class="small muted pf-sub-lede">
            Every request you make shows who asked and where you work, so marketing can pitch it right, and your manager approves it.
          </p>
          <div data-details></div>
        </section>
      </div>
    </div>`,
  );
  wireEmailSettings(main.querySelector('[data-email-form]'));
  const head = main.querySelector('[data-head]');
  const details = main.querySelector('[data-details]');
  const draw = (focus) => {
    const p = store.profile;
    const fromDir = ['name', 'title', 'region', 'manager_email'].some((k) => p[k].source === 'directory');
    head.innerHTML = String(
      html`<div class="pf-head">
        ${avatar(store.me.email, p.name.value || store.me.name, 'lg')}
        <div>
          <p class="eyebrow">Your account</p>
          <h1>Your profile</h1>
          <p class="pf-who">
            <strong>${p.name.value || store.me.name}</strong> · ${store.me.email} ·
            ${ROLE_LABELS[store.me.role]}${store.me.is_approver ? ' · Approver' : ''}
          </p>
          <p class="pf-links small">
            <a href="/settings" data-link>${icon('settings', 16)}Settings</a>
            <a href="/help" data-link>${icon('help', 16)}Help</a>
            <a href="https://auth.overyondrdev.com/logout?return=https%3A%2F%2Frequests.overyondrdev.com%2F"
              >${icon('logout', 16)}Sign out</a
            >
          </p>
        </div>
      </div>`,
    );
    details.innerHTML = String(
      html`<form class="card pad profile-form" data-form novalidate>
        ${
          fromDir
            ? html`<p class="small muted pf-note">
                ${icon('lock', 14)}Details marked “From the company directory” come from Yondr’s team contact list. To change them, ask HR
                to update the list.
              </p>`
            : ''
        }
        ${p.missing.length ? html`<p class="small pf-missing" role="status">${icon('info', 14)}Please fill in the empty details below.</p>` : ''}
        ${profileFieldsHtml(p, { prefix: 'pr', names, mgrOpen, vOpen })}
        <div class="btn-row">
          <button class="btn primary" type="submit">${icon('check')}Save profile</button>
          ${p.confirmed_at ? '' : html`<span class="small muted">Saving also confirms your details for your requests.</span>`}
        </div>
      </form>`,
    );
    const form = main.querySelector('[data-form]');
    wireProfileFields(form);
    wireManagerSuggest(form, (open, f) => {
      mgrOpen = open;
      draw(f);
    });
    wireVerticalSuggest(form, (open, f) => {
      vOpen = open;
      draw(f);
    });
    if (focus) form.querySelector(focus)?.focus();
    // A picked person in the suggestion field remembers their name for the pending line.
    form.addEventListener('people:select', (e) => {
      const { email, name } = e.detail || {};
      if (email && name) names[email] = name;
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = readProfileFields(form);
      if ('department' in v && !v.department) {
        toast('Choose your department.', { error: true });
        return form.querySelector('[name="department"]')?.focus();
      }
      if (v.manager_email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.manager_email)) {
        toast('Type your manager’s name and pick them from the list.', { error: true });
        return form.querySelector('[name="manager_email"]')?.focus();
      }
      const btn = form.querySelector('[type=submit]');
      btn.disabled = true;
      try {
        await saveProfileFields(v, { confirm: true });
        const nameEl = document.querySelector('[data-me-name]');
        if (nameEl) nameEl.textContent = store.me.name;
        draw();
        toast('Profile saved.');
        main.querySelector('h1')?.focus?.();
      } catch (err) {
        btn.disabled = false;
        toast(err.message, { error: true });
      }
    });
  };
  draw();
  // Emails (and the old /settings#email) open Email settings here.
  if (location.hash === '#email') main.querySelector('#email')?.scrollIntoView({ block: 'start' });
}
