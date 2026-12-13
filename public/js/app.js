// The app shell: router, navigation (the UI kit's sidebar, js/lib/yondr-shell.js; handbook 13 "UI kit"),
// notifications, search and the account menu.
// Each screen is a module in js/views/ exporting `default async function (main, ctx)`. It renders into `main` and may
// return a cleanup function. ctx = { params, query, path, navigate(url, {replace}), refreshCounts() }.

import { api } from './lib/api.js';
import { store, loadMe, isMarketing, isLead } from './lib/store.js';
import { html, raw, icon, avatar, ago, toast, esc, setTitle, empty } from './lib/ui.js';
import { ROLE_LABELS } from './shared/workflow.js';
import { renderWork, invalidateWork, waitingCount } from './lib/work.js';
// The UI kit (unchanged copies of overyondr-website-v1 scripts/shared): the portal icon map (the sidebar header's tile)
// and the sidebar shell; avatars come in via ui.js.
import './lib/yondr-icons.js';
import './lib/yondr-shell.js';
import './lib/yondr-tour.js';

const ROUTES = [
  [/^\/$/, 'home'],
  [/^\/new$/, 'new'],
  [/^\/new\/(?<type>[\w-]+)$/, 'new'],
  [/^\/requests\/(?<ref>MR-\d+)\/edit$/i, 'new'],
  [/^\/requests\/(?<ref>MR-\d+)\/submitted$/i, 'new', { submitted: true }],
  [/^\/requests\/(?<ref>MR-\d+)$/i, 'request'],
  [/^\/requests$/, 'list'],
  [/^\/projects$/, 'projects'],
  [/^\/projects\/(?<ref>PJ-\d+)$/i, 'projects'],
  [/^\/approvals$/, 'list', { scope: 'approvals' }],
  [/^\/queue$/, 'queue'],
  [/^\/reports$/, 'reports'],
  [/^\/admin(?:\/(?<tab>people|types|process|releases|audit))?$/, 'admin'],
  [/^\/settings$/, 'settings'],
  [/^\/profile$/, 'profile'],
  [/^\/help$/, 'help'],
];

const main = document.getElementById('main');
// Screens that show "Your work" beside them on wide screens (elsewhere it's the "Your work" button's sheet).
const RAIL_VIEWS = new Set(['home', 'new', 'request', 'projects']);
const rail = document.getElementById('rail');
let cleanup = null;
let renderId = 0;

function match(path) {
  for (const [re, view, extra] of ROUTES) {
    const m = path.match(re);
    if (m) return { view, params: { ...(m.groups || {}), ...(extra || {}) } };
  }
  return null;
}

export function navigate(url, { replace = false } = {}) {
  const u = new URL(url, location.origin);
  if (u.origin !== location.origin) return void (location.href = url);
  if (u.pathname + u.search + u.hash === location.pathname + location.search + location.hash && !replace) return render();
  history[replace ? 'replaceState' : 'pushState']({}, '', u.pathname + u.search + u.hash);
  render();
}

async function render() {
  const id = ++renderId;
  closeNav();
  closePopovers();
  closeSearch();
  if (typeof cleanup === 'function')
    try {
      cleanup();
    } catch {}
  cleanup = null;
  const path = location.pathname.replace(/\/+$/, '') || '/';
  const route = match(path);
  updateNav(path);
  closeWork();
  // The brief takes the full width: "Your work" is a drawer there (the Your work button), not a column.
  const inBrief = route?.view === 'new' && route.params.ref;
  document.body.dataset.rail = route && RAIL_VIEWS.has(route.view) && !inBrief ? 'on' : 'off';
  if (store.me) drawWork();
  if (!route) {
    setTitle('Not found');
    main.innerHTML = String(
      html`<div class="page narrow">
        ${empty('We couldn’t find that page', 'It may have moved. Head home to see your requests.', { art: 'compass', action: html`<a class="btn primary" href="/" data-link>Go home</a>` })}
      </div>`,
    );
    return;
  }
  const query = Object.fromEntries(new URLSearchParams(location.search));
  try {
    const mod = await import(`./views/${route.view}.js`);
    if (id !== renderId) return;
    main.scrollTop = 0;
    window.scrollTo({ top: 0 });
    cleanup = await mod.default(main, { params: route.params, query, path, navigate, refreshCounts });
    // Move focus to the new screen, unless the screen already put it somewhere useful (e.g. the brief's first question).
    const a = document.activeElement;
    if (id === renderId && !location.hash && !(a && a !== main && main.contains(a))) main.focus({ preventScroll: true });
  } catch (e) {
    if (id !== renderId) return;
    console.error(e);
    main.innerHTML = String(
      html`<div class="page narrow">
        ${empty(e.status === 404 ? 'We couldn’t find that request' : 'Something went wrong', e.message || 'Try reloading the page.', { art: 'alert', action: e.status === 404 ? html`<a class="btn" href="/" data-link>Go home</a>` : html`<button type="button" class="btn primary" data-retry>Try again</button> <a class="btn" href="/" data-link>Go home</a>` })}
      </div>`,
    );
    main.querySelector('[data-retry]')?.addEventListener('click', () => render());
  }
}

