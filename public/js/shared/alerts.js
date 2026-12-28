import { isWorkingDay, localParts, zonedTime } from './final-review.js';

// Which notifications are emailed, and which bell group each belongs to. Pure and shared by the Worker
// (src/lib/notify.ts, src/lib/email-queue.ts, src/cron.ts) and the page (Settings → Email settings).
//
// The platform's email rule (owner, 20 Dec 2026; handbook 06 "Emails to people: one rule for every portal"; README
// "Emails"): an email has to need the person.
//   - 'act':     you are asked to act (approve, answer a question put to you, review delivered work, make the changes
//                asked for, check or upload a media release, the final review's daily email) → emailed right away.
//                Can't be switched off (work would stall); shown locked in Settings with that reason.
//   - 'mention': someone @mentioned you in a comment → emailed after MENTION_DELAY_MINUTES; BUNDLE_THRESHOLD or more
//                waiting become one email listing them. Can be switched off (on by default). At most
//                MENTION_DAILY_CAP mention emails a day; the rest wait for the daily summary (and stay in the bell).
//   - 'bell':    everything else → the in-app bell only, plus the optional daily summary (off by default).
// Limits for every email: never about your own action; at most one email per item per person per ITEM_GAP_MINUTES
// (later updates wait for the next email); reminders only for asks, at most two (REMINDER_DAYS), then one bell note to
// whoever asked; reminders and summaries only in WORK_HOURS. Every kind not listed here is 'bell' (calm by default).
// The bell always gets everything; muting a group hides its plain updates from the bell, never the ones that need you.

export const MENTION_DELAY_MINUTES = 10;
export const BUNDLE_THRESHOLD = 3;
export const ITEM_GAP_MINUTES = 60;
export const MENTION_DAILY_CAP = 10;
/** Reminders for an ask still waiting: after 2 working days, then after 5. The next working day: one bell note to the asker. */
export const REMINDER_DAYS = [2, 5];
export const OVERDUE_DAY = 6;
/** Reminders and daily summaries go out on working days, 8:00–18:00 Eastern, only. */
export const WORK_HOURS = { start: 8, end: 18, tz: 'America/New_York' };
// Older names (PR #39), kept for anything still importing them.
export const SUMMARY_WINDOW_MINUTES = MENTION_DELAY_MINUTES;
export const SUMMARY_THRESHOLD = BUNDLE_THRESHOLD;

export const ALERT_GROUPS = [
  {
    id: 'asks',
    label: 'Asks to act',
    hint: 'Approvals, questions for you, work to review, changes asked of you, media releases and final reviews.',
    locked: true,
  },
  { id: 'mentions', label: 'Mentions', hint: 'Someone @mentioned you in a comment.', locked: true },
  { id: 'comments', label: 'Comments and answers', hint: 'New comments, answers and internal notes on requests you’re part of.' },
  { id: 'progress', label: 'Progress and decisions', hint: 'Approved, started, delivered, on hold, cancelled and so on.' },
  { id: 'work', label: 'Assignments and following', hint: 'Work assigned, requests queued, and requests you follow.' },
  { id: 'reminders', label: 'Reminders', hint: 'Due soon, overdue, past your estimate, quiet requests and asks still waiting.' },
  { id: 'releases', label: 'Media releases', hint: 'Signed releases verified.' },
  { id: 'account', label: 'Your profile and role', hint: 'Role changes, and manager or vertical suggestions.' },
];

const k = (email, group, why) => ({ email, group, why });

/**
 * Every notification kind the portal sends: how it is emailed, its bell group, and (for emailed kinds) why the person
 * gets it, finishing "You're getting this because …" ({actor} is who acted).
 */
