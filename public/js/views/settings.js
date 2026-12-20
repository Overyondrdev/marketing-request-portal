// Settings: Email settings and in-app alerts (README "Emails"; public/js/shared/alerts.js), the way to Your profile (views/profile.js), and for admins the media release forms
// (People & routing → Media release forms).

import { api } from '../lib/api.js';
import { store } from '../lib/store.js';
import { html, icon, setTitle, toast } from '../lib/ui.js';
import { ROLE_LABELS } from '../shared/workflow.js';
import { ALERT_GROUPS, ASKS_MODES, DAYS, EMAIL_DEFAULTS, MENTIONS_MODES, OTHER_MODES, ROUNDUP_HOURS } from '../shared/alerts.js';
import { hourLabel } from '../shared/final-review.js';

export default async function settings(main) {
  setTitle('Settings');
  const me = store.me;
  const prefs = { ...EMAIL_DEFAULTS, mutes: [], ...(me.email_prefs || {}) };
  const roundups = (m, o) => ['daily', 'weekly'].includes(m) || ['daily', 'weekly'].includes(o);
  const weekly = (m, o) => m === 'weekly' || o === 'weekly';
  const hintOf = (modes, id) => modes.find((x) => x.id === id)?.hint || '';
  const row = (name, label, modes, value, extra = '') =>
    html`<div class="prefs-row">
      <label class="field"
        ><span class="prefs-label">${label}</span
        ><select class="select sm" name="${name}" aria-describedby="${name}-hint">
          ${modes.map((m) => html`<option value="${m.id}" ${m.id === value ? 'selected' : ''}>${m.label}</option>`)}
        </select></label
      >
      <p class="hint" id="${name}-hint">
        <span data-hint="${name}">${hintOf(modes, value)}</span>${extra ? html` <strong>${extra}</strong>` : ''}
      </p>
    </div>`;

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
            Choose how and how often we email you. Everything is always in the bell in the top bar. Never an email about something you did
            yourself.
            ${store.emailEnabled ? '' : 'Email is not switched on for the portal yet, so for now you’ll see everything here only.'}
          </p>
          <fieldset class="prefs">
            <legend>How and how often</legend>
            ${row(
              'asks_mode',
              'Asked to act',
              ASKS_MODES,
              prefs.asks_mode,
              'Never off: work would stall without these. A reminder after 2 and 5 working days if it’s still waiting.',
            )}
            ${row('mentions_mode', 'Mentioned', MENTIONS_MODES, prefs.mentions_mode)}
            ${row('other_mode', 'Everything else', OTHER_MODES, prefs.other_mode)}
            <div class="prefs-when" data-roundup ${roundups(prefs.mentions_mode, prefs.other_mode) ? '' : 'hidden'}>
              <label class="field"
                ><span class="small">Roundup time (Eastern)</span
                ><select class="select sm" name="roundup_hour">
                  ${ROUNDUP_HOURS.map((h) => html`<option value="${h}" ${h === prefs.roundup_hour ? 'selected' : ''}>${hourLabel(h)}</option>`)}
                </select></label
              >
              <label class="field" data-weekly ${weekly(prefs.mentions_mode, prefs.other_mode) ? '' : 'hidden'}
                ><span class="small">Weekly on</span
                ><select class="select sm" name="roundup_day">
                  ${DAYS.map((d, i) => html`<option value="${i}" ${i === prefs.roundup_day ? 'selected' : ''}>${d}</option>`)}
                </select></label
              >
              <label class="switch"
                ><input type="checkbox" role="switch" name="roundup_workdays" ${prefs.roundup_workdays ? 'checked' : ''} /><span></span>Only
                on working days</label
              >
            </div>
            <p class="hint">A roundup is one email listing what you haven’t seen in the bell since the last one, and never comes empty.</p>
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
          asks_mode: form.asks_mode.value,
          mentions_mode: form.mentions_mode.value,
          other_mode: form.other_mode.value,
          roundup_hour: Number(form.roundup_hour.value),
          roundup_day: Number(form.roundup_day.value),
          roundup_workdays: form.roundup_workdays.checked,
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
  // Show the roundup fields only when a roundup is picked, and each choice's one-line explanation.
  const modes = { asks_mode: ASKS_MODES, mentions_mode: MENTIONS_MODES, other_mode: OTHER_MODES };
  const sync = () => {
    const m = form.mentions_mode.value;
    const o = form.other_mode.value;
    form.querySelector('[data-roundup]').hidden = !roundups(m, o);
    form.querySelector('[data-weekly]').hidden = !weekly(m, o);
    for (const name of ['asks_mode', 'mentions_mode', 'other_mode'])
      form.querySelector(`[data-hint="${name}"]`).textContent = hintOf(modes[name], form[name].value);
  };
  form.mentions_mode.addEventListener('change', sync);
  form.other_mode.addEventListener('change', sync);
  form.asks_mode.addEventListener('change', sync);
  // Emails link to /settings#email (their footer and List-Unsubscribe header).
  if (location.hash === '#email') main.querySelector('#email')?.scrollIntoView({ block: 'start' });
  // The app shell runs the tour (app.js replayTour).
  main.querySelector('[data-replay]').addEventListener('click', () => document.dispatchEvent(new CustomEvent('yondr:tour')));
}