// ------------------------------------------------------------------ navigation (the UI kit's sidebar)
// Same destinations and role rules as before (the Worker enforces them; the sidebar only hides): Home, My requests,
// Projects, Approvals (approvers and final reviewers), "Your work"; Marketing team: Work queue, Reports, People &
// routing, Media release forms (leads and admins); Help. Foot: Tour (replays the tour), Notifications, the
// signed-in person (opens the account menu: profile, settings, help, sign out).
const SB = { logo: { light: '/brand/yondr-dark-green.svg', dark: '/brand/yondr-off-white.svg' } };
let shell = null;
let shellSig = '';

function navGroups() {
  const c = store.counts;
  const me = store.me;
  const items = [
    { id: 'home', href: '/', label: 'Home', icon: 'home' },
    { id: 'mine', href: '/requests', label: 'My requests', icon: 'inbox' },
    { id: 'projects', href: '/projects', label: 'Projects', icon: 'board' },
  ];
  // Final reviewers (the daily veto) see Approvals too: its "In final review" queue.
  if (me.is_approver || me.final_reviewer || c.approvals) {
    const n = (c.approvals || 0) + (c.final_review || 0);
    items.push({
      id: 'approvals',
      href: me.final_reviewer && !me.is_approver && !c.approvals ? '/approvals?view=final' : '/approvals',
      label: 'Approvals',
      icon: 'approve',
      count: n,
      countLabel: `${n} to decide`,
    });
  }
  const w = waitingCount();
  items.push({ id: 'work', label: 'Your work', icon: 'list', count: w, countLabel: `${w} waiting on you` });
  const team = [];
  if (isMarketing()) {
    team.push({
      id: 'queue',
      href: '/queue',
      label: 'Work queue',
      icon: 'queue',
      count: c.unassigned,
      countLabel: `${c.unassigned} unassigned`,
    });
    team.push({ id: 'reports', href: '/reports', label: 'Reports', icon: 'chart' });
  }
  if (isLead()) {
    team.push({ id: 'routing', href: '/admin', label: 'People & routing', icon: 'route' });
    team.push({ id: 'releases', href: '/admin/releases', label: 'Media release forms', icon: 'file' });
  }
  const groups = [{ items }];
  if (team.length) groups.push({ label: 'Marketing team', items: team });
  groups.push({ items: [{ id: 'help', href: '/help', label: 'Help', icon: 'help' }] });
  return groups;
}

/** Which sidebar entry a path belongs to (the same rule as before: a request page sits under My requests). */
function activeId(path) {
  if (path === '/') return 'home';
  if (path === '/admin/releases') return 'releases';
  const map = [
    ['/requests', 'mine'],
    ['/projects', 'projects'],
    ['/approvals', 'approvals'],
    ['/queue', 'queue'],
    ['/reports', 'reports'],
    ['/admin', 'routing'],
    ['/help', 'help'],
  ];
  for (const [base, id] of map) if (path === base || path.startsWith(base + '/')) return id;
  return null;
}

