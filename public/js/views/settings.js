// Settings: email and alerts (README "Emails"; public/js/shared/alerts.js), the way to Your profile (views/profile.js), and for admins the media release forms
// (People & routing → Media release forms).

import { api } from '../lib/api.js';
import { store } from '../lib/store.js';
import { html, icon, setTitle, toast } from '../lib/ui.js';
import { ROLE_LABELS } from '../shared/workflow.js';
import { ALERT_GROUPS, EMAIL_DEFAULTS } from '../shared/alerts.js';
import { TIMEZONES, hourLabel } from '../shared/final-review.js';

const HOURS = Array.from({ length: 24 }, (_, h) => h);

export default async function settings(main) {
  setTitle('Settings');
  const me = store.me;
  const prefs = { ...EMAIL_DEFAULTS, time_zone: null, mutes: [], ...(me.email_prefs || {}) };
  const browserZone = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch {
      return '';
    }
  })();
  const zone = prefs.time_zone || browserZone || 'America/New_York';
  const zones = TIMEZONES.some(([v]) => v === zone) ? TIMEZONES : [[zone, zone.replace(/_/g, ' ')], ...TIMEZONES];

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
        <section class="card pad" aria-labelledby="n-h" id="email-and-alerts">
          <h2 id="n-h" class="h3">Email and alerts</h2>
          <p class="small muted" style="margin:4px 0 18px">
            We only email you when someone mentions you or asks you to do something. Everything else is in the bell in the top bar.
            ${store.emailEnabled ? '' : 'Email is not switched on for the portal yet, so for now you’ll see everything here only.'}
          </p>
          <fieldset class="prefs">
            <legend>Emails</legend>
            <label class="switch"
              ><input type="checkbox" role="switch" name="mentions" ${prefs.mentions ? 'checked' : ''} /><span></span>When someone @mentions
              me</label
            >
            <label class="switch"
              ><input type="checkbox" role="switch" name="asks" ${prefs.asks ? 'checked' : ''} /><span></span>When I’m asked to act (approve
              a request, answer a question)</label
            >
            <label class="switch"
              ><input type="checkbox" role="switch" name="summary" ${prefs.summary ? 'checked' : ''} /><span></span>A daily summary of
              everything else</label
            >
            <div class="prefs-when" data-summary-when ${prefs.summary ? '' : 'hidden'}>
              <label class="field"
                ><span class="small">Send it at</span
                ><select class="select sm" name="summary_hour">
                  ${HOURS.map((h) => html`<option value="${h}" ${h === prefs.summary_hour ? 'selected' : ''}>${hourLabel(h)}</option>`)}
                </select></label
              >
              <label class="field"
                ><span class="small">Time zone</span
                ><select class="select sm" name="time_zone">
                  ${zones.map(([v, l]) => html`<option value="${v}" ${v === zone ? 'selected' : ''}>${l}</option>`)}
                </select></label
              >
            </div>
            <p class="hint">
              If three or more emails for you come within about 10 minutes, you get one email listing them instead. The daily summary lists
              what you haven’t seen in the bell, and only comes when there is something.
            </p>
          </fieldset>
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
          mentions: form.mentions.checked,
          asks: form.asks.checked,
          summary: form.summary.checked,
          summary_hour: Number(form.summary_hour.value),
          time_zone: form.time_zone.value,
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
  form.summary.addEventListener('change', () => {
    form.querySelector('[data-summary-when]').hidden = !form.summary.checked;
  });
  // The app shell runs the tour (app.js replayTour).
  main.querySelector('[data-replay]').addEventListener('click', () => document.dispatchEvent(new CustomEvent('yondr:tour')));
}
