// Tour progress (handbook 13 "Tours"; public/js/lib/yondr-tour.js is the page side): which version of the portal's tour
// each person has seen, by login (migrations/0015_tour_progress.sql). Only the email key, the tour id, a version and two times.
//   GET  /api/tour?tour=<id>                -> { tour, seen_version, completed_at }   (null = never seen)
//   POST /api/tour { tour, seen_version, done } (CSRF like every change)  -> { ok: true }
// The version only ever goes up. Staging resets empty the table.
const TOUR_ID = /^[a-z][a-z0-9-]{0,39}$/;
const who = (email: string) =>
  String(email || '')
    .trim()
    .toLowerCase();
type Out = { status: number; body: unknown };

export async function tourGet(db: D1Database, email: string, url: URL): Promise<Out> {
  const tour = url.searchParams.get('tour') || '';
  if (!TOUR_ID.test(tour)) return { status: 400, body: { error: 'Unknown tour.' } };
  const row = await db
    .prepare('SELECT seen_version, completed_at FROM tour_progress WHERE email = ? AND tour_id = ?')
    .bind(who(email), tour)
    .first<{ seen_version: number; completed_at: string | null }>();
  return { status: 200, body: { tour, seen_version: row ? row.seen_version : null, completed_at: row ? row.completed_at : null } };
}

export async function tourSave(
  db: D1Database,
  email: string,
  b: { tour?: unknown; seen_version?: unknown; done?: unknown } | null,
): Promise<Out> {
  const tour = String((b && b.tour) || '');
  const v = b && b.seen_version;
  if (!TOUR_ID.test(tour) || typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 10000)
    return { status: 400, body: { error: 'Send { tour, seen_version }.' } };
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO tour_progress (email, tour_id, seen_version, completed_at, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (email, tour_id) DO UPDATE SET seen_version = MAX(seen_version, excluded.seen_version),
    completed_at = COALESCE(excluded.completed_at, completed_at), updated_at = excluded.updated_at`,
    )
    .bind(who(email), tour, v, b && b.done ? now : null, now)
    .run();
  return { status: 200, body: { ok: true } };
}