function shellConfig(path) {
  const me = store.me;
  const n = store.counts.unread || 0;
  return {
    ...SB,
    tool: 'Requests',
    toolIcon: 'requests',
    home: '/',
    user: me.email,
    search: { label: 'Search', kbd: '/', onClick: (e) => (e?.preventDefault(), openSearch()) },
    action: { label: 'New request', icon: 'plus', href: '/new' },
    groups: navGroups(),
    foot: [
      { id: 'tour', label: 'Tour', icon: 'sparkle' },
      { id: 'notifications', label: 'Notifications', icon: 'bell', count: n > 99 ? '99+' : n, countLabel: `${n} unread` },
    ],
    me: { email: me.email, name: me.name, role: ROLE_LABELS[me.role] + (me.is_approver ? ' · Approver' : ''), href: '/profile' },
    active: activeId(path),
    onSelect: (it, e) => {
      if (it.id === 'work') return void (e.preventDefault(), openWork());
      if (it.id === 'notifications') return void (e.preventDefault(), toggleInbox(e.target.closest('button')));
      if (it.id === 'tour') return void (e.preventDefault(), replayTour());
    },
  };
}

/** Draw (or redraw) the sidebar; counts change in place, a change of entries redraws it. */
function updateNav(path) {
  if (!store.me) return;
  const cfg = shellConfig(path);
  const sig = JSON.stringify(cfg.groups.map((g) => g.items.map((i) => [i.id, i.href])));
  if (!shell || sig !== shellSig) {
    if (shell && document.documentElement.classList.contains('y-drawer-open')) shell.closeDrawer();
    shell?.destroy();
    shell = globalThis.YondrShell.mount(cfg);
    shellSig = sig;
    document.querySelector('.y-sb-me')?.setAttribute('aria-haspopup', 'menu');
    addPhoneButtons();
  } else {
    shell.setActive(cfg.active);
    for (const g of [...cfg.groups, { items: cfg.foot }]) for (const it of g.items) if ('count' in it) shell.setCount(it.id, it.count);
  }
  paintPhoneButtons();
}

// On phones the sidebar is a drawer: "Your work" and the bell sit in the phone bar too, one tap away.
function addPhoneButtons() {
  const end = document.querySelector('.y-mbar .y-mbar-end');
  if (!end || end.querySelector('[data-open-work]')) return;
  end.innerHTML = String(
    html`<button
        type="button"
        class="y-btn y-btn--icon y-btn--sm mbar-btn"
        data-open-work
        aria-controls="rail"
        aria-expanded="false"
        aria-label="Your work"
      >
        ${raw(globalThis.YondrShell.icon('list', 'y-i--sm'))}<span class="dot-count" data-work-count hidden></span></button
      ><button
        type="button"
        class="y-btn y-btn--icon y-btn--sm mbar-btn"
        data-bell
        aria-haspopup="dialog"
        aria-expanded="false"
        aria-label="Notifications"
      >
        ${raw(globalThis.YondrShell.icon('bell', 'y-i--sm'))}<span class="dot-count" data-bell-count hidden></span>
      </button>`,
  );
  end.querySelector('[data-open-work]').addEventListener('click', () => (rail.classList.contains('open') ? closeWork(true) : openWork()));
  end.querySelector('[data-bell]').addEventListener('click', (e) => {
    e.stopPropagation();
    toggleInbox(e.currentTarget);
  });
}
function paintPhoneButtons() {
  const n = store.counts.unread || 0;
  const b = document.querySelector('[data-bell-count]');
  if (b) {
    b.hidden = !n;
    b.textContent = n > 99 ? '99+' : String(n);
    document.querySelector('[data-bell]').setAttribute('aria-label', n ? `Notifications, ${n} unread` : 'Notifications');
  }
  const w = waitingCount();
  const wb = document.querySelector('[data-work-count]');
  if (wb) {
    wb.hidden = !w;
    wb.textContent = String(w);
    document.querySelector('[data-open-work]').setAttribute('aria-label', w ? `Your work, ${w} waiting on you` : 'Your work');
  }
}

