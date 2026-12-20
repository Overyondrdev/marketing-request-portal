// Email settings (README "Emails"; public/js/shared/alerts.js): how and how often we email you. Shown in place on
// Your profile (views/profile.js, section #email), which the profile picture at the foot of the sidebar opens; emails
// link there (their footer and List-Unsubscribe header). The old /settings#email opens it too (app.js).

import { api } from './api.js';
import { store } from './store.js';
import { html, icon, toast } from './ui.js';
import { ASKS_MODES, DAYS, EMAIL_DEFAULTS, MENTIONS_MODES, OTHER_MODES, ROUNDUP_HOURS } from '../shared/alerts.js';
import { hourLabel } from '../shared/final-review.js';

const roundups = (m, o) => ['daily', 'weekly'].includes(m) || ['daily', 'weekly'].includes(o);
const weekly = (m, o) => m === 'weekly' || o === 'weekly';
const hintOf = (modes, id) => modes.find((x) => x.id === id)?.hint || '';
const MODES = { asks_mode: ASKS_MODES, mentions_mode: MENTIONS_MODES, other_mode: OTHER_MODES };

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

/** The Email settings card (its own form and Save button). */
export function emailSettingsHtml(me) {
  const prefs = { ...EMAIL_DEFAULTS, ...(me.email_prefs || {}) };
  return html`<form class="card pad" aria-labelledby="n-h" id="email" data-email-form novalidate>
    <h2 id="n-h" class="h3">Email settings</h2>
    <p class="small muted" style="margin:4px 0 18px">
      Choose how and how often we email you. Everything is always in the bell in the top bar. Never an email about something you did
      yourself. ${store.emailEnabled ? '' : 'Email is not switched on for the portal yet, so for now you’ll see everything here only.'}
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
          ><input type="checkbox" role="switch" name="roundup_workdays" ${prefs.roundup_workdays ? 'checked' : ''} /><span></span>Only on
          working days</label
        >
      </div>
      <p class="hint">A roundup is one email listing what you haven’t seen in the bell since the last one, and never comes empty.</p>
    </fieldset>
    <div class="btn-row">
      <button class="btn primary" type="submit">${icon('check')}Save email settings</button>
    </div>
  </form>`;
}

/** Wire the card drawn by emailSettingsHtml: hints, the roundup fields only when a roundup is picked, and Save. */
export function wireEmailSettings(form) {
  const sync = () => {
    const m = form.mentions_mode.value;
    const o = form.other_mode.value;
    form.querySelector('[data-roundup]').hidden = !roundups(m, o);
    form.querySelector('[data-weekly]').hidden = !weekly(m, o);
    for (const name of Object.keys(MODES)) form.querySelector(`[data-hint="${name}"]`).textContent = hintOf(MODES[name], form[name].value);
  };
  for (const name of Object.keys(MODES)) form[name].addEventListener('change', sync);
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
        },
      });
      Object.assign(store.me, d.me);
      toast('Email settings saved.');
    } catch (err) {
      toast(err.message, { error: true });
    } finally {
      btn.disabled = false;
    }
  });
}
