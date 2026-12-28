// Workload-aware timelines (owner, 28 Dec 2026: "the system needs to understand the workload so that dates are
// established according to resources"). Pure functions, shared by the brief (the earliest date while you write it), the
// Worker (the plan made when a request is approved) and the tests.
//
// The model, deliberately simple and explainable:
//   - Each marketer has `dailyHours` of making time per working day (Process → team_daily_hours, default 6).
//   - Work they already have is the planned steps of open requests (request_steps), spread evenly over each step's days.
//   - A request's steps run one after another. A step takes at least its usual `days`, and as long as it needs to fit
//     its `hours` into the person's free time (half a working day at a time). Requester and outside steps take their
//     usual days and nobody's hours.
//   - Each team's steps on one request go to one person: the member with the most free time over the next two weeks
//     (ties: alphabetical, so the same inputs always give the same plan). The owning team's person is the owner unless
//     a default owner or an assignee is already set.
import { SPECIALTIES, DEFAULT_DAILY_HOURS, TEAMS } from './flows.js';
import { isWorkingDay } from './holidays.js';

const DAY = 86400000;
const iso = (d) => d.toISOString().slice(0, 10);
const parseDay = (s) => new Date(`${s}T00:00:00Z`);
// Not a working day: weekends, US federal holidays and Christmas to New Year (holidays.js).
const weekend = (d) => !isWorkingDay(iso(d));

/** The next working day on or after `s` (YYYY-MM-DD). */
export function workingDayFrom(s) {
  let d = parseDay(s);
  while (weekend(d)) d = new Date(d.getTime() + DAY);
  return iso(d);
}
/** `n` working days after `s` (n ≥ 0; 0 = the next working day on or after `s`). */
export function addWorkingDays(s, n) {
  let d = parseDay(workingDayFrom(s));
  for (let i = 0; i < n;) {
    d = new Date(d.getTime() + DAY);
    if (!weekend(d)) i++;
  }
  return iso(d);
}
/** Working days from a to b, counting both (0 when b is before a). */
export function workingDaysBetween(a, b) {
  let n = 0;
  for (let d = parseDay(a); d <= parseDay(b); d = new Date(d.getTime() + DAY)) if (!weekend(d)) n++;
  return n;
}

/** Booked hours per person per day from planned steps [{ assignee_email, start_date, due_date, hours }]. */
export function loadFrom(rows) {
  /** @type {Map<string, Map<string, number>>} */
  const load = new Map();
  for (const r of rows || []) {
    if (!r.assignee_email || !r.hours || !r.start_date || !r.due_date) continue;
    const days = [];
    for (let d = parseDay(r.start_date); d <= parseDay(r.due_date); d = new Date(d.getTime() + DAY)) if (!weekend(d)) days.push(iso(d));
    if (!days.length) continue;
    const per = r.hours / days.length;
    const m = load.get(r.assignee_email) || new Map();
    for (const day of days) m.set(day, (m.get(day) || 0) + per);
    load.set(r.assignee_email, m);
  }
  return load;
}

const booked = (load, email, day) => load.get(email)?.get(day) || 0;
const book = (load, email, day, h) => {
  const m = load.get(email) || new Map();
  m.set(day, (m.get(day) || 0) + h);
  load.set(email, m);
};

/** Free hours a person has over the `n` working days from `start`. */
export function freeHours(load, email, start, dailyHours, n = 10) {
  let free = 0;
  for (let i = 0; i < n; i++) free += Math.max(0, dailyHours - booked(load, email, addWorkingDays(start, i)));
  return free;
}

/** The team member with the most free time (alphabetical on a tie), or null for a team with nobody named. */
export function pickPerson(members, load, start, dailyHours) {
  let best = null;
  let bestFree = -1;
  for (const e of [...members].sort()) {
    const f = freeHours(load, e, start, dailyHours);
    if (f > bestFree) [best, bestFree] = [e, f];
  }
  return best;
}