export const KINDS = {
  // Asked to act: emailed right away, can't be switched off.
  approval_requested: k('act', 'asks', '{actor} asked you to approve it'),
  question: k('act', 'asks', '{actor} asked you a question about it'),
  delivered: k('act', 'asks', '{actor} delivered your request and asked you to review it'),
  changes_requested: k('act', 'asks', '{actor} asked for changes, and the work is with you'),
  release_uploaded: k('act', 'asks', 'a signed media release needs checking before work starts, and you check them'),
  release_changes: k('act', 'asks', '{actor} asked you to upload a different signed media release'),
  release_form_asked: k('act', 'asks', '{actor} asked you, the Operations contact, for the media release form'),
  ask_reminder: k('act', 'asks', 'you were asked to act on it and it is still waiting'),
  final_review_digest: k('act', 'asks', 'you are a final reviewer for marketing requests'),
  plan_tight: k('act', 'asks', 'the team can’t make a requested date on work you own or lead'),
  // Mentioned: emailed after a short wait, can be switched off.
  mention: k('mention', 'mentions', '{actor} mentioned you'),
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
  delivered_info: k('bell', 'progress'),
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
  ask_overdue: k('bell', 'reminders'),
  overdue: k('bell', 'reminders'),
  due_soon: k('bell', 'reminders'),
  quiet: k('bell', 'reminders'),
  release_verified: k('bell', 'releases'),
  role: k('bell', 'account'),
  manager_suggested: k('bell', 'account'),
  manager_approved: k('bell', 'account'),
  manager_declined: k('bell', 'account'),
  vertical_suggested: k('bell', 'account'),
  vertical_approved: k('bell', 'account'),
  vertical_declined: k('bell', 'account'),
};

/** "You're getting this because …" for an emailed kind ({actor} → the name of who acted). */
export function whyLine(kind, actorName) {
  const why = KINDS[kind]?.why || 'you are part of this request';
  const who = actorName || 'Someone';
  const s = why.replace('{actor}', who);
  return `You’re getting this because ${s}.`;
}

/** Is it a working day, 8:00–18:00 Eastern, at this instant? (Reminders and daily summaries only go out then.) */
export function inWorkHours(at) {
  const { ymd, hour } = localParts(at, WORK_HOURS.tz);
  return isWorkingDay(ymd) && hour >= WORK_HOURS.start && hour < WORK_HOURS.end;
}

/** The Eastern calendar day of an instant (the day the mention cap counts). */
export const workDay = (at) => localParts(at, WORK_HOURS.tz).ymd;

// ------------------------------------------------------------------ each person's choices
// Settings → Email settings (owner, 20 Dec 2026: "give them options in their profile for how they want to receive emails
// and how frequently so that it's not a one size fits all"; handbook 06 "Email settings: each person chooses").

/** Asked to act: never off. 'now' = right away; 'twice' = together at 9:00 and 14:00 Eastern on working days. */
export const ASKS_MODES = [
  { id: 'now', label: 'Email right away', hint: 'Each ask as it happens.' },
  { id: 'twice', label: 'Email twice a day', hint: 'Together at 9:00 am and 2:00 pm Eastern, on working days.' },
];
/** Mentioned. */
export const MENTIONS_MODES = [
  { id: 'now', label: 'Email right away', hint: 'After 10 minutes; three or more come as one email.' },
  { id: 'hourly', label: 'Hourly roundup', hint: 'At most one email an hour, listing the mentions since the last.' },
  { id: 'daily', label: 'Daily roundup', hint: 'One email a day at your time.' },
  { id: 'weekly', label: 'Weekly roundup', hint: 'One email a week on your day and time.' },
  { id: 'off', label: 'Off (bell only)', hint: 'No emails; mentions stay in the bell.' },
];
/** Everything else. */
export const OTHER_MODES = [
  { id: 'off', label: 'Off (bell only)', hint: 'Status changes, comments and the rest stay in the bell.' },
  { id: 'daily', label: 'Daily roundup', hint: 'One email a day listing what you haven’t seen in the bell.' },
  { id: 'weekly', label: 'Weekly roundup', hint: 'One email a week listing what you haven’t seen in the bell.' },
];
export const ASKS_SLOTS = [9, 14];
/** Hours a person can pick for a roundup (Eastern): 8:00–18:00. */
export const ROUNDUP_HOURS = Array.from({ length: WORK_HOURS.end - WORK_HOURS.start + 1 }, (_, i) => WORK_HOURS.start + i);
export const SUMMARY_HOURS = ROUNDUP_HOURS; // older name
export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** The defaults: the rule (asks right away, mentions right away, everything else bell only; roundups Monday/daily 9:00). */
export const EMAIL_DEFAULTS = {
  asks_mode: 'now',
  mentions_mode: 'now',
  other_mode: 'off',
  roundup_hour: 9,
  roundup_day: 1,
  roundup_workdays: true,
};

