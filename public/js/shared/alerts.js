// Which notifications are emailed, and which bell group each belongs to (owner, 19 Dec 2026; README "Emails").
// Pure and shared by the Worker (src/lib/notify.ts, src/lib/email-queue.ts) and the page (Settings → Email and alerts).
//
// The rule, in one place:
//   - 'mention': someone @mentioned you in a comment → emailed (Settings: "When someone mentions me", on by default).
//   - 'act':     you are directly asked to act (an approval request, a question you must answer) → emailed
//                (Settings: "When I'm asked to act", on by default).
//   - 'digest':  an email that is already a summary and that its reader asked for (the final review's daily email) →
//                emailed at once, never batched.
//   - 'bell':    everything else → the in-app bell only, and the optional daily summary email.
// Mention and act emails wait a few minutes (SUMMARY_WINDOW_MINUTES): one or two go out on their own; three or more
// for the same person in that window go as ONE summary email (SUMMARY_THRESHOLD).
// Every kind not listed here is 'bell' (calm by default). The bell always gets everything; muting a group hides its
// plain updates from the bell, never the ones that need you to act.

export const SUMMARY_WINDOW_MINUTES = 10;
export const SUMMARY_THRESHOLD = 3;

export const ALERT_GROUPS = [
  { id: 'asks', label: 'Asks to act', hint: 'Approvals, questions for you and final reviews.', locked: true },
  { id: 'mentions', label: 'Mentions', hint: 'Someone @mentioned you in a comment.', locked: true },
  { id: 'comments', label: 'Comments and answers', hint: 'New comments, answers and internal notes on requests you’re part of.' },
  { id: 'progress', label: 'Progress and decisions', hint: 'Approved, started, delivered, on hold, cancelled and so on.' },
  { id: 'work', label: 'Assignments and following', hint: 'Work assigned, requests queued, and requests you follow.' },
  { id: 'reminders', label: 'Reminders', hint: 'Waiting approvals, due soon, overdue and quiet requests.' },
  { id: 'releases', label: 'Media releases', hint: 'Signed releases uploaded, checked or asked for.' },
  { id: 'account', label: 'Your profile and role', hint: 'Role changes, and manager or vertical suggestions.' },
];

const k = (email, group) => ({ email, group });

/** Every notification kind the portal sends: how it is emailed, and its bell group. */
export const KINDS = {
  // Emailed by themselves.
  mention: k('mention', 'mentions'),
  approval_requested: k('act', 'asks'),
  question: k('act', 'asks'),
  final_review_digest: k('digest', 'asks'),
  // Bell only (and the daily summary, for people who switch it on).
  comment: k('bell', 'comments'),
  answer: k('bell', 'comments'),
  internal: k('bell', 'comments'),
  follow_up: k('bell', 'comments'),
  approved: k('bell', 'progress'),
  approved_first: k('bell', 'progress'),
  final_review: k('bell', 'progress'),
  rejected: k('bell', 'progress'),
  vetoed: k('bell', 'progress'),
  vetoed_info: k('bell', 'progress'),
  started: k('bell', 'progress'),
  estimate_changed: k('bell', 'progress'),
  delivered: k('bell', 'progress'),
  changes_requested: k('bell', 'progress'),
  completed: k('bell', 'progress'),
  on_hold: k('bell', 'progress'),
  resumed: k('bell', 'progress'),
  cancelled: k('bell', 'progress'),
  reopened: k('bell', 'progress'),
  rated: k('bell', 'progress'),
  tasks_complete: k('bell', 'progress'),
  assigned: k('bell', 'work'),
  assigned_info: k('bell', 'work'),
  queued: k('bell', 'work'),
  watching: k('bell', 'work'),
  project_invite: k('bell', 'work'),
  reminder: k('bell', 'reminders'),
  overdue: k('bell', 'reminders'),
  due_soon: k('bell', 'reminders'),
  quiet: k('bell', 'reminders'),
  release_uploaded: k('bell', 'releases'),
  release_changes: k('bell', 'releases'),
  release_verified: k('bell', 'releases'),
  release_form_asked: k('bell', 'releases'),
  role: k('bell', 'account'),
  manager_suggested: k('bell', 'account'),
  manager_approved: k('bell', 'account'),
  manager_declined: k('bell', 'account'),
  vertical_suggested: k('bell', 'account'),
  vertical_approved: k('bell', 'account'),
  vertical_declined: k('bell', 'account'),
};

/** 'mention' | 'act' | 'digest' | 'bell' for a notification kind. Unknown kinds are 'bell'. */
export function emailRule(kind) {
  return KINDS[kind]?.email || 'bell';
}

/** The bell group of a notification kind (unknown kinds: 'progress'). */
export function alertGroup(kind) {
  return KINDS[kind]?.group || 'progress';
}

/** Bell groups a person may turn off. */
export const MUTABLE_GROUPS = ALERT_GROUPS.filter((g) => !g.locked).map((g) => g.id);

/** The kinds in some bell groups (for the bell's filter). */
export function kindsIn(groups) {
  const set = new Set(groups);
  return Object.keys(KINDS).filter((kind) => set.has(KINDS[kind].group));
}

/** A stored alert_mutes value (JSON text or array) → the valid mutable group ids. */
export function parseMutes(v) {
  let list = v;
  if (typeof v === 'string') {
    try {
      list = JSON.parse(v);
    } catch {
      list = [];
    }
  }
  return Array.isArray(list) ? [...new Set(list.filter((g) => MUTABLE_GROUPS.includes(g)))] : [];
}

/** The defaults for a new person: calm. */
export const EMAIL_DEFAULTS = { mentions: true, asks: true, summary: false, summary_hour: 16 };

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Who a comment @mentions, from the people who may be mentioned on that request ([{ email, name }]): "@Full Name",
 * "@first.last@overyondr.com", "@first.last", or "@First" when only one of them has that first name. Case-insensitive;
 * the mention must end at a word boundary. Returns their emails (no duplicates). Pure.
 */
export function findMentions(text, people) {
  const body = String(text || '');
  if (!body.includes('@')) return [];
  const firsts = {};
  for (const p of people) {
    const f = String(p.name || '')
      .trim()
      .split(/\s+/)[0]
      ?.toLowerCase();
    if (f) firsts[f] = (firsts[f] || 0) + 1;
  }
  const out = [];
  for (const p of people) {
    const email = String(p.email || '').toLowerCase();
    if (!email) continue;
    const name = String(p.name || '').trim();
    const first = name.split(/\s+/)[0] || '';
    const forms = [email, email.split('@')[0], name, ...(first && firsts[first.toLowerCase()] === 1 ? [first] : [])].filter(Boolean);
    const re = new RegExp(`(^|[^\\w@])@(${forms.map(escRe).join('|')})(?![\\w-])`, 'i');
    if (re.test(body) && !out.includes(email)) out.push(email);
  }
  return out;
}
