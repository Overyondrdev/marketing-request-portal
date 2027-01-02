// Who's who (/team; owner, 31 Dec 2026): the company by vertical and region (Sales) and by department (the Inside
// Team), reporting lines, and who approves each person's marketing requests. Data: GET /api/team (src/api/team.ts),
// which works the approver out with the same rule a new request follows. Avatars: the shared yondr-avatar.js.
// The view lives in the URL hash (#tab=sales&g=Education&view=region&p=email), so any view or person can be shared.
import './lib/yondr-avatar.js';

const A = /** @type {any} */ (globalThis).YondrAvatar;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
const slug = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const NO_REGION = 'No region set';
const NO_DEPT = 'No department set';

/** @type {{ people: any[], verticals: string[], inside_team: string, vertical_approvers: Record<string,string>, second_approvers: Record<string,string> }} */
let data;
/** @type {Map<string, any>} */
const byEmail = new Map();
/** @type {Map<string, any[]>} manager email -> direct reports */
const reportsOf = new Map();
/** @type {Map<string, any[]>} approver email -> people whose requests they approve */
const approvesFor = new Map();

let state = { tab: 'map', g: 'all', view: 'chart', q: '', p: '' };
/** The map: who is expanded, who is selected, and the zoom. */
const opened = new Set();
let selected = '';
let zoom = 1;
/** Maps already opened once (their top people are expanded the first time only). */
const openedFor = new Set();

function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  state = {
    tab: ['depts', 'sales', 'inside'].includes(h.get('tab') || '') ? /** @type {string} */ (h.get('tab')) : 'map',
    g: h.get('g') || 'all',
    view: h.get('view') || 'chart',
    q: h.get('q') || '',
    p: h.get('p') || '',
  };
}
function writeHash(replace = false) {
  const h = new URLSearchParams();
  if (state.tab !== 'map') h.set('tab', state.tab);
  if (state.g !== 'all') h.set('g', state.g);
  if (state.view !== 'chart') h.set('view', state.view);
  if (state.q) h.set('q', state.q);
  if (state.p) h.set('p', state.p);
  const url = `#${h.toString()}`;
  if (url === location.hash) return;
  if (replace) history.replaceState(null, '', url);
  else history.pushState(null, '', url);
}

const isSales = (p) => p.vertical !== data.inside_team;
// Departments (owner, 1 Jan 2027: "keep the people organized by department"): everyone, by the org chart's department.
const groupOf = (p) => (state.tab !== 'depts' && isSales(p) ? p.vertical : p.department || NO_DEPT);
const poolOf = (tab) => data.people.filter((p) => (tab === 'depts' ? true : tab === 'sales' ? isSales(p) : !isSales(p)));
const byName = (a, b) => (a === NO_DEPT) - (b === NO_DEPT) || a.localeCompare(b);
const nameOf = (email) => byEmail.get(email)?.name || email;

/* ------------------------------------------------------------------ pieces */

function avatar(p, size = 'md') {
  const cls = size === 'xl' ? 'tm-av-xl' : size === 'lg' ? 'tm-av-lg' : size === 'sm' ? 'tm-av-sm' : 'tm-av-md';
  return A.html(p.email, { name: p.name, cls });
}

/** A person you can open: avatar, name, role. */
function personButton(p, { meta = '', size = 'md' } = {}) {
  return `<button type="button" class="tm-person" data-open="${esc(p.email)}">
    ${avatar(p, size)}
    <span class="tm-person-text"><span class="tm-name">${esc(p.name)}</span><span class="tm-role">${esc(p.title || 'Role not set')}</span>${
      meta ? `<span class="tm-meta">${meta}</span>` : ''
    }</span>
  </button>`;
}

/** "Approves: [avatar] Name" for a card, or the rule when nobody is named. */
function approverLine(p) {
  const who = p.approver && byEmail.get(p.approver);
  if (who)
    return `<span class="tm-appr" title="Approves their marketing requests: ${esc(p.approval_text)}">${A.html(who.email, { name: who.name, cls: 'tm-av-xs' })}<span>Approver: ${esc(who.name)}</span></span>`;
  if (p.approver) return `<span class="tm-appr"><span>Approver: ${esc(p.approver)}</span></span>`;
  return `<span class="tm-appr tm-appr-none"><span>${esc(p.approval_text)}</span></span>`;
}

