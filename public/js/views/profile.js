// Your profile: who you are and where you work, shown on every request you make (a snapshot at submit) so marketing
// knows who asked and your manager approves. The company directory's values are read-only here; the rest you fill in.
// Rules: src/lib/profile.ts.

import { api } from '../lib/api.js';
import { store, loadPeople } from '../lib/store.js';
import { html, icon, setTitle, toast, spinner, avatar } from '../lib/ui.js';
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
  const draw = (focus) => {
    const p = store.profile;
    const fromDir = ['name', 'title', 'region', 'manager_email'].some((k) => p[k].source === 'directory');
    main.innerHTML = String(
      html`<div class="page narrow">
        <div class="page-head">
          <div class="pf-head">
            ${avatar(store.me.email, p.name.value || store.me.name, 'lg')}
            <div>
              <p class="eyebrow">Your account</p>
              <h1>Your profile</h1>
              <p class="lede">
                Every request you make shows who asked and where you work, so marketing can pitch it right, and your manager approves it.
                Choose which emails you get, and how often, in <a href="/settings#email" data-link>Email settings</a>.
              </p>
            </div>
          </div>
        </div>
        <form class="card pad profile-form" data-form novalidate>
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
        </form>
      </div>`,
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
}
