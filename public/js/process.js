// The shareable "How marketing work gets made" page (/process): renders the marketing task framework from
// public/js/shared/flows.js (the same data the timelines and the Yondr Tasks projects use) and the request types from
// catalog.js. Static: no API calls, so the page is the same for everyone signed in.
import { CATEGORIES, TYPES } from './shared/catalog.js';
import {
  FLOWS,
  TEAMS,
  SPECIALTIES,
  DEFAULT_DAILY_HOURS,
  LEAD_ESCALATION_DAYS,
  REQUEST_ALERTS,
  alertsFor,
  timelineRange,
} from './shared/flows.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const $ = (id) => document.getElementById(id);
const chip = (k) => `<span class="chip" style="--c:var(--${k})">${esc(TEAMS[k].name)}</span>`;
const days = (d) => (d === 0 ? 'Same day' : d < 1 ? '½ day' : `${String(d).replace('.5', '½')} day${d > 1 ? 's' : ''}`);
const range = ({ min, max }) => (min === max ? `${min}` : `${min}–${max}`);

const TEAM_TEXT = {
  P: 'Leads on the message and product accuracy: positioning, sales enablement, customer stories, research, social posts and sponsorships.',
  G: 'Leads on channels and results: ads, email, landing pages, social campaigns and webinars, and how they perform.',
  B: 'Leads on how Yondr looks and sounds: the website, design, voice, video and photo, events, merchandise, trade show kits, PR and internal comms.',
};
/** The request types a team owns: by default, or for a kind of request (e.g. sponsorships), named after the type. */
const owned = (k) =>
  TYPES.flatMap((t) => {
    const f = FLOWS[t.id] || FLOWS.other;
    const out = [];
    if (f.owner === k) out.push(f.ownerLabel ? `${t.name} (${f.ownerLabel})` : t.name);
    for (const r of f.ownerIf || []) if (r.owner === k) out.push(`${t.name} (${r.label})`);
    return out;
  });
$('teams').innerHTML = SPECIALTIES.map(
  (k) =>
    `<div class="team"><div class="n">${owned(k).length}</div><h3>${esc(TEAMS[k].name)}</h3><p>${esc(TEAM_TEXT[k])}</p><div class="owns">Leads: ${owned(
      k,
    )
      .map((t) => esc(t.name))
      .join(', ')}</div></div>`,
).join('');

const RULES = [
  [
    'One owner per request',
    'Each request has one owner, from the team closest to the outcome. They coordinate the work and deliver it, with other teams contributing their steps.',
  ],
  [
    'Message first',
    'Work about the product, pricing or results starts from Product Marketing’s agreed message, so copy and design build on the same facts.',
  ],
  [
    'A brand review for external work',
    'Pieces that go outside Yondr get a Brand Marketing review of look, voice and logo use. Internal pieces don’t need one.',
  ],
  [
    'Growth Marketing runs the channels',
    'Anything sent, posted, advertised or published is set up, tracked and reported on by Growth Marketing.',
  ],
  [
    'Only the steps the brief needs',
    'A ready-made design skips design; no handouts skips handout design; no partner skips partner approval.',
  ],
  [
    'Two review rounds',
    'The requester reviews a draft and the final version. If more changes are needed, the owner agrees the scope with them.',
  ],
  [
    'Dates follow the workload',
    'Each step is booked into the available time of the person doing it, so the dates are ones the team can keep.',
  ],
];
$('rules').innerHTML = RULES.map(([b, t]) => `<li><b>${esc(b)}</b>${esc(t)}</li>`).join('');

const HOW = [
  [
    `${DEFAULT_DAILY_HOURS} h`,
    'Of focused work a day',
    'Each marketer is counted for this much making time a day; the rest is meetings and reviews.',
  ],
  [
    'Booked',
    'Steps go into free time',
    'When a request is approved, each step is placed in the next free hours of the person who does it, after the work they already have.',
  ],
  [
    'Earliest',
    'The date you see is real',
    'While you write the brief you see the usual time and the earliest date the team can deliver now. Ask for sooner and the owner and team lead are told.',
  ],
  [
    'Closed',
    'Holidays count',
    'Weekends, US federal holidays and the week between Christmas and New Year are not working days, and only the steps your brief needs are planned.',
  ],
];
$('how').innerHTML = HOW.map(([n, b, p]) => `<div><div class="n">${esc(n)}</div><b>${esc(b)}</b><p>${esc(p)}</p></div>`).join('');

$('alertRows').innerHTML = REQUEST_ALERTS.map((a) => `<tr><td>${esc(a.when)}</td><td>${esc(a.who)}</td><td>${esc(a.how)}</td></tr>`).join(
  '',
);