/** Who approves marketing requests for a group: the distinct approvers, most people first. */
function approvalSummary(people) {
  const counts = new Map();
  for (const p of people) {
    const key = p.approver || `rule:${p.approval_rule}`;
    const c = counts.get(key) || { key, n: 0, p };
    c.n++;
    counts.set(key, c);
  }
  const rows = [...counts.values()].sort((a, b) => b.n - a.n);
  return `<div class="tm-approvals"><h4>Marketing requests approved by</h4><ul>${rows
    .map(({ key, n, p }) => {
      const who = !key.startsWith('rule:') && byEmail.get(key);
      const label = who
        ? personButton(who, { size: 'sm' })
        : key.startsWith('rule:')
          ? `<span class="tm-rule">${esc(p.approval_text)}</span>`
          : esc(key);
      return `<li>${label}<span class="tm-count">${plural(n, 'person', 'people')}</span></li>`;
    })
    .join('')}</ul></div>`;
}

/* ------------------------------------------------------------------ the org chart */

/** People in the group whose manager is outside it (or unknown) start a tree; bigger teams first. */
function roots(people) {
  const inGroup = new Set(people.map((p) => p.email));
  const size = (p, seen = new Set()) => {
    if (seen.has(p.email)) return 0;
    seen.add(p.email);
    return 1 + (reportsOf.get(p.email) || []).filter((r) => inGroup.has(r.email)).reduce((n, r) => n + size(r, seen), 0);
  };
  return people
    .filter((p) => !p.manager || !inGroup.has(p.manager) || p.manager === p.email)
    .map((p) => ({ p, n: size(p) }))
    .sort((a, b) => b.n - a.n || a.p.name.localeCompare(b.p.name));
}

function node(p, inGroup, depth, seen) {
  if (seen.has(p.email)) return '';
  seen.add(p.email);
  const kids = (reportsOf.get(p.email) || []).filter((r) => inGroup.has(r.email));
  const outside = depth === 0 && p.manager && !inGroup.has(p.manager) ? `Reports to ${esc(nameOf(p.manager))}` : '';
  const meta = [p.region && isSales(p) ? esc(p.region) : '', outside].filter(Boolean).join(' · ');
  const id = `tm-k-${slug(p.email)}`;
  return `<li class="tm-node">
    <div class="tm-card">${personButton(p, { meta })}${approverLine(p)}${
      kids.length
        ? `<button type="button" class="tm-toggle" aria-expanded="${depth < 2 ? 'true' : 'false'}" aria-controls="${id}">${plural(kids.length, 'report')}</button>`
        : ''
    }</div>
    ${kids.length ? `<ul class="tm-tree" id="${id}"${depth < 2 ? '' : ' hidden'}>${kids.map((k) => node(k, inGroup, depth + 1, seen)).join('')}</ul>` : ''}
  </li>`;
}

function chart(people) {
  const inGroup = new Set(people.map((p) => p.email));
  const seen = new Set();
  return `<ul class="tm-tree tm-tree-top">${roots(people)
    .map(({ p }) => node(p, inGroup, 0, seen))
    .join('')}</ul>`;
}

/* ------------------------------------------------------------------ grids */

function grid(people, metaOf = () => '') {
  return `<ul class="tm-grid">${people
    .map((p) => `<li class="tm-card tm-card-grid">${personButton(p, { meta: metaOf(p) })}${approverLine(p)}</li>`)
    .join('')}</ul>`;
}

function byRegion(people) {
  const regions = new Map();
  for (const p of people) {
    const r = p.region || NO_REGION;
    if (!regions.has(r)) regions.set(r, []);
    regions.get(r).push(p);
  }
  const order = [...regions.keys()].sort((a, b) => (a === NO_REGION) - (b === NO_REGION) || regions.get(b).length - regions.get(a).length);
  return order
    .map(
      (r) => `<section class="tm-sub" aria-labelledby="tm-r-${slug(r)}">
        <h4 id="tm-r-${slug(r)}">${esc(r)} <span class="tm-count">${plural(regions.get(r).length, 'person', 'people')}</span></h4>
        ${grid(regions.get(r), (p) => (p.territory ? esc(p.territory) : ''))}
      </section>`,
    )
    .join('');
}

/* ------------------------------------------------------------------ sections */

function head(people) {
  const rs = roots(people);
  return rs.length && rs[0].n > 1 ? rs[0].p : null;
}

