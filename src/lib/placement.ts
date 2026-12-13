// A person's vertical and department from what Yondr knows (the rules: public/js/shared/departments.js).
//   - profileRules: the rules in force (setting `profile_rules`, else the defaults).
//   - inferredFor: what the directory, the job title and the reporting line say about one person.
//   - syncPlacements: writes what is inferred into users.vertical / users.department, only where nothing is stored or
//     the stored value came from the directory itself (source 'directory'); never over a value a person, an admin or an
//     import chose. The first run after the Dec 2026 deploy is the one-time backfill; after that the hourly cron keeps
//     directory-filled values in step. Every change is audited ('person_updated', via 'directory') with a summary
//     ('profiles_synced').

import { INSIDE_TEAM, PERSON_VERTICALS, inferAll, rulesOf, type Known, type Rules } from '../../public/js/shared/departments.js';
import { now } from './http';
import { directoryPeople } from './profile';
import { audit } from './users';

export const SYSTEM_ACTOR = 'system@requests.overyondrdev.com';

export async function profileRules(env: Env): Promise<Rules> {
  try {
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'profile_rules'`).first<{ value: string }>();
    return rulesOf(row?.value || null);
  } catch {
    return rulesOf(null);
  }
}

/** Everyone the inference looks at: the portal's people and the directory's, with who manages whom. */
export async function knownPeople(env: Env): Promise<Known[]> {
  const [{ results: users }, dir] = await Promise.all([
    env.DB.prepare(
      `SELECT email, title, manager_email, manager_approved_at, vertical, vertical_source, department, department_source FROM users`,
    ).all<any>(),
    directoryPeople(env),
  ]);
  const byDir = new Map(dir.map((p) => [p.email, p]));
  const out = new Map<string, Known>();
  for (const u of users) {
    const d: any = byDir.get(u.email) || {};
    out.set(u.email, {
      email: u.email,
      // The directory's title and team win where it has them (src/lib/profile.ts), as does an approved manager.
      title: d.title || u.title || '',
      team: d.team || '',
      dir_vertical: d.vertical || '',
      manager: u.manager_approved_at && u.manager_email ? u.manager_email : d.manager || u.manager_email || '',
      vertical: u.vertical,
      vertical_source: u.vertical_source,
      department: u.department,
      department_source: u.department_source,
    });
  }
  for (const d of dir as any[])
    if (!out.has(d.email))
      out.set(d.email, {
        email: d.email,
        title: d.title || '',
        team: d.team || '',
        dir_vertical: d.vertical || '',
        manager: d.manager || '',
      });
  return [...out.values()];
}

export type Inferred = { value: string; via: 'team' | 'title' | 'manager' | 'default'; from?: string };

/** What we'd fill in for one person (only for fields without a decided value). Never throws. */
export async function inferredFor(env: Env, email: string): Promise<{ vertical: Inferred | null; department: Inferred | null }> {
  try {
    const [rules, people] = await Promise.all([profileRules(env), knownPeople(env)]);
    if (!people.some((p) => p.email === email)) people.push({ email });
    const r = inferAll(rules, people);
    return { vertical: r.vertical.get(email) || null, department: r.department.get(email) || null };
  } catch (e) {
    console.warn('inference failed', String((e as Error)?.message || e));
    return { vertical: { value: INSIDE_TEAM, via: 'default' }, department: null };
  }
}

export type SyncResult = {
  people: number;
  changed: number;
  vertical: { filled: number; updated: number; by: Record<string, number> };
  department: { filled: number; updated: number; by: Record<string, number>; unknown: number };
  totals: { vertical: Record<string, number>; department: Record<string, number> };
};

/**
 * Fill in (or keep in step) the values that come from the directory. Only portal users (rows in `users`); never over a
 * decided value. `dryRun` reports what would change without writing.
 */
export async function syncPlacements(
  env: Env,
  actor = SYSTEM_ACTOR,
  { dryRun = false, reason = 'Filled in from the staff directory' } = {},
) {
  const [rules, people] = await Promise.all([profileRules(env), knownPeople(env)]);
  const { results: users } = await env.DB.prepare(
    'SELECT email, vertical, vertical_source, department, department_source FROM users',
  ).all<any>();
  const inf = inferAll(rules, people);
  const res: SyncResult = {
    people: users.length,
    changed: 0,
    vertical: { filled: 0, updated: 0, by: {} },
    department: { filled: 0, updated: 0, by: {}, unknown: 0 },
    totals: { vertical: Object.fromEntries(PERSON_VERTICALS.map((v) => [v, 0])), department: {} },
  };
  const ts = now();
  const writes: { email: string; changes: Record<string, string | null>; stmt: D1PreparedStatement }[] = [];
  for (const u of users) {
    const changes: Record<string, string | null> = {};
    for (const field of ['vertical', 'department'] as const) {
      const stored = u[field];
      const source = u[`${field}_source`];
      const fromDir = !stored || source === 'directory';
      const want = inf[field].get(u.email)?.value || null;
      const final = fromDir ? want || (field === 'department' ? stored : null) : stored;
      if (fromDir && want && want !== stored) {
        changes[field] = want;
        res[field][stored ? 'updated' : 'filled']++;
        res[field].by[want] = (res[field].by[want] || 0) + 1;
      }
      if (field === 'department' && !final) res.department.unknown++;
      if (final) {
        const t = res.totals[field];
        t[final] = (t[final] || 0) + 1;
      }
    }
    if (!Object.keys(changes).length) continue;
    const sets = Object.keys(changes).map((f) => `${f} = ?, ${f}_source = 'directory'`);
    writes.push({
      email: u.email,
      changes,
      stmt: env.DB.prepare(`UPDATE users SET ${sets.join(', ')}, updated_at = ? WHERE email = ?`).bind(
        ...Object.values(changes),
        ts,
        u.email,
      ),
    });
  }
  res.changed = writes.length;
  if (dryRun || !writes.length) return res;
  for (let i = 0; i < writes.length; i += 50) await env.DB.batch(writes.slice(i, i + 50).map((w) => w.stmt));
  for (const w of writes) await audit(env, actor, 'person_updated', w.email, { ...w.changes, via: 'directory', reason });
  await audit(env, actor, 'profiles_synced', null, {
    reason,
    changed: res.changed,
    vertical: res.vertical,
    department: res.department,
    totals: res.totals,
  });
  return res;
}