/**
 * A users row → the person's choices. Choices saved before these columns existed map over: mentions switched off →
 * 'off'; the daily summary on at hour H → everything else 'daily' at H (clamped into 8–18, else 9). Pure.
 */
export function emailChoices(row) {
  const pick = (v, modes, fallback) => (modes.some((m) => m.id === v) ? v : fallback);
  const legacySummary = !!row?.email_summary && row?.email_updates !== 0;
  const legacyHour = Number(row?.email_summary_hour);
  const hour = Number(row?.roundup_hour ?? (legacySummary && ROUNDUP_HOURS.includes(legacyHour) ? legacyHour : NaN));
  const day = row?.roundup_day == null ? NaN : Number(row.roundup_day);
  return {
    asks_mode: pick(row?.email_asks_mode, ASKS_MODES, 'now'),
    mentions_mode: pick(row?.email_mentions_mode, MENTIONS_MODES, row?.email_mentions === 0 ? 'off' : 'now'),
    other_mode: row?.email_updates === 0 ? 'off' : pick(row?.email_other_mode, OTHER_MODES, legacySummary ? 'daily' : 'off'),
    roundup_hour: ROUNDUP_HOURS.includes(hour) ? hour : EMAIL_DEFAULTS.roundup_hour,
    roundup_day: Number.isInteger(day) && day >= 0 && day <= 6 ? day : EMAIL_DEFAULTS.roundup_day,
    roundup_workdays: row?.roundup_workdays === 0 ? false : true,
  };
}

/** The next "twice a day" slot for asks at or after `at`: 9:00 or 14:00 Eastern on a working day. Returns a Date. */
export function nextAsksSlot(at) {
  const t = new Date(at).getTime();
  let { ymd } = localParts(t, WORK_HOURS.tz);
  for (let i = 0; i < 10; i++) {
    if (isWorkingDay(ymd))
      for (const h of ASKS_SLOTS) {
        const slot = zonedTime(ymd, h, WORK_HOURS.tz).getTime();
        if (slot >= t) return new Date(slot);
      }
    const d = new Date(ymd + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + 1);
    ymd = d.toISOString().slice(0, 10);
  }
  return new Date(t);
}

/**
 * Is a daily or weekly roundup due at `at` (Eastern), given when the last one went? Due once its hour has come on a day
 * it may go (weekly: the chosen weekday; "only on working days": not at the weekend), and none went that day. Pure.
 */
export function roundupDue(at, mode, choices, lastSent) {
  if (mode !== 'daily' && mode !== 'weekly') return false;
  const { ymd, hour } = localParts(at, WORK_HOURS.tz);
  if (hour < choices.roundup_hour) return false;
  if (choices.roundup_workdays && !isWorkingDay(ymd)) return false;
  if (mode === 'weekly' && new Date(ymd + 'T12:00:00Z').getUTCDay() !== choices.roundup_day) return false;
  return !(lastSent && localParts(lastSent, WORK_HOURS.tz).ymd === ymd);
}

/** What a one-click unsubscribe can turn off: mentions, everything else ('summary'), or a roundup email (both). */
export const OPTIONAL_EMAILS = ['mentions', 'summary', 'roundup'];

/** 'mention' | 'act' | 'bell' for a notification kind. Unknown kinds are 'bell'. */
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