/**
 * Plan a request: who does each step and when.
 *   steps       the request's steps (flows.js stepsFor)
 *   start       YYYY-MM-DD, the day the plan starts (approval day; work starts the next working day)
 *   teams       { P: [emails], G: [...], B: [...] }
 *   load        loadFrom(other open requests' steps); not changed (the plan books into a copy)
 *   owner       the request's owner if already known (default owner or assignee), else null
 *   ownerTeam   the type's owning team (flows.js FLOWS[type].owner)
 * Answers { owner, steps: [{ ...step, assignee, start, due }], end } with `end` the last step's due date before
 * delivery (null when there are no steps), `owner` the owner chosen (may be null when nobody is named anywhere).
 */
/**
 * @param {{ steps: any[], start: string, teams?: Record<string, string[]>, load?: Map<string, Map<string, number>>,
 *   owner?: string | null, ownerTeam?: string | null, dailyHours?: number }} o
 * @returns {{ owner: string | null, steps: any[], end: string | null }}
 */
export function plan(o) {
  const { steps, start, teams = {}, load = new Map(), ownerTeam = null, dailyHours = DEFAULT_DAILY_HOURS } = o;
  /** @type {string | null} */
  let owner = o.owner || null;
  const work = new Map([...load].map(([e, m]) => [e, new Map(m)]));
  // Work starts the next working day; approved on a closed day (a weekend, a holiday), the first working day after it.
  const first = isWorkingDay(start) ? addWorkingDays(start, 1) : workingDayFrom(start);
  const who = {};
  for (const k of SPECIALTIES) who[k] = pickPerson(teams[k] || [], work, first, dailyHours);
  if (ownerTeam && SPECIALTIES.includes(ownerTeam)) {
    if (owner) who[ownerTeam] = owner;
    else owner = who[ownerTeam];
  }
  const half = dailyHours / 2;
  // The cursor counts half working days from the first working day after `start`.
  const dayOf = (slot) => addWorkingDays(first, Math.floor(slot / 2));
  let cursor = 0;
  let end = null;
  const out = [];
  for (const s of steps) {
    const isMarketing = TEAMS[s.team]?.marketing;
    const assignee = s.team === 'L' ? owner : isMarketing ? who[s.team] || owner : null;
    if (s.after) {
      out.push({ ...s, assignee, start: null, due: null });
      continue;
    }
    const minSlots = Math.round((s.days || 0) * 2);
    let remaining = isMarketing && assignee ? s.hours || 0 : 0;
    let used = 0;
    let firstWork = null;
    let slot = cursor;
    // Same-day steps (0 days, no hours) are due when the step before them finishes.
    if (minSlots === 0 && remaining === 0) {
      const day = dayOf(Math.max(0, cursor - 1));
      out.push({ ...s, assignee, start: day, due: day });
      end = day;
      continue;
    }
    for (let guard = 0; guard < 2000 && (used < minSlots || remaining > 1e-9); guard++, slot++, used++) {
      if (remaining > 1e-9) {
        const day = dayOf(slot);
        const room = Math.max(0, Math.min(half, dailyHours - booked(work, assignee, day)));
        const take = Math.min(room, remaining);
        if (take > 0) {
          book(work, assignee, day, take);
          remaining -= take;
          if (!firstWork) firstWork = day;
        }
      }
    }
    const due = dayOf(slot - 1);
    out.push({ ...s, assignee, start: firstWork || dayOf(cursor), due });
    cursor = slot;
    end = due;
  }
  return { owner, steps: out, end };
}

/** The teams from the process settings: { P: [...], G: [...], B: [...] } and the leads { P: email, ... }. */
export function teamsFrom(process = {}) {
  const teams = {};
  const leads = {};
  for (const k of SPECIALTIES) {
    teams[k] = Array.isArray(process[`team_members_${k}`]) ? process[`team_members_${k}`] : [];
    leads[k] = (process.team_leads || {})[TEAMS[k].name] || null;
  }
  return { teams, leads, dailyHours: Number(process.team_daily_hours) || DEFAULT_DAILY_HOURS };
}
