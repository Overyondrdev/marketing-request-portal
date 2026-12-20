// Settings: Email settings and in-app alerts (README "Emails"; public/js/shared/alerts.js), the way to Your profile (views/profile.js), and for admins the media release forms
// (People & routing → Media release forms).

import { api } from '../lib/api.js';
import { store } from '../lib/store.js';
import { html, icon, setTitle, toast } from '../lib/ui.js';
import { ROLE_LABELS } from '../shared/workflow.js';
import { ALERT_GROUPS, EMAIL_DEFAULTS, SUMMARY_HOURS } from '../shared/alerts.js';
import { TIMEZONES, hourLabel } from '../shared/final-review.js';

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
  const hour = SUMMARY_HOURS.includes(prefs.summary_hour) ? prefs.summary_hour : EMAIL_DEFAULTS.summary_hour;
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
        <section class="card pad" aria-labelledby="n-h" id="email">
          <h2 id="n-h" class="h3">Email settings</h2>
          <p class="small muted" style="margin:4px 0 18px">
            We only email you when you’re asked to do something or someone mentions you. Everything else is in the bell in the top bar.
            Never about something you did yourself, and mentions about the same request at most once an hour.
            ${store.emailEnabled ? '' : 'Email is not switched on for the portal yet, so for now you’ll see everything here only.'}
          </p>
          <fieldset class="prefs">
            <legend>Emails</legend>
            <label class="switch"
              ><input type="checkbox" role="switch" name="asks" checked disabled aria-describedby="asks-why" /><span></span>Asked to act
              (always on)</label
            >
            <p class="hint prefs-sub" id="asks-why">
              Approvals, questions for you, work delivered for your review, changes asked of you, media releases and the final review. These
              can’t be switched off: work would stall without them. They come right away; a reminder after 2 and 5 working days if it’s
              still waiting, never more.
            </p>
            <label class="switch"
              ><input type="checkbox" role="switch" name="mentions" ${prefs.mentions ? 'checked' : ''} /><span></span>Mentions</label
            >
            <p class="hint prefs-sub">
              When someone @mentions you. Sent after 10 minutes; three or more come as one email. At most 10 a day; the rest wait in the
              bell (and the daily summary).
            </p>
            <label class="switch"
              ><input type="checkbox" role="switch" name="summary" ${prefs.summary ? 'checked' : ''} /><span></span>Daily summary</label
            >
            <p class="hint prefs-sub">
              Everything else you haven’t seen in the bell, once a working day. Only sent when there is something.
            </p>
            <div class="prefs-when" data-summary-when ${prefs.summary ? '' : 'hidden'}>
              <label class="field"
                ><span class="small">Send it at</span
                ><select class="select sm" name="summary_hour">
                  ${SUMMARY_HOURS.map((h) => html`<option value="${h}" ${h === hour ? 'selected' : ''}>${hourLabel(h)}</option>`)}
                </select></label
              >
              <label class="field"
                ><span class="small">Time zone</span
                ><select class="select sm" name="time_zone">
                  ${zones.map(([v, l]) => html`<option value="${v}" ${v === zone ? 'selected' : ''}>${l}</option>`)}
                </select></label
              >
            </div>
            <p class="hint">Reminders and summaries only go out on working days, 8 am to 6 pm Eastern.</p>
          </fieldset>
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
          mentions: form.mentions.checked,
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
  // Emails link to /settings#email (their footer and List-Unsubscribe header).
  if (location.hash === '#email') main.querySelector('#email')?.scrollIntoView({ block: 'start' });
  // The app shell runs the tour (app.js replayTour).
  main.querySelector('[data-replay]').addEventListener('click', () => document.dispatchEvent(new CustomEvent('yondr:tour')));
}
