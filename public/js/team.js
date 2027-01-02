// Who's who (/team): the whole company at a glance and anyone in two keystrokes (owner, 2 Jan 2027: "make this UI and UX
// much better so it's easy to visually see the company's org and find people"). Data: GET /api/team (src/api/team.ts):
// names and titles (the org chart's where imported), departments, managers and who approves each person's marketing
// requests, with the same rule a new request follows. Avatars: the shared yondr-avatar.js.
//
// Views (in the URL hash, so any view or person can be shared: #view=chart&dept=Finance&p=email):
//   chart   the org chart: the top (CEO, President), then one card per leader reporting to the President, each with their
//           whole team as a tree you can fold; a department filter; search opens the chart at that person
//   depts   everyone by department, with headcounts and who leads each
//   sales   the sales teams by vertical and region
//   list    an A–Z directory: name, title, department, reports to, marketing approval
import './lib/yondr-avatar.js';
import { RANKS, rankOf } from './shared/ranks.js';

const A = /** @type {any} */ (globalThis).YondrAvatar;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
const slug = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const NO_DEPT = 'No department yet';
const VIEWS = [
  ['chart', 'Org chart'],
  ['depts', 'Departments'],
  ['sales', 'Sales'],
  ['list', 'Directory'],
];
// One colour per part of the company (the leaders reporting to the President), from the brand's greens, limes and
// accents; people keep their leader's colour wherever they appear.
const PALETTE = [
  '#2f6b2a',
  '#8a5a00',
  '#1f5f8b',
  '#8b2f5a',
  '#5a4a9e',
  '#0f7b6c',
  '#a0442c',
  '#4f6b35',
  '#7a6a1f',
  '#3d5a80',
  '#6b3e8b',
  '#2b7a4b',
];

/** @type {{ people: any[], verticals: string[], inside_team: string }} */
let data = { people: [], verticals: [], inside_team: 'Inside Team' };
const byEmail = new Map();
const reportsOf = new Map();
const approvesFor = new Map();
/** The top of the company (no manager, with people under them, or the CEO), the leaders under it, and who is outside. */
let top = [];
let leaders = [];
let unplaced = [];
const divisionOf = new Map(); // email -> leader email
const colourOf = new Map(); // leader email -> colour
const sizeOf = new Map(); // email -> people under them, themselves included
const deptDivision = new Map(); // department -> the leader whose part of the company most of it is in

let state = { view: 'chart', dept: 'all', q: '', p: '' };
const opened = new Set(); // managers whose team is unfolded in the chart

/* ------------------------------------------------------------------ the URL */
function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  const old = { map: 'chart', depts: 'depts', sales: 'sales', inside: 'depts' }[h.get('tab') || ''];
  const view = h.get('view') || old || 'chart';
  state = { view: VIEWS.some(([v]) => v === view) ? view : 'chart', dept: h.get('dept') || 'all', q: '', p: h.get('p') || '' };
}
function writeHash(replace = false) {
  const h = new URLSearchParams();
  if (state.view !== 'chart') h.set('view', state.view);
  if (state.dept !== 'all') h.set('dept', state.dept);
  if (state.p) h.set('p', state.p);
  const url = `#${h.toString()}`;
  if (url === location.hash) return;
  if (replace) history.replaceState(null, '', url);
  else history.pushState(null, '', url);
}

/* ------------------------------------------------------------------ the data */
const deptOf = (p) => p.department || NO_DEPT;
const colour = (p) => colourOf.get(divisionOf.get(p.email)) || '#6b6f60';
const kids = (email) => reportsOf.get(email) || [];
const chain = (p) => {
  const out = [];
  const seen = new Set([p.email]);
  let m = p.manager && byEmail.get(p.manager);
  while (m && !seen.has(m.email)) {
    out.unshift(m);
    seen.add(m.email);
    m = m.manager && byEmail.get(m.manager);
  }
  return out;
};
const approval = (p) =>
  p.approval_rule === 'not_needed'
    ? { auto: true, text: 'Auto-approved' }
    : p.approver && byEmail.get(p.approver)
      ? { who: byEmail.get(p.approver), text: p.approval_text }
      : { text: p.approval_text || 'No approver yet' };