// ------------------------------------------------------------------ the tour (the UI kit's yondr-tour.js; handbook 13 "Tours")
// Once on a person's first visit, tracked by login (/api/tour); Tour in the sidebar and "Replay the tour" in Settings
// replay it. Steps for the person's role: requester (start, track, your work), approvers (Approvals), the marketing
// team (Work queue), leads (People & routing). A new feature: a step with since: TOUR_VERSION + 1, then bump
// TOUR_VERSION (people who saw the tour get a mini tour of the new steps, once); major: false keeps it out of the full
// tour (its text then goes in Help).
const TOUR_VERSION = 1;
const TOUR_STEPS = [
  {
    id: 'new',
    target: '.y-sb-action',
    title: 'Start a request',
    body: 'Tell us what you need in a few short questions, about 3–5 minutes.',
    since: 1,
  },
  {
    id: 'mine',
    target: '[data-y-id="mine"]',
    title: 'Track it here',
    body: 'My requests shows where each one stands and who is on it.',
    since: 1,
  },
  {
    id: 'work',
    target: '[data-y-id="work"], [data-open-work]',
    roles: ['requester'],
    title: 'Reviews and delivery',
    body: 'Questions, reviews and finished work that need you land in Your work.',
    since: 1,
  },
  {
    id: 'approvals',
    target: '[data-y-id="approvals"]',
    roles: ['approver'],
    title: 'Approve requests',
    body: 'Requests from your team wait here. Approve or decline in one click.',
    since: 1,
  },
  {
    id: 'queue',
    target: '[data-y-id="queue"]',
    roles: ['marketing'],
    title: 'Pick up new work',
    body: 'New requests land in the Work queue. Assign them, or take one.',
    since: 1,
  },
  {
    id: 'routing',
    target: '[data-y-id="routing"]',
    roles: ['lead'],
    title: 'People and routing',
    body: 'Choose who handles each request type, and who approves.',
    since: 1,
  },
];
let tour = null;
function tourRoles(me) {
  const r = [me.role];
  if (isMarketing()) r.push('marketing');
  if (isLead()) r.push('lead');
  if (me.is_approver || me.final_reviewer) r.push('approver');
  return r;
}
function startTour() {
  if (tour || !globalThis.YondrTour || !store.me) return;
  tour = globalThis.YondrTour.create({
    id: 'requests',
    version: TOUR_VERSION,
    steps: TOUR_STEPS,
    user: store.me.email,
    roles: tourRoles(store.me),
    api: '/api/tour',
    headers: { 'x-requested-with': 'mrp' },
  });
  tour.auto();
}
document.addEventListener('yondr:tour', () => replayTour());
function replayTour() {
  if (!tour) startTour();
  shell?.closeDrawer();
  tour?.start();
}

export async function refreshCounts() {
  invalidateWork();
  drawWork(true);
  try {
    const d = await api.get('/api/me');
    store.me = d.me;
    store.counts = d.counts;
    store.profile = d.profile || store.profile;
    updateNav(location.pathname.replace(/\/+$/, '') || '/');
  } catch {}
}

function setBell(n) {
  store.counts.unread = n;
  updateNav(location.pathname.replace(/\/+$/, '') || '/');
}

// ------------------------------------------------------------------ "Your work" (rail on wide screens, sheet below)
const workScrim = document.querySelector('.work-scrim');
let workOpener = null;
const workBtns = () => document.querySelectorAll('[data-open-work], .y-sb [data-y-id="work"]');
async function drawWork(force = false) {
  await renderWork(rail, store.me, { force });
  updateNav(location.pathname.replace(/\/+$/, '') || '/');
}
function openWork() {
  workOpener = document.activeElement;
  shell?.closeDrawer();
  rail.classList.add('open');
  rail.setAttribute('role', 'dialog');
  rail.setAttribute('aria-modal', 'true');
  workScrim.hidden = false;
  workBtns().forEach((b) => b.setAttribute('aria-expanded', 'true'));
  drawWork().then(() => rail.querySelector('a, button')?.focus());
  rail.querySelector('a, button')?.focus();
}
function closeWork(focusBtn = false) {
  if (!rail.classList.contains('open')) return;
  rail.classList.remove('open');
  rail.removeAttribute('role');
  rail.removeAttribute('aria-modal');
  workScrim.hidden = true;
  workBtns().forEach((b) => b.setAttribute('aria-expanded', 'false'));
  if (focusBtn) (workOpener?.isConnected && workOpener !== document.body ? workOpener : main).focus();
}
workScrim.addEventListener('click', () => closeWork(true));
rail.addEventListener('click', (e) => {
  if (e.target.closest('[data-close-work]')) closeWork(true);
  if (e.target.closest('[data-work-retry]')) drawWork(true);
});

// The phone drawer belongs to the kit's shell (Escape, scrim, focus); a navigation closes it.
function closeNav() {
  shell?.closeDrawer();
}

