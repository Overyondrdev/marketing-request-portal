// Settings: email notifications, the way to Your profile (views/profile.js), and for admins the media release forms
// (People & routing → Media release forms).

import { api } from '../lib/api.js';
import { store } from '../lib/store.js';
import { html, icon, setTitle, toast } from '../lib/ui.js';
import { ROLE_LABELS } from '../shared/workflow.js';

export default async function settings(main) {
  setTitle('Settings');
  const me = store.me;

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
            Your role, vertical or department, region and manager are on <a href="/profile" data-link>Your profile</a>. They’re shown on
            your requests, and your manager approves them.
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
        <section class="card pad" aria-labelledby="n-h">
          <h2 id="n-h" class="h3">Notifications</h2>
          <p class="small muted" style="margin:4px 0 18px">
            The bell in the top bar always shows everything.
            ${store.emailEnabled ? '' : 'Email is not switched on for the portal yet, so for now you’ll see updates here only.'}
          </p>
          <label class="switch"
            ><input type="checkbox" role="switch" name="email_updates" ${me.email_updates ? 'checked' : ''} /><span></span>Email me updates
            on requests I’m part of</label
          >
          <p class="hint" style="margin-top:10px">Emails that need you to act (approve, answer a question, review work) are always sent.</p>
        </section>
        <div class="btn-row">
          <button class="btn primary" type="submit">${icon('check')}Save settings</button>
          <button class="btn ghost" type="button" data-replay>Show “How it works” again</button>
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
      const d = await api.patch('/api/me', { email_updates: form.email_updates.checked });
      Object.assign(store.me, d.me);
      toast('Settings saved.');
    } catch (err) {
      toast(err.message, { error: true });
    } finally {
      btn.disabled = false;
    }
  });
  main.querySelector('[data-replay]').addEventListener('click', async () => {
    await api.patch('/api/me', { tour_done: false });
    store.me.tour_done_at = null;
    toast('“How it works” is back on your home page.', { action: { href: '/', label: 'Go home' } });
  });
}