function prepare() {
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
  const size = (e, seen = new Set()) => {
    if (seen.has(e)) return 0;
    seen.add(e);
    const n = 1 + kids(e).reduce((a, k) => a + size(k.email, seen), 0);
    sizeOf.set(e, n);
    return n;
  };
  for (const p of data.people) if (!sizeOf.has(p.email)) size(p.email);
  // Managers first (bigger teams first), then everyone else A–Z.
  for (const list of reportsOf.values())
    list.sort(
      (a, b) =>
        Math.min(1, kids(b.email).length) - Math.min(1, kids(a.email).length) ||
        sizeOf.get(b.email) - sizeOf.get(a.email) ||
        a.name.localeCompare(b.name),
    );
  const roots = data.people.filter((p) => !p.manager || !byEmail.has(p.manager) || p.manager === p.email);
  // The top, in the org chart's order: the CEO first (level 0 with no one under them in the chart), then the President.
  top = roots
    .filter((p) => kids(p.email).length || p.org_level === 0)
    .sort((a, b) => (a.org_level ?? 9) - (b.org_level ?? 9) || sizeOf.get(a.email) - sizeOf.get(b.email));
  unplaced = roots.filter((p) => !top.includes(p)).sort((a, b) => a.name.localeCompare(b.name));
  // The leaders: everyone reporting to the top (the President's direct reports), by department.
  leaders = top.flatMap((t) => kids(t.email)).sort((a, b) => deptOf(a).localeCompare(deptOf(b)) || a.name.localeCompare(b.name));
  leaders.forEach((l, i) => colourOf.set(l.email, PALETTE[i % PALETTE.length]));
  const mark = (e, lead, seen = new Set()) => {
    if (seen.has(e)) return;
    seen.add(e);
    divisionOf.set(e, lead);
    for (const k of kids(e)) mark(k.email, lead, seen);
  };
  for (const l of leaders) mark(l.email, l.email);
  const tally = new Map();
  for (const p of data.people) {
    const lead = divisionOf.get(p.email);
    if (!lead) continue;
    const k = deptOf(p);
    if (!tally.has(k)) tally.set(k, new Map());
    tally.get(k).set(lead, (tally.get(k).get(lead) || 0) + 1);
  }
  for (const [d, m] of tally) deptDivision.set(d, [...m].sort((a, b) => b[1] - a[1])[0][0]);
  // Anyone the chart can't reach from the top (a reporting line that loops) is listed with the people not on it yet.
  for (const p of data.people) if (!top.includes(p) && !divisionOf.has(p.email) && !unplaced.includes(p)) unplaced.push(p);
}

/* ------------------------------------------------------------------ pieces */
function avatar(p, size = 'md') {
  return A.html(p.email, { name: p.name, cls: `tm-av-${size}` });
}
function chip(p) {
  return `<span class="wh-chip" style="--c:${colour(p)}">${esc(deptOf(p))}</span>`;
}
function approvalText(p) {
  const a = approval(p);
  if (a.auto) return `<span class="wh-auto">Auto-approved</span>`;
  if (a.who) return `Approved by ${esc(a.who.name)}`;
  return `<span class="wh-muted">${esc(a.text)}</span>`;
}

/* ------------------------------------------------------------------ the org chart */
function row(p, depth) {
  const ks = kids(p.email);
  const open = opened.has(p.email);
  const dim = false;
  const lead = byEmail.get(divisionOf.get(p.email));
  const otherDept = lead && deptOf(p) !== deptOf(lead);
  return `<li class="wh-node${dim ? ' is-dim' : ''}" data-node="${esc(p.email)}">
    <div class="wh-row" style="--d:${depth}">
      <button type="button" class="wh-who" data-open="${esc(p.email)}">
        ${avatar(p, 'sm')}<span class="wh-txt"><span class="wh-name">${esc(p.name)}</span><span class="wh-title">${esc(p.title || 'Role not set')}${otherDept ? ` · ${esc(deptOf(p))}` : ''}</span></span>
      </button>
      ${
        ks.length
          ? `<button type="button" class="wh-fold" data-fold="${esc(p.email)}" aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} ${esc(p.name)}’s team (${sizeOf.get(p.email) - 1})">${sizeOf.get(p.email) - 1}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 10 4 4 4-4"/></svg></button>`
          : ''
      }
    </div>
    ${ks.length && open ? `<ul class="wh-tree">${ks.map((k) => row(k, depth + 1)).join('')}</ul>` : ''}
  </li>`;
}

function leaderCard(l) {
  const team = sizeOf.get(l.email);
  const depts = new Map();
  const walk = (p) => {
    depts.set(deptOf(p), (depts.get(deptOf(p)) || 0) + 1);
    kids(p.email).forEach(walk);
  };
  walk(l);
  const ks = kids(l.email);
  return `<section class="wh-div" style="--c:${colourOf.get(l.email)}" aria-label="${esc(deptOf(l))}: ${esc(l.name)}">
    <header class="wh-div-head">
      <p class="wh-div-dept">${esc(deptOf(l))}<span>${plural(team, 'person', 'people')}</span></p>
      <button type="button" class="wh-lead" data-open="${esc(l.email)}">${avatar(l, 'lg')}<span class="wh-txt"><span class="wh-name">${esc(l.name)}</span><span class="wh-title">${esc(l.title || '')}</span></span></button>
      <div class="wh-teams"><span class="wh-teams-l">Org chart${depts.size > 1 ? 's' : ''}:</span>${[...depts]
        .sort((a, b) => (a[0] === deptOf(l) ? -1 : b[0] === deptOf(l) ? 1 : b[1] - a[1]))
        .map(
          ([d, n]) =>
            `<button type="button" class="wh-team" data-dept="${esc(d)}" title="Open the ${esc(d)} org chart">${esc(d)} <span>${n}</span></button>`,
        )
        .join('')}</div>
    </header>
    ${ks.length ? `<ul class="wh-tree wh-tree-top">${ks.map((k) => row(k, 0)).join('')}</ul>` : `<p class="wh-muted wh-solo">No one reports to ${esc(l.name.split(' ')[0])} yet.</p>`}
  </section>`;
}