// ------------------------------------------------------------------ the request types
let team = 'all';
let q = '';
const bar = $('bar');
bar.innerHTML =
  [['all', 'All teams'], ...SPECIALTIES.map((k) => [k, TEAMS[k].short])]
    .map(([k, l]) => `<button type="button" class="f" data-t="${k}" aria-pressed="${k === 'all'}">${esc(l)}</button>`)
    .join('') +
  '<input id="q" type="search" placeholder="Find a request type" aria-label="Find a request type">' +
  '<label class="t"><input type="checkbox" id="showAlerts"> Show alerts</label>';
bar.addEventListener('click', (e) => {
  const b = e.target.closest('[data-t]');
  if (!b) return;
  team = b.dataset.t;
  bar.querySelectorAll('[data-t]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  draw();
});
$('q').addEventListener('input', (e) => {
  q = e.target.value.trim().toLowerCase();
  draw();
});
$('showAlerts').addEventListener('change', (e) => document.body.classList.toggle('show-alerts', e.target.checked));

function step(s, i, owner) {
  // A step done by the owning team (team 'O'): shown as "The owning team", in neutral ink.
  if (s.team === 'O') s = { ...s, team: 'L', ownerStep: true };
  const a = alertsFor(s.ownerStep ? { ...s, team: owner === 'L' ? 'L' : owner } : s, owner);
  const al = `<div class="al"><span data-k="Turn:">${esc(a.turn)}</span><span data-k="Late:">${esc(a.late)}</span>${a.escalate ? `<span data-k="${LEAD_ESCALATION_DAYS}+ days late:">${esc(a.escalate)}</span>` : ''}</div>`;
  const cls = [s.when ? 'if' : '', s.after ? 'after' : ''].filter(Boolean).join(' ');
  const when = s.when ? `<em>Only if: ${esc(onlyIf(s.when))}</em>` : '';
  return `<li class="${cls}" style="--c:var(--${s.team})"><div class="st"><span class="k">${i + 1}</span><span class="d">${s.after ? 'After delivery' : esc(days(s.days))}</span></div>${s.ownerStep ? '<span class="chip" style="--c:var(--L)">The owning team</span>' : chip(s.team)}<b>${esc(s.title)}</b>${s.detail ? `<small>${esc(s.detail)}</small>` : ''}${when}${al}</li>`;
}

/** The brief answer behind a step, in words. */
function onlyIf(w) {
  const field = (id) => {
    for (const t of TYPES) for (const f of t.fields || []) if (f.id === id) return f;
    return null;
  };
  const f = field(w.f);
  const label = (f?.label || w.f).replace(/\?$/, '').toLowerCase();
  const opt = (v) => {
    const o = (f?.options || []).find((x) => (typeof x === 'string' ? x : x.value) === v);
    return o ? (typeof o === 'string' ? o : o.label) : v;
  };
  if (w.filled) return `“${label}” is answered`;
  if (w.empty) return `“${label}” is left empty`;
  if ('is' in w) return w.is === true ? `“${label}” is on` : `the answer to “${label}” is ‘${opt(w.is)}’`;
  if ('not' in w) return `the answer to “${label}” isn’t ‘${opt(w.not)}’`;
  if (w.any) return `“${label}” includes ${w.any.map((v) => `‘${opt(v)}’`).join(' or ')}`;
  return '';
}

function card(t) {
  const flow = FLOWS[t.id] || FLOWS.other;
  const r = timelineRange(t.id);
  const owner =
    flow.owner === 'L'
      ? `<span class="owner">Owner: a marketing lead, then the chosen flow’s owner</span>`
      : `<span class="owner">Owner</span><br>${chip(flow.owner)}${flow.ownerLabel ? ` <span class="owner">for ${esc(flow.ownerLabel)}</span>` : ''}${(
          flow.ownerIf || []
        )
          .map((x) => `<br>${chip(x.owner)} <span class="owner">for ${esc(x.label)}</span>`)
          .join('')}`;
  return `<article class="flow" id="${esc(t.id)}">
    <div class="side"><h3>${esc(t.name)}</h3>
      <div class="time"><span class="n">${range(r)}</span><span class="u">Working days, usual time</span></div>
      ${owner}</div>
    <div><p class="why">${esc(flow.why)}</p><ol class="steps">${flow.steps.map((s, i) => step(s, i, flow.owner)).join('')}</ol></div>
  </article>`;
}

function draw() {
  const show = TYPES.filter((t) => {
    const f = FLOWS[t.id] || FLOWS.other;
    const inTeam =
      team === 'all' || f.owner === team || (f.ownerIf || []).some((x) => x.owner === team) || f.steps.some((s) => s.team === team);
    return inTeam && (!q || `${t.name} ${t.summary}`.toLowerCase().includes(q));
  });
  const out = CATEGORIES.map((c) => {
    const ts = show.filter((t) => t.category === c.id);
    return ts.length ? `<section class="cat"><p class="eyebrow">${esc(c.name)}</p>${ts.map(card).join('')}</section>` : '';
  }).join('');
  $('list').innerHTML = out || '<p class="empty">No request type matches.</p>';
}
draw();
if (location.hash.length > 1) document.getElementById(location.hash.slice(1))?.scrollIntoView();