// ------------------------------------------------------------------ search (the sidebar's Search, or "/")
const searchPop = document.querySelector('[data-search-pop]');
let searchOpener = null;
function openSearch() {
  closePopovers();
  shell?.closeDrawer();
  searchOpener = document.activeElement;
  searchPop.hidden = false;
  document.getElementById('q').focus();
}
function closeSearch(focusBack = false) {
  if (searchPop.hidden) return;
  searchPop.hidden = true;
  if (focusBack && searchOpener?.isConnected) searchOpener.focus();
}

// ------------------------------------------------------------------ notifications popover
const inboxEl = document.querySelector('[data-inbox]');
const meMenu = document.querySelector('[data-me-menu]');
// Who opened the bell or the account menu (sidebar entry or phone bar button): focus goes back there.
let bellBtn = null;
let meBtn = null;
const bellBtns = () => document.querySelectorAll('[data-bell], .y-sb [data-y-id="notifications"]');

function closePopovers() {
  inboxEl.hidden = true;
  meMenu.hidden = true;
  bellBtns().forEach((b) => b.setAttribute('aria-expanded', 'false'));
  document.querySelector('.y-sb-me')?.setAttribute('aria-expanded', 'false');
}
function toggleInbox(from) {
  if (!inboxEl.hidden) return closePopovers();
  bellBtn = from || document.activeElement;
  openInbox();
}

async function openInbox() {
  closePopovers();
  closeSearch();
  shell?.closeDrawer();
  inboxEl.hidden = false;
  bellBtns().forEach((b) => b.setAttribute('aria-expanded', 'true'));
  inboxEl.innerHTML = String(
    html`<div class="inbox-head"><h2>Notifications</h2></div>
      <div class="page-loading" style="min-height:120px"><span class="spinner"></span></div>`,
  );
  try {
    const d = await api.get('/api/notifications');
    setBell(d.unread);
    inboxEl.innerHTML = String(
      html`<div class="inbox-head">
          <h2>Notifications</h2>
          ${d.unread ? html`<button type="button" class="link-btn small" data-read-all>Mark all read</button>` : ''}
        </div>
        <div class="inbox-list">
          ${
            d.items.length
              ? d.items.map(
                  (n) =>
                    html`<a
                      class="note ${n.read_at ? '' : 'unread'}"
                      href="${n.link || (n.ref ? `/requests/${n.ref}` : '/')}"
                      data-link
                      data-note="${n.id}"
                    >
                      ${avatar(n.actor_email === 'system' ? 'system' : n.actor_email, n.actor_email === 'system' ? 'Reminder' : null, 'sm')}
                      <span
                        ><span class="txt">${n.text}</span
                        >${n.ref ? html`<span class="tiny muted"> · ${n.title ? `${n.title} (${n.ref})` : n.ref}${n.project_name ? ` · ${n.project_name}` : ''}</span>` : ''}
                        <span class="when"
                          >${ago(n.created_at)}${n.action_needed && !n.read_at ? html` · <span class="act">Action needed</span>` : ''}</span
                        ></span
                      ></a
                    >`,
                )
              : empty('You’re all caught up', 'Updates on your requests will show up here.', { art: 'bell' })
          }
        </div>`,
    );
    inboxEl.querySelector('[data-read-all]')?.addEventListener('click', async () => {
      await api.post('/api/notifications/read', { all: true });
      refreshCounts();
      openInbox();
    });
    inboxEl.querySelector('.note, button')?.focus();
  } catch (e) {
    inboxEl.innerHTML = String(
      html`<div class="inbox-head"><h2>Notifications</h2></div>
        <p class="card-body muted">${e.message}</p>`,
    );
  }
}
inboxEl.addEventListener('click', (e) => {
  const n = e.target.closest('[data-note]');
  if (n)
    api
      .post('/api/notifications/read', { id: Number(n.dataset.note) })
      .then(refreshCounts)
      .catch(() => {});
});