/* ------------------------------------------------------------------ one department's org chart */
// Owner, 2 Jan 2027: "clicking on each department should show the actual org chart for that department. Each person is
// then clickable". Boxes joined by lines, top down, from the department's people whose manager is outside it (shown
// above them: who they report to). A manager whose team is all individual contributors shows them as a column, so even
// a 20-person department stays readable; a wide one scrolls inside its frame, never the page.
// Rows by seniority (owner, 2 Jan 2027: "put people on the same horizontal lines as their titles outline… Managers and
// directors are still under VPs and SVPs"): each person sits on their title's row, and always below their own manager.
const OC = { col: 212, boxW: 188, boxH: 124, gap: 50, smallH: 58, smallGap: 8, gutter: 112, band: 12 };
function ocBox(p, x, y, cls = '') {
  const otherDept = state.dept !== 'all' && deptOf(p) !== state.dept;
  return `<button type="button" class="ocx-box${cls}" data-open="${esc(p.email)}" data-oc="${esc(p.email)}" style="--c:${colour(p)};left:${x}px;top:${y}px" title="${esc(p.name)}: ${esc(p.title || '')}">
    ${avatar(p, 'sm')}<span class="ocx-name">${esc(p.name)}</span><span class="ocx-title">${esc(p.title || 'Role not set')}</span>${
      otherDept ? `<span class="ocx-dept">${esc(deptOf(p))}</span>` : ''
    }</button>`;
}
function renderDeptChart(dept) {
  const members = data.people.filter((p) => deptOf(p) === dept);
  if (!members.length) return `<p class="wh-empty">Nobody in ${esc(dept)} yet.</p>`;
  const set = new Set(members.map((p) => p.email));
  const inKids = (e) => kids(e).filter((k) => set.has(k.email));
  const bySize = (a, b) => sizeOf.get(b.email) - sizeOf.get(a.email) || a.name.localeCompare(b.name);
  // The department's top people (their manager is outside it), grouped by who that manager is; anyone not reached from
  // them (a reporting line that loops) starts a group of their own, so everyone in the department is on its chart.
  const roots = members.filter((p) => !p.manager || !set.has(p.manager)).sort(bySize);
  const groups = new Map();
  for (const r of roots) {
    const k = r.manager && byEmail.has(r.manager) ? r.manager : '';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const level = new Map();
  const place = (p, parent) => {
    if (level.has(p.email)) return;
    level.set(p.email, Math.max(rankOf(p.title), parent + 1));
    for (const k of inKids(p.email)) place(k, level.get(p.email));
  };
  for (const r of roots) place(r, -1);
  for (const p of [...members].sort(bySize))
    if (!level.has(p.email)) {
      groups.set(`~${p.email}`, [p]);
      place(p, -1);
    }
  // A manager whose team are all individual contributors on one row gets them as a column (keeps wide teams narrow).
  const stacked = (p) => {
    const ks = inKids(p.email);
    return ks.length > 2 && ks.every((k) => !inKids(k.email).length) && new Set(ks.map((k) => level.get(k.email))).size === 1;
  };
  const width = new Map();
  const measure = (p) => {
    const ks = inKids(p.email);
    const w = !ks.length || stacked(p) ? 1 : ks.reduce((a, k) => a + measure(k), 0);
    width.set(p.email, w);
    return w;
  };
  // Rows: only the levels this department uses, in order; the "Reports to" band above them.
  const used = [...new Set([...level.values()])].sort((a, b) => a - b);
  const hasBoss = [...groups.keys()].some((k) => k && !k.startsWith('~'));
  const top0 = hasBoss ? OC.band + OC.boxH + OC.gap : 8;
  const rowY = (lv) => top0 + used.indexOf(lv) * (OC.boxH + OC.gap);
  const boxes = [];
  const lines = [];
  const pos = new Map();
  let bottom = 0;
  const cx = (col) => OC.gutter + col * OC.col + OC.col / 2;
  const lay = (p, col) => {
    const w = width.get(p.email);
    const x = cx(col + w / 2 - 0.5);
    const y = rowY(level.get(p.email));
    pos.set(p.email, { x, y });
    boxes.push(ocBox(p, x - OC.boxW / 2, y));
    bottom = Math.max(bottom, y + OC.boxH);
    const ks = inKids(p.email).sort(bySize);
    if (!ks.length) return;
    const busY = y + OC.boxH + OC.gap / 2;
    if (stacked(p)) {
      const top = rowY(level.get(ks[0].email));
      const left = x - OC.boxW / 2 + 16;
      const rail = left - 10;
      lines.push(`M${x} ${y + OC.boxH}V${busY}H${rail}`);
      ks.forEach((k, i) => {
        const ky = top + i * (OC.smallH + OC.smallGap);
        boxes.push(ocBox(k, left, ky, ' ocx-small'));
        pos.set(k.email, { x: left, y: ky });
        lines.push(`M${rail} ${busY}V${ky + OC.smallH / 2}H${left}`);
        bottom = Math.max(bottom, ky + OC.smallH);
      });
      return;
    }
    let c = col;
    const xs = [];
    for (const k of ks) {
      lay(k, c);
      xs.push(pos.get(k.email));
      c += width.get(k.email);
    }
    lines.push(`M${x} ${y + OC.boxH}V${busY}`);
    if (xs.length > 1) lines.push(`M${Math.min(...xs.map((q) => q.x))} ${busY}H${Math.max(...xs.map((q) => q.x))}`);
    for (const q of xs) lines.push(`M${q.x} ${busY}V${q.y}`);
  };
  let col = 0;
  const bosses = [];
  for (const [boss, rs] of groups) {
    rs.sort(bySize);
    const start = col;
    const xs = [];
    for (const r of rs) {
      measure(r);
      lay(r, col);
      xs.push(pos.get(r.email));
      col += width.get(r.email);
    }
    const b = boss && !boss.startsWith('~') && byEmail.get(boss);
    if (b) {
      const bx = cx(start + (col - start) / 2 - 0.5);
      const by = OC.band;
      bosses.push(ocBox(b, bx - OC.boxW / 2, by, ' ocx-out'));
      const busY = by + OC.boxH + OC.gap / 2;
      lines.push(`M${bx} ${by + OC.boxH}V${busY}`);
      const all = [...xs.map((q) => q.x), bx];
      lines.push(`M${Math.min(...all)} ${busY}H${Math.max(...all)}`);
      for (const q of xs) lines.push(`M${q.x} ${busY}V${q.y}`);
    }
    col += 0.35; // a little air between groups
  }
  const W = Math.ceil(OC.gutter + col * OC.col + 8);
  const H = Math.ceil(bottom + 16);
  const labels = [
    hasBoss ? `<span class="ocx-row ocx-row-out" style="top:${OC.band + OC.boxH / 2}px">Reports to</span>` : '',
    ...used.map((lv) => `<span class="ocx-row" style="top:${rowY(lv) + OC.boxH / 2}px">${RANKS[Math.min(lv, RANKS.length - 1)]}</span>`),
  ].join('');
  const bands = used
    .map((lv, i) => (i % 2 ? '' : `<div class="ocx-band" style="top:${rowY(lv) - OC.gap / 2}px;height:${OC.boxH + OC.gap}px"></div>`))
    .join('');
  const head = roots.length === 1 ? roots[0] : null;
  const part = byEmail.get(deptDivision.get(dept));
  const c = colour(members[0]);
  return `<section class="oc" style="--c:${c}" aria-label="${esc(dept)} org chart">
    <header class="oc-head">
      <nav class="oc-crumbs" aria-label="Where you are"><button type="button" class="wh-link" data-dept="all">Whole company</button>${
        part && deptOf(part) !== dept ? ` <span aria-hidden="true">›</span> <span>${esc(deptOf(part))} · ${esc(part.name)}</span>` : ''
      } <span aria-hidden="true">›</span> <strong>${esc(dept)}</strong></nav>
      <h2>${esc(dept)} org chart <span class="wh-count">${plural(members.length, 'person', 'people')}</span></h2>
      <p class="wh-muted">${head ? `Led by ${esc(head.name)}${head.title ? `, ${esc(head.title)}` : ''}. ` : ''}Everyone in ${esc(dept)}, in rows by job title${
        hasBoss ? `; the dark boxes at the top are who they report to outside ${esc(dept)}` : ''
      }. Click anyone to see their card.</p>
    </header>
    <div class="oc-frame">
      <div class="ocx-labels" aria-hidden="true">${labels}</div>
      <div class="oc-scroll" tabindex="0" role="region" aria-label="${esc(dept)} org chart: scroll sideways if it’s wide">
        <div class="ocx" style="width:${W}px;height:${H}px">
          ${bands}
          <svg class="ocx-lines" width="${W}" height="${H}" aria-hidden="true"><path d="${lines.join('')}"/></svg>
          ${bosses.join('')}${boxes.join('')}
        </div>
      </div>
    </div>
  </section>`;
}

function renderChart() {
  if (state.dept !== 'all') return renderDeptChart(state.dept);
  const topCards = top
    .map(
      (t) =>
        `<button type="button" class="wh-top" data-open="${esc(t.email)}">${avatar(t, 'lg')}<span class="wh-txt"><span class="wh-name">${esc(t.name)}</span><span class="wh-title">${esc(t.title || '')}</span>${
          kids(t.email).length
            ? `<span class="wh-sub">${plural(kids(t.email).length, 'direct report')} · ${plural(sizeOf.get(t.email) - 1, 'person', 'people')} in all</span>`
            : ''
        }</span></button>`,
    )
    .join('');
  const cards = leaders.map(leaderCard).join('');
  return `<div class="wh-chart">
    <div class="wh-topline">${topCards}</div>
    <div class="wh-divs">${cards || `<p class="wh-empty">Nobody in ${esc(state.dept)} yet.</p>`}</div>
    ${
      unplaced.length && state.dept === 'all'
        ? `<section class="wh-unplaced"><h2>Not on the org chart yet <span class="wh-count">${unplaced.length}</span></h2><p class="wh-muted">In the staff directory, but not in the company org chart, so no manager is known.</p><ul class="wh-grid">${unplaced.map((p) => `<li>${card(p)}</li>`).join('')}</ul></section>`
        : ''
    }
  </div>`;
}

/* ------------------------------------------------------------------ departments, sales, directory */
function card(p, meta = '') {
  return `<button type="button" class="wh-card" data-open="${esc(p.email)}" style="--c:${colour(p)}">
    ${avatar(p, 'md')}<span class="wh-txt"><span class="wh-name">${esc(p.name)}</span><span class="wh-title">${esc(p.title || 'Role not set')}</span>${meta ? `<span class="wh-meta">${meta}</span>` : ''}</span>
  </button>`;
}
function groupBy(list, key) {
  const m = new Map();
  for (const p of list) {
    const k = key(p);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(p);
  }
  return m;
}
const byLevel = (a, b) =>
  (a.org_level ?? 9) - (b.org_level ?? 9) || sizeOf.get(b.email) - sizeOf.get(a.email) || a.name.localeCompare(b.name);

function renderDepts() {
  const groups = groupBy(data.people, deptOf);
  const names = [...groups.keys()]
    .filter((d) => state.dept === 'all' || d === state.dept)
    .sort((a, b) => (a === NO_DEPT) - (b === NO_DEPT) || a.localeCompare(b));
  return `<div class="wh-sections">${names
    .map((d) => {
      const list = groups.get(d).sort(byLevel);
      const head = list.find((p) => !p.manager || deptOf(byEmail.get(p.manager) || {}) !== d);
      return `<section class="wh-section" style="--c:${colour(list[0])}" id="wh-d-${slug(d)}">
        <header><h2>${esc(d)} <span class="wh-count">${list.length}</span> <button type="button" class="wh-btn-sm" data-dept="${esc(d)}" data-chart>See the org chart</button></h2>${head ? `<p class="wh-muted">Led by ${esc(head.name)}${head.title ? `, ${esc(head.title)}` : ''}</p>` : ''}</header>
        <ul class="wh-grid">${list.map((p) => `<li>${card(p, p.manager && byEmail.get(p.manager) ? `Reports to ${esc(byEmail.get(p.manager).name)}` : '')}</li>`).join('')}</ul>
      </section>`;
    })
    .join('')}</div>`;
}

function renderSales() {
  const sales = data.people.filter(
    (p) => p.vertical && p.vertical !== data.inside_team && (state.dept === 'all' || deptOf(p) === state.dept),
  );
  const groups = groupBy(sales, (p) => p.vertical);
  const order = data.verticals.filter((v) => groups.has(v));
  if (!order.length) return `<p class="wh-empty">No sales teams here.</p>`;
  return `<div class="wh-sections">${order
    .map((v) => {
      const list = groups.get(v).sort(byLevel);
      const regions = groupBy(list, (p) => p.region || '');
      const parts = [...regions.keys()].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b));
      return `<section class="wh-section" style="--c:${colour(list[0])}"><header><h2>${esc(v)} <span class="wh-count">${list.length}</span></h2></header>
        ${parts
          .map(
            (r) =>
              `${parts.length > 1 || r ? `<h3 class="wh-region">${esc(r || 'No region yet')} <span class="wh-count">${regions.get(r).length}</span></h3>` : ''}<ul class="wh-grid">${regions
                .get(r)
                .map((p) => `<li>${card(p, esc(deptOf(p)))}</li>`)
                .join('')}</ul>`,
          )
          .join('')}
      </section>`;
    })
    .join('')}</div>`;
}

function renderList() {
  const list = data.people.filter((p) => state.dept === 'all' || deptOf(p) === state.dept).sort((a, b) => a.name.localeCompare(b.name));
  return `<div class="wh-table-wrap" role="region" aria-label="Directory" tabindex="0"><table class="wh-table">
    <caption class="wh-sr">Everyone at Yondr${state.dept !== 'all' ? ` in ${esc(state.dept)}` : ''}, A–Z</caption>
    <thead><tr><th scope="col">Name</th><th scope="col">Department</th><th scope="col">Reports to</th><th scope="col">Marketing requests</th></tr></thead>
    <tbody>${list
      .map((p) => {
        const m = p.manager && byEmail.get(p.manager);
        return `<tr><td>${card(p)}</td><td data-label="Department">${chip(p)}</td><td data-label="Reports to">${m ? `<button type="button" class="wh-link" data-open="${esc(m.email)}">${esc(m.name)}</button>` : '<span class="wh-muted">Nobody</span>'}</td><td data-label="Marketing requests">${approvalText(p)}</td></tr>`;
      })
      .join('')}</tbody></table></div>`;
}

/* ------------------------------------------------------------------ search */
function score(p, words) {
  const name = p.name.toLowerCase();
  const hay = [p.name, p.title, deptOf(p), p.vertical, p.region, p.email].join(' ').toLowerCase();
  if (!words.every((w) => hay.includes(w))) return 0;
  return (name.startsWith(words[0]) ? 4 : 0) + (name.split(' ').some((x) => x.startsWith(words[0])) ? 2 : 0) + 1;
}
function hits(q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return data.people
    .map((p) => ({ p, s: score(p, words) }))
    .filter((x) => x.s)
    .sort((a, b) => b.s - a.s || a.p.name.localeCompare(b.p.name))
    .slice(0, 8)
    .map((x) => x.p);
}
let active = -1;
function renderHits() {
  const list = hits(state.q);
  const ul = $('wh-hits');
  const input = /** @type {HTMLInputElement} */ ($('wh-q'));
  if (!state.q) {
    ul.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    return;
  }
  ul.innerHTML = list.length
    ? list
        .map(
          (p, i) =>
            `<li role="option" id="wh-hit-${i}" aria-selected="${i === active}" data-pick="${esc(p.email)}">${avatar(p, 'sm')}<span class="wh-txt"><span class="wh-name">${esc(p.name)}</span><span class="wh-title">${esc(p.title || '')}</span></span>${chip(p)}</li>`,
        )
        .join('')
    : `<li class="wh-nohit" role="option" aria-disabled="true">Nobody matches “${esc(state.q)}”. Try part of a name, a role or a department.</li>`;
  ul.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-activedescendant', active >= 0 && list[active] ? `wh-hit-${active}` : '');
  A.paint(ul);
}

/** Open the chart at a person: unfold the way down to them, scroll there, highlight them, open their card. */
function reveal(email) {
  const p = byEmail.get(email);
  if (!p) return;
  state = { ...state, view: 'chart', dept: 'all', q: '' };
  for (const m of chain(p)) opened.add(m.email);
  render();
  requestAnimationFrame(() => {
    const el = document.querySelector(
      `[data-node="${CSS.escape(email)}"] > .wh-row, .wh-lead[data-open="${CSS.escape(email)}"], .wh-top[data-open="${CSS.escape(email)}"]`,
    );
    if (el) {
      const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
      el.classList.add('is-found');
      setTimeout(() => el.classList.remove('is-found'), 2400);
    }
    openPerson(email);
  });
}

/* ------------------------------------------------------------------ a person */
function personRow(p, meta = '') {
  return `<button type="button" class="wh-card wh-card-flat" data-open="${esc(p.email)}" style="--c:${colour(p)}">${avatar(p, 'sm')}<span class="wh-txt"><span class="wh-name">${esc(p.name)}</span><span class="wh-title">${esc(meta || p.title || '')}</span></span></button>`;
}
function openPerson(email, push = true) {
  const p = byEmail.get(email);
  if (!p) return;
  const sheet = /** @type {HTMLDialogElement} */ ($('wh-sheet'));
  const up = chain(p);
  const ks = kids(p.email);
  const a = approval(p);
  const second = p.second_approver && byEmail.get(p.second_approver);
  const approves = approvesFor.get(p.email) || [];
  $('wh-sheet-in').innerHTML = `
    <div class="wh-sheet-top" style="--c:${colour(p)}">
      ${avatar(p, 'xl')}
      <div><p class="wh-sheet-dept"><button type="button" class="wh-deptlink" data-dept="${esc(deptOf(p))}" title="Open the ${esc(deptOf(p))} org chart">${esc(deptOf(p))}</button></p><h2 id="wh-sheet-name">${esc(p.name)}</h2><p class="wh-sheet-title">${esc(p.title || 'Role not set')}</p>
      <p><a href="mailto:${esc(p.email)}">${esc(p.email)}</a></p></div>
      <button type="button" class="wh-close" data-close aria-label="Close">×</button>
    </div>
    <button type="button" class="wh-btn" data-reveal="${esc(p.email)}">Show in the org chart</button>
    <h3>Reporting line</h3>
    ${
      up.length
        ? `<ol class="wh-chain">${up.map((m) => `<li><button type="button" class="wh-link" data-open="${esc(m.email)}">${esc(m.name)}</button><span>${esc(m.title || '')}</span></li>`).join('')}<li aria-current="true"><strong>${esc(p.name)}</strong></li></ol>`
        : `<p class="wh-muted">${p.org_level === 0 || kids(p.email).length ? 'At the top of the company.' : 'No manager known: not on the org chart yet.'}</p>`
    }
    ${ks.length ? `<h3>Direct reports <span class="wh-count">${ks.length}</span>${sizeOf.get(p.email) - 1 > ks.length ? ` <span class="wh-muted">· ${sizeOf.get(p.email) - 1} in their team</span>` : ''}</h3><div class="wh-list">${ks.map((k) => personRow(k)).join('')}</div>` : ''}
    <h3>Their marketing requests</h3>
    <div class="wh-appr">
      ${a.auto ? `<p><span class="wh-auto">Auto-approved</span> No approval needed.</p>` : a.who ? personRow(a.who, `Approves their requests · ${a.who.title || ''}`) : `<p class="wh-muted">${esc(a.text)}</p>`}
      ${second ? `<p class="wh-muted">Then a second approval from</p>${personRow(second)}` : ''}
    </div>
    ${
      approves.length
        ? `<h3>Approves marketing requests for <span class="wh-count">${approves.length}</span></h3><div class="wh-list">${approves
            .sort((x, y) => x.name.localeCompare(y.name))
            .map((k) => personRow(k))
            .join('')}</div>`
        : ''
    }`;
  A.paint($('wh-sheet-in'));
  if (!sheet.open) sheet.showModal();
  /** @type {HTMLElement} */ (sheet.querySelector('[data-close]')).focus();
  if (push) {
    state.p = email;
    writeHash();
  }
}
function closePerson() {
  const sheet = /** @type {HTMLDialogElement} */ ($('wh-sheet'));
  if (sheet.open) sheet.close();
}

/* ------------------------------------------------------------------ the page */
function renderBar() {
  $('wh-views').innerHTML = VIEWS.map(
    ([v, l]) =>
      `<button type="button" role="tab" id="wh-view-${v}" aria-selected="${state.view === v}" tabindex="${state.view === v ? 0 : -1}" data-view="${v}">${l}</button>`,
  ).join('');
  const groups = groupBy(data.people, deptOf);
  const names = [...groups.keys()].sort((a, b) => (a === NO_DEPT) - (b === NO_DEPT) || a.localeCompare(b));
  if (state.dept !== 'all' && !groups.has(state.dept)) state.dept = 'all';
  // One compact Department button (owner, 2 Jan 2027: "the filters need to be expandable and better organized"): its
  // panel lists the departments under the part of the company they belong to, with headcounts.
  const chipFor = (d) =>
    `<button type="button" class="wh-pill" data-dept="${esc(d)}" aria-pressed="${state.dept === d}" style="--c:${colour(groups.get(d)[0])}">${esc(d)} <span>${groups.get(d).length}</span></button>`;
  const parts = leaders.map((l) => ({ l, depts: names.filter((d) => deptDivision.get(d) === l.email) })).filter((x) => x.depts.length);
  const other = names.filter((d) => !deptDivision.get(d));
  const current = state.dept === 'all' ? 'Everyone' : state.dept;
  $('wh-depts').innerHTML = '';
  $('wh-tools').innerHTML = `<div class="wh-deptpick">
      <button type="button" class="wh-deptbtn${state.dept === 'all' ? '' : ' is-on'}" data-deptmenu aria-expanded="false" aria-controls="wh-deptpanel">
        <span class="wh-deptbtn-l">Department</span> <b>${esc(current)}</b>${state.dept === 'all' ? '' : ` <span class="wh-count">${groups.get(state.dept).length}</span>`}
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 10 4 4 4-4"/></svg></button>
      ${state.dept === 'all' ? '' : `<button type="button" class="wh-btn-sm" data-dept="all" aria-label="Show everyone">Show everyone</button>`}
      <div class="wh-deptpanel" id="wh-deptpanel" hidden role="dialog" aria-label="Choose a department">
        <div class="wh-deptpanel-top"><button type="button" class="wh-pill" data-dept="all" aria-pressed="${state.dept === 'all'}">Everyone <span>${data.people.length}</span></button>
        <p class="wh-muted">Pick a department to see its own org chart.</p></div>
        <div class="wh-deptgroups">${parts
          .map(
            ({ l, depts }) =>
              `<section style="--c:${colourOf.get(l.email)}"><h3>${esc(deptOf(l))}<span>${esc(l.name)}</span></h3><div>${depts.map(chipFor).join('')}</div></section>`,
          )
          .join(
            '',
          )}${other.length ? `<section><h3>Elsewhere<span>Not under one leader</span></h3><div>${other.map(chipFor).join('')}</div></section>` : ''}</div>
      </div>
    </div>
    ${
      state.view === 'chart' && state.dept === 'all'
        ? `<span class="wh-tools-sep"></span><button type="button" class="wh-btn-sm" data-all="open">Expand all</button><button type="button" class="wh-btn-sm" data-all="close">Collapse all</button>`
        : ''
    }`;
}
function render() {
  renderBar();
  const main = $('wh-main');
  main.innerHTML =
    state.view === 'depts' ? renderDepts() : state.view === 'sales' ? renderSales() : state.view === 'list' ? renderList() : renderChart();
  A.paint(main);
}
function stats() {
  const depts = new Set(data.people.map((p) => p.department).filter(Boolean));
  $('wh-stats').innerHTML = [
    [data.people.length, 'people'],
    [depts.size, 'departments'],
    [
      leaders.length,
      top.length ? `leaders reporting to ${esc(top.find((t) => kids(t.email).length)?.name.split(' ')[0] || 'the top')}` : 'leaders',
    ],
  ]
    .map(([n, l]) => `<div><dt>${l}</dt><dd>${n}</dd></div>`)
    .join('');
}

function wire() {
  const q = /** @type {HTMLInputElement} */ ($('wh-q'));
  q.addEventListener('input', () => {
    state.q = q.value.trim();
    active = state.q ? 0 : -1;
    renderHits();
  });
  q.addEventListener('keydown', (e) => {
    const list = hits(state.q);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = list.length ? (active + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length : -1;
      renderHits();
    } else if (e.key === 'Enter' && list[active >= 0 ? active : 0]) {
      e.preventDefault();
      const p = list[active >= 0 ? active : 0];
      q.value = '';
      state.q = '';
      renderHits();
      reveal(p.email);
    } else if (e.key === 'Escape') {
      q.value = '';
      state.q = '';
      renderHits();
    }
  });
  document.addEventListener('keydown', (e) => {
    const panel = document.getElementById('wh-deptpanel');
    if (e.key === 'Escape' && panel && !panel.hidden) {
      panel.hidden = true;
      const b = /** @type {HTMLElement | null} */ (document.querySelector('[data-deptmenu]'));
      b?.setAttribute('aria-expanded', 'false');
      b?.focus();
      return;
    }
    if (e.key === '/' && document.activeElement !== q && !(/** @type {HTMLDialogElement} */ ($('wh-sheet')).open)) {
      e.preventDefault();
      q.focus();
    }
  });
  document.addEventListener('click', (e) => {
    const t = /** @type {HTMLElement} */ (e.target);
    if (!t.closest('.wh-search')) {
      $('wh-hits').hidden = true;
      q.setAttribute('aria-expanded', 'false');
    }
    const pick = t.closest('[data-pick]');
    if (pick) {
      q.value = '';
      state.q = '';
      renderHits();
      reveal(/** @type {HTMLElement} */ (pick).dataset.pick || '');
      return;
    }
    const rv = t.closest('[data-reveal]');
    if (rv) {
      closePerson();
      reveal(/** @type {HTMLElement} */ (rv).dataset.reveal || '');
      return;
    }
    const fold = t.closest('[data-fold]');
    if (fold) {
      const e2 = /** @type {HTMLElement} */ (fold).dataset.fold || '';
      opened.has(e2) ? opened.delete(e2) : opened.add(e2);
      render();
      /** @type {HTMLElement | null} */ (document.querySelector(`[data-fold="${CSS.escape(e2)}"]`))?.focus();
      return;
    }
    const open = t.closest('[data-open]');
    if (open) return openPerson(/** @type {HTMLElement} */ (open).dataset.open || '');
    if (t.closest('[data-close]')) return closePerson();
    const view = t.closest('[data-view]');
    if (view) {
      state.view = /** @type {HTMLElement} */ (view).dataset.view || 'chart';
      writeHash();
      render();
      return;
    }
    const menu = t.closest('[data-deptmenu]');
    const panel = document.getElementById('wh-deptpanel');
    if (menu && panel) {
      const open = panel.hidden;
      panel.hidden = !open;
      menu.setAttribute('aria-expanded', String(open));
      if (open) /** @type {HTMLElement | null} */ (panel.querySelector('[aria-pressed="true"]') || panel.querySelector('button'))?.focus();
      return;
    }
    if (panel && !panel.hidden && !t.closest('#wh-deptpanel')) {
      panel.hidden = true;
      document.querySelector('[data-deptmenu]')?.setAttribute('aria-expanded', 'false');
    }
    const dept = t.closest('[data-dept]');
    if (dept) {
      state.dept = /** @type {HTMLElement} */ (dept).dataset.dept || 'all';
      // A department name anywhere (a card, a section, a person's card) opens that department's org chart.
      if (!t.closest('.wh-deptpick')) state.view = 'chart';
      closePerson();
      writeHash();
      render();
      if (state.dept !== 'all' && state.view === 'chart') {
        $('wh-main').scrollIntoView({
          block: 'start',
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
        });
      }
      return;
    }
    const all = t.closest('[data-all]');
    if (all) {
      if (/** @type {HTMLElement} */ (all).dataset.all === 'open') {
        for (const p of data.people) if (kids(p.email).length) opened.add(p.email);
      } else {
        opened.clear();
      }
      render();
    }
  });
  // Arrow keys move between the views.
  $('wh-views').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const i = VIEWS.findIndex(([v]) => v === state.view);
    state.view = VIEWS[(i + (e.key === 'ArrowRight' ? 1 : VIEWS.length - 1)) % VIEWS.length][0];
    writeHash();
    render();
    $(`wh-view-${state.view}`).focus();
  });
  const sheet = /** @type {HTMLDialogElement} */ ($('wh-sheet'));
  sheet.addEventListener('close', () => {
    if (state.p) {
      state.p = '';
      writeHash();
    }
  });
  sheet.addEventListener('click', (e) => {
    if (e.target === sheet) closePerson();
  });
  addEventListener('popstate', () => {
    readHash();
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
    $('wh-main').innerHTML = `<p class="wh-empty">The team couldn’t be loaded just now. <a href="">Try again</a>.</p>`;
    return;
  }
  data = await res.json();
  prepare();
  stats();
  wire();
  render();
  if (state.p) reveal(state.p);
  A.load().catch(() => {});
}

start();