function section(name, people) {
  const lead = head(people);
  const asVertical = state.tab === 'sales' && isSales(people[0]);
  const va = asVertical ? data.vertical_approvers[name] : null;
  const sa = asVertical ? data.second_approvers[name] : null;
  const leadLine = lead
    ? `<p class="tm-head">Led by ${esc(lead.name)}${lead.title ? `, ${esc(lead.title)}` : ''}${lead.manager ? ` · reports to ${esc(nameOf(lead.manager))}` : ''}</p>`
    : '';
  const notes = [
    va ? `${esc(name)} requests from people outside the vertical go to <strong>${esc(nameOf(va))}</strong>.` : '',
    sa ? `A second approval comes from <strong>${esc(nameOf(sa))}</strong>.` : '',
  ]
    .filter(Boolean)
    .map((t) => `<p class="tm-note">${t}</p>`)
    .join('');
  const body =
    state.view === 'region' && asVertical
      ? byRegion(people)
      : state.view === 'az'
        ? grid(people, (p) => esc(isSales(p) ? p.region : ''))
        : chart(people);
  return `<section class="tm-section" aria-labelledby="tm-s-${slug(name)}">
    <div class="tm-section-head">
      <div><h2 id="tm-s-${slug(name)}">${esc(name)} <span class="tm-count">${plural(people.length, 'person', 'people')}</span></h2>${leadLine}${notes}</div>
      ${approvalSummary(people)}
    </div>
    ${body}
  </section>`;
}

/* ------------------------------------------------------------------ search */

function score(p, words) {
  const name = p.name.toLowerCase();
  const hay = [p.name, p.title, p.email, p.vertical, p.department, p.region, p.territory, p.marketing].join(' ').toLowerCase();
  if (!words.every((w) => hay.includes(w))) return 0;
  return words.reduce((s, w) => s + (name.startsWith(w) || name.includes(` ${w}`) ? 3 : name.includes(w) ? 2 : 1), 0);
}

function results(q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = data.people
    .map((p) => ({ p, s: score(p, words) }))
    .filter((x) => x.s)
    .sort((a, b) => b.s - a.s || a.p.name.localeCompare(b.p.name))
    .map((x) => x.p);
  if (!hits.length) return `<p class="tm-empty">Nobody matches “${esc(q)}”. Try part of a name, a role, a vertical or a region.</p>`;
  return `<p class="tm-found" role="status">${plural(hits.length, 'person', 'people')} ${hits.length === 1 ? 'matches' : 'match'} “${esc(q)}”</p>${grid(hits, (p) => esc(isSales(p) ? [p.vertical, p.region].filter(Boolean).join(' · ') : `Inside Team · ${p.department || NO_DEPT}`))}`;
}

/* ------------------------------------------------------------------ the person sheet */

function row(label, value) {
  return value ? `<div class="tm-row"><dt>${esc(label)}</dt><dd>${value}</dd></div>` : '';
}

function openPerson(email, push = true) {
  const p = byEmail.get(email);
  if (!p) return;
  const sheet = /** @type {HTMLDialogElement} */ ($('tm-sheet'));
  const mgr = p.manager && byEmail.get(p.manager);
  const kids = reportsOf.get(p.email) || [];
  const appr = p.approver && byEmail.get(p.approver);
  const second = p.second_approver && byEmail.get(p.second_approver);
  const approves = approvesFor.get(p.email) || [];
  const place = isSales(p) ? ['Sales', p.vertical] : ['Inside Team', p.department || NO_DEPT];
  $('tm-sheet-in').innerHTML = `
    <div class="tm-sheet-top">
      ${avatar(p, 'xl')}
      <div><p class="tm-sheet-place">${place.map(esc).join(' · ')}</p><h2 id="tm-sheet-name">${esc(p.name)}</h2><p class="tm-sheet-role">${esc(p.title || 'Role not set')}</p></div>
      <button type="button" class="tm-close" data-close aria-label="Close">×</button>
    </div>
    <button type="button" class="tm-onmap" data-reveal-close="${esc(p.email)}">Show on the map</button>
    <dl class="tm-rows">
      ${row('Email', `<a href="mailto:${esc(p.email)}">${esc(p.email)}</a>`)}
      ${isSales(p) ? row('Vertical', esc(p.vertical)) : ''}
      ${row('Department', esc(p.department))}
      ${row('Region', esc(p.region))}
      ${row('Territory', esc(p.territory))}
      ${row('Marketing team', esc(p.marketing))}
    </dl>
    <h3>Reports to</h3>
    ${mgr ? personButton(mgr) : `<p class="tm-muted">${p.manager ? esc(p.manager) : 'Nobody set'}</p>`}
    ${kids.length ? `<h3>Direct reports <span class="tm-count">${kids.length}</span></h3><div class="tm-list">${kids.map((k) => personButton(k)).join('')}</div>` : ''}
    <h3>Their marketing requests</h3>
    <div class="tm-approval-box">
      ${appr ? personButton(appr, { meta: esc(p.approval_text) }) : `<p class="tm-rule">${esc(p.approval_text)}</p>`}
      ${second ? `<p class="tm-muted">Then a second approval from</p>${personButton(second)}` : ''}
      ${isSales(p) ? `<p class="tm-muted">A request they make for another vertical goes to that vertical’s approver.</p>` : ''}
    </div>
    ${
      approves.length
        ? `<h3>Approves marketing requests for <span class="tm-count">${plural(approves.length, 'person', 'people')}</span></h3><div class="tm-list">${approves.map((k) => personButton(k, { size: 'sm' })).join('')}</div>`
        : ''
    }`;
  A.paint($('tm-sheet-in'));
  if (!sheet.open) sheet.showModal();
  /** @type {HTMLElement} */ (sheet.querySelector('[data-close]')).focus();
  if (push) {
    state.p = email;
    writeHash();
  }
}

