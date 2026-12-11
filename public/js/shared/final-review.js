// Final review (the daily veto). Owner request, 11 Dec 2026: a named person gets one email at the end of each working
// day listing the requests managers approved that day, and can veto any of them before the next working morning. What
// isn't vetoed is approved, as long as the manager approved it. README "Final review".
//
// Pure and shared by the browser and the Worker: the settings' defaults, the window maths in a time zone (DST included:
// every local time is turned into an instant with Intl, never a fixed offset), and the wording of the close time.
//
//   manager approves ─→ in final review (until the window closes) ─→ approved ─→ assignment, Yondr Tasks …
//                              │ └ Approve now (a final reviewer or an owner) ─┘
//                              └ Veto (reason required) → vetoed → requester revises → resubmit → manager approval again
//
// Working days are Monday to Friday (the portal has no holiday calendar; catalog.js businessDaysBetween counts the same).

export const FINAL_REVIEW_DEFAULTS = {
  timezone: 'America/New_York',
  send_hour: 17, // the daily email: 5:00 pm
  close_hour: 9, // the window closes the next working day at 9:00 am
};

// Time zones offered in Settings (Yondr's offices and teams); any valid IANA zone is accepted by the Worker.
export const TIMEZONES = [
  ['America/New_York', 'Eastern (New York)'],
  ['America/Chicago', 'Central (Chicago)'],
  ['America/Denver', 'Mountain (Denver)'],
  ['America/Phoenix', 'Arizona (Phoenix)'],
  ['America/Los_Angeles', 'Pacific (Los Angeles)'],
  ['Pacific/Honolulu', 'Hawaii (Honolulu)'],
  ['Europe/London', 'UK (London)'],
  ['Europe/Dublin', 'Ireland (Dublin)'],
  ['Europe/Paris', 'Central Europe (Paris)'],
  ['Australia/Sydney', 'Australia (Sydney)'],
];

/** Is this an IANA time zone this runtime knows? Pure. */
export function validTimezone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0);
    return true;
  } catch {
    return false;
  }
}

/** "5:00 pm" for an hour 0–23. */
export function hourLabel(h) {
  const n = ((Number(h) % 24) + 24) % 24;
  return `${n % 12 || 12}:00 ${n < 12 ? 'am' : 'pm'}`;
}

/** The local calendar date, hour and minute of an instant in a time zone. */
export function localParts(at, tz) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(new Date(at))
      .map((p) => [p.type, p.value]),
  );
  return { ymd: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) % 24, minute: Number(parts.minute) };
}

/** The instant (Date) of `hour`:00 local time on a local date in a time zone. Handles DST changes. */
export function zonedTime(ymd, hour, tz) {
  const [y, m, d] = ymd.split('-').map(Number);
  const want = Date.UTC(y, m - 1, d, hour);
  // Start from the wall time read as UTC, then correct by the zone's offset at that instant (twice, for DST edges).
  let t = want;
  for (let i = 0; i < 3; i++) {
    const p = localParts(t, tz);
    const [py, pm, pd] = p.ymd.split('-').map(Number);
    const seen = Date.UTC(py, pm - 1, pd, p.hour, p.minute);
    if (seen === want) break;
    t += want - seen;
  }
  return new Date(t);
}

const weekday = (ymd) => new Date(ymd + 'T12:00:00Z').getUTCDay();
/** Monday to Friday. */
export const isWorkingDay = (ymd) => weekday(ymd) !== 0 && weekday(ymd) !== 6;
/** The next working day after a date (YYYY-MM-DD). */
export function nextWorkingDay(ymd) {
  const d = new Date(ymd + 'T12:00:00Z');
  do d.setUTCDate(d.getUTCDate() + 1);
  while (!isWorkingDay(d.toISOString().slice(0, 10)));
  return d.toISOString().slice(0, 10);
}

/** Settings (from processSettings) as the window maths needs them, with the defaults for anything missing. */
export function finalReviewConfig(process = {}) {
  const tz = validTimezone(process.final_review_timezone) ? process.final_review_timezone : FINAL_REVIEW_DEFAULTS.timezone;
  const hour = (v, d) => (Number.isInteger(v) && v >= 0 && v <= 23 ? v : d);
  const reviewers = Array.isArray(process.final_reviewers) ? process.final_reviewers : [];
  return {
    reviewers,
    on: reviewers.length > 0,
    timezone: tz,
    send_hour: hour(process.final_review_send_hour, FINAL_REVIEW_DEFAULTS.send_hour),
    close_hour: hour(process.final_review_close_hour, FINAL_REVIEW_DEFAULTS.close_hour),
  };
}

/**
 * The veto window for a request a manager approves at `at`: the working day whose daily email lists it (`day`, local
 * YYYY-MM-DD; today's if it is a working day and the email hasn't gone yet, otherwise the next working day's) and when
 * the window closes (`closes_at`, ISO): the close hour on the working day after that email.
 */
export function windowFor(at, cfg) {
  const { ymd, hour } = localParts(at, cfg.timezone);
  const day = isWorkingDay(ymd) && hour < cfg.send_hour ? ymd : nextWorkingDay(ymd);
  return { day, closes_at: zonedTime(nextWorkingDay(day), cfg.close_hour, cfg.timezone).toISOString() };
}

/** The local day whose daily email is due at `at` (a working day, at or after the send hour), or null. */
export function digestDayAt(at, cfg) {
  const { ymd, hour } = localParts(at, cfg.timezone);
  return isWorkingDay(ymd) && hour >= cfg.send_hour ? ymd : null;
}

const dayName = (ymd) => new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
const shortDate = (ymd) =>
  new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const zoneAbbr = (at, tz) =>
  new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' })
    .formatToParts(new Date(at))
    .find((p) => p.type === 'timeZoneName')?.value || '';

/** "9:00 am EST, Fri, Dec 12": when a window closes, for the request page. */
export function closesLabel(closesAt, tz) {
  if (!closesAt) return '';
  const p = localParts(closesAt, tz);
  const abbr = zoneAbbr(closesAt, tz);
  return `${hourLabel(p.hour)}${abbr ? ` ${abbr}` : ''}, ${shortDate(p.ymd)}`;
}

/** "9:00 am tomorrow" or "9:00 am Monday": when a window closes, seen from the day of the email. */
export function closesFrom(closesAt, fromYmd, tz) {
  const p = localParts(closesAt, tz);
  const next = new Date(fromYmd + 'T12:00:00Z');
  next.setUTCDate(next.getUTCDate() + 1);
  const when = p.ymd === next.toISOString().slice(0, 10) ? 'tomorrow' : dayName(p.ymd);
  return `${hourLabel(p.hour)} ${when}`;
}