function renderMeMenu() {
  const me = store.me;
  meMenu.innerHTML = String(
    html`<div class="menu-head">
        <div class="row">
          ${avatar(me.email, me.name, 'lg')}
          <div style="min-width:0">
            <strong>${me.name}</strong>
            <div class="tiny muted">${me.email}</div>
            <div class="tiny muted">${ROLE_LABELS[me.role]}${me.is_approver ? ' · Approver' : ''}</div>
          </div>
        </div>
      </div>
      <a href="/profile" data-link role="menuitem">${icon('user', 18)}Your profile</a>
      <a href="/settings" data-link role="menuitem">${icon('settings', 18)}Settings &amp; notifications</a>
      <a href="/help" data-link role="menuitem">${icon('help', 18)}Help &amp; how it works</a>
      <a href="https://auth.overyondrdev.com/logout?return=https%3A%2F%2Frequests.overyondrdev.com%2F" role="menuitem"
        >${icon('logout', 18)}Sign out</a
      >`,
  );
}
// The signed-in person at the foot of the sidebar opens the account menu (its link, /profile, works without script).
document.addEventListener(
  'click',
  (e) => {
    const me = e.target.closest?.('.y-sb .y-sb-me');
    if (!me || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (!meMenu.hidden) return closePopovers();
    closePopovers();
    closeSearch();
    shell?.closeDrawer();
    meBtn = me;
    renderMeMenu();
    meMenu.hidden = false;
    me.setAttribute('aria-expanded', 'true');
    meMenu.querySelector('a')?.focus();
  },
  true,
);
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-inbox], [data-me-menu], [data-bell], .y-sb [data-y-id="notifications"]')) closePopovers();
  if (!e.target.closest('[data-search-pop], .y-sb-search')) closeSearch();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (rail.classList.contains('open')) return closeWork(true);
    if (!searchPop.hidden) return closeSearch(true);
    if (!inboxEl.hidden || !meMenu.hidden) {
      const opener = !inboxEl.hidden ? bellBtn : meBtn;
      closePopovers();
      if (opener?.isConnected) opener.focus();
    }
  }
  // "/" opens the search (unless typing somewhere).
  if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) && !document.activeElement?.isContentEditable) {
    e.preventDefault();
    openSearch();
  }
});

// ------------------------------------------------------------------ search
document.querySelector('[data-search]').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = e.target.q.value.trim();
  if (!q) return;
  closeSearch();
  e.target.q.value = '';
  if (/^mr-?\d+$/i.test(q)) return navigate(`/requests/MR-${q.replace(/\D/g, '')}`);
  navigate(`/requests?scope=${isMarketing() ? 'all' : 'involved'}&q=${encodeURIComponent(q)}`);
});

// ------------------------------------------------------------------ links
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (
    a.target ||
    a.hasAttribute('download') ||
    a.getAttribute('href').startsWith('/api/') ||
    a.getAttribute('href').startsWith('/cdn-cgi/')
  )
    return;
  const u = new URL(a.href, location.href);
  if (u.origin !== location.origin) return;
  if (u.pathname === location.pathname && u.hash && !u.search) return;
  e.preventDefault();
  navigate(u.pathname + u.search + u.hash);
});
window.addEventListener('popstate', render);

// ------------------------------------------------------------------ boot
async function boot() {
  try {
    await loadMe();
  } catch (e) {
    // A hiccup on our side (or the network) isn't a sign-in problem: offer to try again.
    if (e.status === 0 || e.status >= 500) {
      main.innerHTML = String(
        html`<div class="page narrow">
          ${empty('The portal couldn’t load', e.message, { art: 'alert', action: html`<button type="button" class="btn primary" data-retry>Try again</button>` })}
        </div>`,
      );
      main.querySelector('[data-retry]')?.addEventListener('click', () => location.reload());
      return;
    }
    main.innerHTML = String(
      html`<div class="page narrow">
        ${empty('We couldn’t sign you in', e.message, { art: 'lock', action: html`<a class="btn primary" href="https://auth.overyondrdev.com/login?return=https%3A%2F%2Frequests.overyondrdev.com%2F">Sign in again</a>` })}
      </div>`,
    );
    return;
  }
  await render();
  startTour();
  // People's Google photos (and directory names) for avatars, in the background once the first screen is up: avatars
  // already drawn get them when they arrive, later ones are drawn with them (the UI kit's yondr-avatar.js).
  globalThis.YondrAvatar.load();
  // Keep counts fresh while the tab is visible.
  setInterval(() => document.visibilityState === 'visible' && refreshCounts(), 60_000);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && refreshCounts());
}
boot();

export { esc };