function closePerson() {
  const sheet = /** @type {HTMLDialogElement} */ ($('tm-sheet'));
  if (sheet.open) sheet.close();
}

/* ------------------------------------------------------------------ the map (the main view) */
// The whole company as one reporting map: boxes joined by lines, top down. Each box shows who approves that person's
// marketing requests; when that isn't their manager the box says so in lime. Clicking a box selects it: its reporting
// chain and its approver light up, and the person's sheet opens.

/** The people on the map: everyone, or one group (state.g = 'v:<vertical>' or 'd:<department>'). */
function mapPool() {
  const g = state.g;
  if (g.startsWith('v:')) return data.people.filter((p) => isSales(p) && p.vertical === g.slice(2));
  if (g.startsWith('d:')) return data.people.filter((p) => !isSales(p) && (p.department || NO_DEPT) === g.slice(2));
  return data.people;
}
let inPool = new Set();
const kidsOf = (email) => (reportsOf.get(email) || []).filter((r) => inPool.has(r.email));
const vClass = (p) => `tm-v-${slug(isSales(p) ? p.vertical : 'inside')}`;
const ancestors = (email) => {
  const out = [];
  const seen = new Set([email]);
  let m = byEmail.get(email)?.manager;
  while (m && byEmail.has(m) && !seen.has(m)) {
    out.push(m);
    seen.add(m);
    m = byEmail.get(m).manager;
  }
  return out;
};
const subtree = (email, seen = new Set()) => {
  if (seen.has(email)) return 0;
  seen.add(email);
  return kidsOf(email).reduce((n, r) => n + 1 + subtree(r.email, seen), 0);
};

