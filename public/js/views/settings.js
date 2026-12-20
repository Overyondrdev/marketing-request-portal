// Settings: in-app alerts (public/js/shared/alerts.js), the way to Your profile (views/profile.js) and its Email settings
// (lib/email-settings-ui.js; /settings#email opens them there, app.js), and for admins the media release forms
// (People & routing → Media release forms).

import { api } from '../lib/api.js';
import { store } from '../lib/store.js';
import { html, icon, setTitle, toast } from '../lib/ui.js';
import { ROLE_LABELS } from '../shared/workflow.js';
import { ALERT_GROUPS, EMAIL_DEFAULTS } from '../shared/alerts.js';

export default async function settings(main) {
  setTitle('Settings');
  const me = store.me;
  const prefs = { ...EMAIL_DEFAULTS, mutes: [], ...(me.email_prefs || {}) };
  main.innerHTML = String(
    html`<div class="page narrow">
      <div class="page-head">
        <div>
          <p class="eyebrow">Your account</p>
          <h1>Settings</h1>
          <p class="lede">
            You’re signed in as <strong>${me.email}</strong> · ${ROLE_LABELS[me.role]}${me.is_approver ? ' · Approver' : ''}.
          </p>
        </div>
      </div>
      <form class="stack" style="gap:20px" data-form novalidate>
        <section class="card pad" aria-labelledby="p-h">
          <h2 id="p-h" class="h3">Profile</h2>
          <p class="small muted" style="margin:4px 0 12px">
            Your role, vertical, department, region and manager are on <a href="/profile" data-link>Your profile</a>. They’re shown on your
            requests, and your manager approves them.
          </p>
          <a class="btn sm" href="/profile" data-link>${icon('user', 16)}Open your profile</a>
        </section>
        ${
          me.role === 'admin'
            ? html`<section class="card pad" aria-labelledby="mr-h">
                <h2 id="mr-h" class="h3">Media release forms</h2>
                <p class="small muted" style="margin:4px 0 12px">
                  The official release forms requesters download for photo and video work, and the Operations contact they can ask while
                  there are none.
                </p>
                <a class="btn sm" href="/admin/releases" data-link>${icon('camera', 16)}Manage media release forms</a>
              </section>`
            : ''
        }
        <section class="card pad" aria-labelledby="e-h">
          <h2 id="e-h" class="h3">Email settings</h2>
          <p class="small muted" style="margin:4px 0 12px">
            How and how often we email you is on <a href="/profile#email" data-link>Your profile</a>: click your picture at the foot of the
            sidebar.
          </p>
          <a class="btn sm" href="/profile#email" data-link>${icon('mail', 16)}Open Email settings</a>
        </section>
        <section class="card pad" aria-labelledby="b-h" id="alerts">
          <h2 id="b-h" class="h3">In-app alerts</h2>
          <fieldset class="prefs">
            <legend>In-app alerts (the bell)</legend>
            ${ALERT_GROUPS.map(
              (g) =>
                html`<label class="switch"
                    ><input
                      type="checkbox"
                      role="switch"
                      name="alert-${g.id}"
                      data-group="${g.id}"
                      ${g.locked || !prefs.mutes.includes(g.id) ? 'checked' : ''}
                      ${g.locked ? 'disabled' : ''}
                    /><span></span>${g.label}${g.locked ? ' (always on)' : ''}</label
                  >
                  <p class="hint prefs-sub">${g.hint}</p>`,
            )}
            <p class="hint">Anything you need to act on always shows in the bell, whatever you choose here.</p>
          </fieldset>
        </section>
        <div class="btn-row">
          <button class="btn primary" type="submit">${icon('check')}Save settings</button>
          <button class="btn ghost" type="button" data-replay>Replay the tour</button>
        </div>
      </form>
    </div>`,
  );

  const form = main.querySelector('[data-form]');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const d = await api.patch('/api/me', {
        email_prefs: {
          mutes: [...form.querySelectorAll('[data-group]')].filter((i) => !i.disabled && !i.checked).map((i) => i.dataset.group),
        },
      });
      Object.assign(store.me, d.me);
      toast('Settings saved.');
    } catch (err) {
      toast(err.message, { error: true });
    } finally {
      btn.disabled = false;
    }
  });
  // The app shell runs the tour (app.js replayTour).
  main.querySelector('[data-replay]').addEventListener('click', () => document.dispatchEvent(new CustomEvent('yondr:tour')));
}