function mapBox(p) {
  const kids = kidsOf(p.email);
  const outside = p.manager && byEmail.has(p.manager) && !inPool.has(p.manager) ? byEmail.get(p.manager) : null;
  const appr = p.approver && byEmail.get(p.approver);
  const diff = p.approver && p.approver !== p.manager;
  const chain = selected ? ancestors(selected) : [];
  const sel = byEmail.get(selected);
  const cls = [
    'tm-mbox',
    vClass(p),
    p.email === selected ? 'is-selected' : '',
    chain.includes(p.email) ? 'is-chain' : '',
    sel && sel.approver === p.email ? 'is-approver' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const apprText = appr ? appr.name : p.approver ? p.approver : p.approval_text;
  return `<div class="${cls}" id="tm-m-${slug(p.email)}">
    ${outside ? `<button type="button" class="tm-mup" data-select-group="${esc(outside.email)}">↑ Reports to ${esc(outside.name)}</button>` : ''}
    <button type="button" class="tm-mperson" data-select="${esc(p.email)}" aria-label="${esc(`${p.name}, ${p.title || 'role not set'}. Approver: ${apprText}`)}">
      ${avatar(p, 'md')}
      <span class="tm-mtext"><span class="tm-name">${esc(p.name)}</span><span class="tm-role">${esc(p.title || 'Role not set')}</span></span>
    </button>
    <span class="tm-mappr${diff ? ' is-diff' : ''}${appr ? '' : ' is-none'}" title="${esc(p.approval_text)}">${
      appr ? A.html(appr.email, { name: appr.name, cls: 'tm-av-xs' }) : ''
    }<span><b>Approver</b> ${esc(apprText)}</span></span>
    ${
      kids.length
        ? `<button type="button" class="tm-mtoggle" data-expand="${esc(p.email)}" aria-expanded="${opened.has(p.email)}">${
            opened.has(p.email) ? 'Hide' : 'Show'
          } ${plural(kids.length, 'report')}${opened.has(p.email) ? '' : ` · ${subtree(p.email)} in all`}</button>`
        : ''
    }
  </div>`;
}

function mapNode(p, seen) {
  if (seen.has(p.email)) return '';
  seen.add(p.email);
  const kids = kidsOf(p.email)
    .slice()
    .sort((a, b) => subtree(b.email) - subtree(a.email) || a.name.localeCompare(b.name));
  const open = kids.length && opened.has(p.email);
  return `<li>${mapBox(p)}${open ? `<ul>${kids.map((k) => mapNode(k, seen)).join('')}</ul>` : ''}</li>`;
}

/** Who starts a tree: people whose manager isn't on this map. On the whole-company map, only those with reports. */
function mapRoots() {
  const whole = state.g === 'all';
  return mapPool()
    .filter((p) => !p.manager || !inPool.has(p.manager))
    .filter((p) => !whole || kidsOf(p.email).length)
    .sort((a, b) => subtree(b.email) - subtree(a.email) || a.name.localeCompare(b.name));
}

function renderMap() {
  const pool = mapPool();
  inPool = new Set(pool.map((p) => p.email));
  const seen = new Set();
  const roots = mapRoots();
  for (const r of roots) if (!openedFor.has(state.g)) opened.add(r.email);
  openedFor.add(state.g);
  const trees = roots.map((r) => `<ul class="tm-org">${mapNode(r, seen)}</ul>`).join('');
  const loose = state.g === 'all' ? pool.filter((p) => (!p.manager || !byEmail.has(p.manager)) && !kidsOf(p.email).length) : [];
  const title = state.g === 'all' ? 'Who reports to whom' : `${state.g.slice(2)}: who reports to whom`;
  const legend = [...data.verticals.filter((v) => data.people.some((p) => p.vertical === v)), data.inside_team]
    .map((v) => `<span class="tm-key tm-v-${slug(v === data.inside_team ? 'inside' : v)}">${esc(v)}</span>`)
    .join('');
  return `
    <div class="tm-maphead">
      <div>
        <h2 class="tm-maptitle">${esc(title)} <span class="tm-count">${plural(pool.length, 'person', 'people')}</span></h2>
        <p class="tm-mapnote">Click anyone to see their reporting line and who approves their marketing requests. <span class="tm-key-diff">Lime</span> means someone other than their manager approves.</p>
      </div>
      <div class="tm-legend" aria-label="Colours">${legend}</div>
    </div>
    <div class="tm-viewport" id="tm-viewport" tabindex="0" aria-label="Reporting map: scroll or drag to move around">
      <div class="tm-canvas" id="tm-canvas" style="zoom:${zoom}">${trees || '<p class="tm-empty">No reporting lines yet.</p>'}</div>
    </div>
    ${
      loose.length
        ? `<details class="tm-loose"><summary>Not linked to a manager yet <span class="tm-count">${plural(loose.length, 'person', 'people')}</span></summary>${grid(loose, (p) => esc(isSales(p) ? p.vertical : `Inside Team · ${p.department || NO_DEPT}`))}</details>`
        : ''
    }`;
}

/** Start a map in the middle, at the top. */
function centreMap() {
  const vp = document.getElementById('tm-viewport');
  if (vp) {
    vp.scrollLeft = (vp.scrollWidth - vp.clientWidth) / 2;
    vp.scrollTop = 0;
  }
}

/** Expand the path to a person, select them, centre them on the map and open their sheet. */
function reveal(email, { sheet = true } = {}) {
  if (!byEmail.has(email)) return;
  if (state.tab !== 'map' || state.q) {
    state = { ...state, tab: 'map', q: '' };
    /** @type {HTMLInputElement} */ ($('tm-q')).value = '';
    $('tm-hits').hidden = true;
  }
  if (state.g !== 'all' && !mapPool().some((p) => p.email === email)) state.g = 'all';
  for (const a of ancestors(email)) opened.add(a);
  selected = email;
  writeHash(true);
  render();
  const box = document.getElementById(`tm-m-${slug(email)}`);
  const vp = $('tm-viewport');
  if (box && vp) {
    const b = box.getBoundingClientRect();
    const v = vp.getBoundingClientRect();
    vp.scrollBy({
      left: b.left + b.width / 2 - (v.left + v.width / 2),
      top: b.top - v.top - 40,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
    box.scrollIntoView({ block: 'nearest' });
  }
  if (sheet) openPerson(email);
}

/** Search on the map: a short list under the search box; choosing a name finds them on the map. */
function renderHits() {
  const list = $('tm-hits');
  if (state.tab !== 'map' || !state.q) {
    list.hidden = true;
    return;
  }
  const words = state.q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = data.people
    .map((p) => ({ p, s: score(p, words) }))
    .filter((x) => x.s)
    .sort((a, b) => b.s - a.s || a.p.name.localeCompare(b.p.name))
    .slice(0, 8)
    .map((x) => x.p);
  list.innerHTML = hits.length
    ? hits
        .map(
          (p) =>
            `<li><button type="button" data-reveal="${esc(p.email)}">${avatar(p, 'sm')}<span class="tm-person-text"><span class="tm-name">${esc(p.name)}</span><span class="tm-role">${esc(p.title || '')}${
              isSales(p) ? ` · ${esc(p.vertical)}` : ` · ${esc(p.department || 'Inside Team')}`
            }</span></span></button></li>`,
        )
        .join('')
    : `<li class="tm-nohit">Nobody matches “${esc(state.q)}”</li>`;
  list.hidden = false;
  A.paint(list);
}

/* ------------------------------------------------------------------ render */

function renderBar() {
  for (const b of document.querySelectorAll('[data-tab]')) {
    const on = /** @type {HTMLElement} */ (b).dataset.tab === state.tab;
    b.setAttribute('aria-selected', String(on));
    b.setAttribute('tabindex', on ? '0' : '-1');
  }
  const bar = /** @type {HTMLElement} */ (document.querySelector('.tm-bar'));
  if (state.tab === 'map') {
    const verts = data.verticals.filter((v) => data.people.some((p) => isSales(p) && p.vertical === v));
    const depts = [...new Set(data.people.filter((p) => !isSales(p)).map((p) => p.department || NO_DEPT))].sort(
      (a, b) => (a === NO_DEPT) - (b === NO_DEPT) || a.localeCompare(b),
    );
    const ok = state.g === 'all' || verts.includes(state.g.slice(2)) || depts.includes(state.g.slice(2));
    if (!ok || !/^(all|v:|d:)/.test(state.g)) state.g = 'all';
    const n = (g) =>
      g.startsWith('v:')
        ? data.people.filter((p) => isSales(p) && p.vertical === g.slice(2)).length
        : data.people.filter((p) => !isSales(p) && (p.department || NO_DEPT) === g.slice(2)).length;
    const pill = (g, label, count) =>
      `<button type="button" class="tm-pill" data-g="${esc(g)}" aria-pressed="${state.g === g}">${esc(label)} <span>${count}</span></button>`;
    $('tm-groups').innerHTML =
      pill('all', 'Whole company', data.people.length) +
      `<span class="tm-pill-label">Sales</span>` +
      verts.map((v) => pill(`v:${v}`, v, n(`v:${v}`))).join('') +
      `<span class="tm-pill-label">Inside Team</span>` +
      depts.map((d) => pill(`d:${d}`, d, n(`d:${d}`))).join('');
    $('tm-groups').hidden = false;
    $('tm-view').innerHTML =
      `<button type="button" data-map="open">Expand all</button><button type="button" data-map="close">Collapse</button><button type="button" data-map="out" aria-label="Zoom out">−</button><button type="button" data-map="in" aria-label="Zoom in">+</button>`;
    bar.classList.remove('tm-searching');
    return;
  }
  $('tm-groups').hidden = false;
  const pool = poolOf(state.tab);
  const counts = new Map();
  for (const p of pool) counts.set(groupOf(p), (counts.get(groupOf(p)) || 0) + 1);
  const names = state.tab === 'sales' ? data.verticals.filter((v) => counts.has(v)) : [...counts.keys()].sort(byName);
  if (state.g !== 'all' && !names.includes(state.g)) state.g = 'all';
  $('tm-groups').innerHTML = [
    ['all', state.tab === 'sales' ? 'All verticals' : 'All departments', pool.length],
    ...names.map((n) => [n, n, counts.get(n)]),
  ]
    .map(
      ([v, label, n]) =>
        `<button type="button" class="tm-pill" data-g="${esc(v)}" aria-pressed="${state.g === v}">${esc(label)} <span>${n}</span></button>`,
    )
    .join('');
  const views =
    state.tab === 'sales'
      ? [
          ['chart', 'Reporting lines'],
          ['region', 'By region'],
          ['az', 'A–Z'],
        ]
      : [
          ['chart', 'Reporting lines'],
          ['az', 'A–Z'],
        ];
  if (!views.some(([v]) => v === state.view)) state.view = 'chart';
  $('tm-view').innerHTML = views
    .map(([v, label]) => `<button type="button" data-view="${v}" aria-pressed="${state.view === v}">${label}</button>`)
    .join('');
  bar.classList.toggle('tm-searching', !!state.q);
}

function render() {
  renderBar();
  const main = $('tm-main');
  renderHits();
  if (state.tab === 'map') {
    main.innerHTML = renderMap();
  } else if (state.q) {
    main.innerHTML = results(state.q);
  } else {
    const pool = poolOf(state.tab);
    const groups = new Map();
    for (const p of pool) {
      const g = groupOf(p);
      if (state.g !== 'all' && g !== state.g) continue;
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(p);
    }
    const order = state.tab === 'sales' ? data.verticals.filter((v) => groups.has(v)) : [...groups.keys()].sort(byName);
    main.innerHTML = order.length ? order.map((g) => section(g, groups.get(g))).join('') : `<p class="tm-empty">Nobody here yet.</p>`;
  }
  A.paint(main);
}

function stats() {
  const sales = data.people.filter(isSales);
  const regions = new Set(sales.map((p) => p.region).filter(Boolean));
  const depts = new Set(
    data.people
      .filter((p) => !isSales(p))
      .map((p) => p.department)
      .filter(Boolean),
  );
  $('tm-stats').innerHTML = [
    [data.people.length, 'people'],
    [new Set(sales.map((p) => p.vertical)).size, 'sales verticals'],
    [regions.size, 'sales regions'],
    [depts.size, 'Inside Team departments'],
  ]
    .map(([n, l]) => `<div><dt>${l}</dt><dd>${n}</dd></div>`)
    .join('');
}

/* ------------------------------------------------------------------ events */

let typing = 0;
function wire() {
  const q = /** @type {HTMLInputElement} */ ($('tm-q'));
  q.value = state.q;
  q.addEventListener('input', () => {
    clearTimeout(typing);
    typing = window.setTimeout(() => {
      state.q = q.value.trim();
      writeHash(true);
      render();
    }, 120);
  });
  q.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && q.value) {
      q.value = '';
      state.q = '';
      writeHash(true);
      render();
    }
    if (e.key === 'Enter' && state.tab === 'map') {
      const first = /** @type {HTMLElement | null} */ (document.querySelector('#tm-hits [data-reveal]'));
      if (first) reveal(/** @type {string} */ (first.dataset.reveal));
      return;
    }
    if (e.key === 'Enter') {
      const first = /** @type {HTMLElement | null} */ (document.querySelector('#tm-main [data-open]'));
      if (first) openPerson(/** @type {string} */ (first.dataset.open));
    }
  });
  document.addEventListener('keydown', (e) => {
    const t = /** @type {HTMLElement} */ (e.target);
    if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(t.tagName) && !$('tm-sheet').hasAttribute('open')) {
      e.preventDefault();
      q.focus();
    }
  });
  document.addEventListener('click', (e) => {
    const t = /** @type {HTMLElement} */ (e.target);
    const rv = /** @type {HTMLElement | null} */ (t.closest('[data-reveal]'));
    if (rv) return reveal(/** @type {string} */ (rv.dataset.reveal));
    const rc = /** @type {HTMLElement | null} */ (t.closest('[data-reveal-close]'));
    if (rc) {
      closePerson();
      return reveal(/** @type {string} */ (rc.dataset.revealClose), { sheet: false });
    }
    const up = /** @type {HTMLElement | null} */ (t.closest('[data-select-group]'));
    if (up) {
      state.g = 'all';
      return reveal(/** @type {string} */ (up.dataset.selectGroup));
    }
    const sel = /** @type {HTMLElement | null} */ (t.closest('[data-select]'));
    if (sel) {
      selected = /** @type {string} */ (sel.dataset.select);
      render();
      return openPerson(selected);
    }
    const ex = /** @type {HTMLElement | null} */ (t.closest('[data-expand]'));
    if (ex) {
      const e2 = /** @type {string} */ (ex.dataset.expand);
      if (opened.has(e2)) opened.delete(e2);
      else opened.add(e2);
      render();
      document.querySelector(`[data-expand="${CSS.escape(e2)}"]`)?.focus();
      return;
    }
    const mt = /** @type {HTMLElement | null} */ (t.closest('[data-map]'));
    if (mt) {
      const a = mt.dataset.map;
      if (a === 'open') for (const p of mapPool()) if (kidsOf(p.email).length) opened.add(p.email);
      if (a === 'close') {
        opened.clear();
        openedFor.clear();
      }
      if (a === 'in') zoom = Math.min(1.4, Math.round((zoom + 0.1) * 10) / 10);
      if (a === 'out') zoom = Math.max(0.4, Math.round((zoom - 0.1) * 10) / 10);
      render();
      return;
    }
    const open = /** @type {HTMLElement | null} */ (t.closest('[data-open]'));
    if (open) {
      const who = /** @type {string} */ (open.dataset.open);
      if (state.tab === 'map' && !state.q) return reveal(who);
      return openPerson(who);
    }
    const tab = /** @type {HTMLElement | null} */ (t.closest('[data-tab]'));
    if (tab) {
      state = { ...state, tab: /** @type {string} */ (tab.dataset.tab), g: 'all', q: '' };
      q.value = '';
      writeHash();
      return render();
    }
    const g = /** @type {HTMLElement | null} */ (t.closest('[data-g]'));
    if (g) {
      state.g = /** @type {string} */ (g.dataset.g);
      writeHash();
      render();
      return centreMap();
    }
    const v = /** @type {HTMLElement | null} */ (t.closest('[data-view]'));
    if (v) {
      state.view = /** @type {string} */ (v.dataset.view);
      writeHash();
      return render();
    }
    const tog = /** @type {HTMLElement | null} */ (t.closest('.tm-toggle'));
    if (tog) {
      const open = tog.getAttribute('aria-expanded') === 'true';
      tog.setAttribute('aria-expanded', String(!open));
      const list = document.getElementById(/** @type {string} */ (tog.getAttribute('aria-controls')));
      if (list) list.hidden = open;
      return;
    }
    if (t.closest('[data-close]')) closePerson();
  });
  // Arrow keys move between the tabs.
  $('tm-tab-sales').parentElement?.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const order = ['map', 'depts', 'sales', 'inside'];
    const next = order[(order.indexOf(state.tab) + (e.key === 'ArrowRight' ? 1 : order.length - 1)) % order.length];
    state = { ...state, tab: next, g: 'all', q: '' };
    q.value = '';
    writeHash();
    render();
    $(`tm-tab-${next}`).focus();
  });
  // Drag the map to move around it (mouse); touch scrolls natively.
  let drag = null;
  document.addEventListener('pointerdown', (e) => {
    const vp = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('#tm-viewport'));
    if (!vp || e.pointerType !== 'mouse' || /** @type {HTMLElement} */ (e.target).closest('button')) return;
    drag = { vp, x: e.clientX, y: e.clientY, l: vp.scrollLeft, t: vp.scrollTop };
    vp.classList.add('is-dragging');
  });
  document.addEventListener('pointermove', (e) => {
    if (!drag) return;
    drag.vp.scrollLeft = drag.l - (e.clientX - drag.x);
    drag.vp.scrollTop = drag.t - (e.clientY - drag.y);
  });
  document.addEventListener('pointerup', () => {
    if (drag) drag.vp.classList.remove('is-dragging');
    drag = null;
  });
  const sheet = /** @type {HTMLDialogElement} */ ($('tm-sheet'));
  // A click on the backdrop closes the sheet.
  sheet.addEventListener('click', (e) => {
    if (e.target === sheet) closePerson();
  });
  sheet.addEventListener('close', () => {
    if (state.p) {
      state.p = '';
      writeHash();
    }
  });
  window.addEventListener('popstate', () => {
    readHash();
    q.value = state.q;
    render();
    if (state.p) openPerson(state.p, false);
    else closePerson();
  });
}

async function start() {
  readHash();
  let res;
  try {
    res = await fetch('/api/team', { credentials: 'same-origin', headers: { accept: 'application/json' } });
  } catch {
    res = null;
  }
  if (res && res.status === 401) return location.reload();
  if (!res || !res.ok) {
    $('tm-main').innerHTML = `<p class="tm-empty">The team couldn’t be loaded just now. <a href="">Try again</a>.</p>`;
    return;
  }
  data = await res.json();
  for (const p of data.people) byEmail.set(p.email, p);
  for (const p of data.people) {
    if (p.manager && p.manager !== p.email && byEmail.has(p.manager)) {
      if (!reportsOf.has(p.manager)) reportsOf.set(p.manager, []);
      reportsOf.get(p.manager).push(p);
    }
    if (p.approver) {
      if (!approvesFor.has(p.approver)) approvesFor.set(p.approver, []);
      approvesFor.get(p.approver).push(p);
    }
  }
  stats();
  wire();
  render();
  centreMap();
  if (state.p) state.tab === 'map' ? reveal(state.p) : openPerson(state.p, false);
  A.load().catch(() => {});
}

start();
