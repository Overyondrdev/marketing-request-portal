// A requester's profile: who they are and where they work, so every request says who asked and from where.
//
// Source of truth, field by field: the company people directory (the Yondr Team Contact List, synced by yondr-auth into
// the read-only KV `DIRECTORY`; handbook 05) wins whenever it has a value. Anything it doesn't have yet the person
// fills in or corrects on their profile (users.title, department, region, manager_email; migration 0006).
// Vertical and department (owner, 13 Dec 2026; public/js/shared/departments.js, src/lib/placement.ts): the vertical is
// worked out automatically and is not the person's choice (they can suggest a correction; admins set it); the
// department is their selection, pre-filled from what we know. Otherwise nothing is invented: a field nobody has filled
// in stays empty and the person is asked once.
// Staging has no real directory: it uses the fictional TEST_DIRECTORY (src/lib/test-people.js).

import { REGION_DEPARTMENTS } from '../../public/js/shared/catalog.js';
import { decided } from '../../public/js/shared/departments.js';
import { inferredFor } from './placement';
import { isStaging } from './staging';
import { TEST_DIRECTORY, TEST_PEOPLE } from './test-people.js';
import type { Me } from './users';

type DirPerson = { name?: string; title?: string; team?: string; manager?: string; vertical?: string; region?: string; active?: boolean };
let cache: { at: number; people: Map<string, DirPerson> } | null = null;
let listCache: { at: number; people: (DirPerson & { email: string })[] } | null = null;

/** The directory's record for a person, or null (no directory here, a read failure, or not in it). Never throws. */
export async function directoryPerson(env: Env, email: string): Promise<DirPerson | null> {
  if (isStaging(env)) return TEST_DIRECTORY[email as keyof typeof TEST_DIRECTORY] || null;
  const kv = (env as any).DIRECTORY as KVNamespace | undefined;
  if (!kv) return null;
  try {
    if (!cache || Date.now() - cache.at > 5 * 60_000) {
      const d = await kv.get<{ people: (DirPerson & { email: string })[] }>('directory:v1', 'json');
      cache = { at: Date.now(), people: new Map((d?.people || []).map((p) => [p.email, p])) };
    }
    const p = cache.people.get(email);
    return p && p.active !== false ? p : null;
  } catch (e) {
    console.warn('directory read failed; using the profile', String((e as Error)?.message || e));
    return null;
  }
}

/** Everyone active in the directory, for matching names (Import reporting lines). Never throws. */
export async function directoryPeople(env: Env): Promise<(DirPerson & { email: string })[]> {
  if (isStaging(env)) {
    // Staging's fictional directory, named from the fictional people.
    const names = Object.fromEntries(Object.values(TEST_PEOPLE).map((p) => [p.email, p.name]));
    return Object.entries(TEST_DIRECTORY).map(([email, p]) => ({ email, name: names[email], ...(p as DirPerson) }));
  }
  const kv = (env as any).DIRECTORY as KVNamespace | undefined;
  if (!kv) return [];
  try {
    // Read at most every 5 minutes per isolate (the vertical/department inference reads it on every profile).
    if (!listCache || Date.now() - listCache.at > 5 * 60_000) {
      const d = await kv.get<{ people: (DirPerson & { email: string })[] }>('directory:v1', 'json');
      listCache = { at: Date.now(), people: (d?.people || []).filter((p) => p && p.email && p.active !== false) };
    }
    return listCache.people;
  } catch (e) {
    console.warn('directory read failed', String((e as Error)?.message || e));
    return [];
  }
}

/**
 * People's Google profile photos ({ email: url }) for emails (the final review's daily email): yondr-auth keeps them in
 * the same read-only KV (`directory:photos`, `{ email: { url } }`). Only Google's photo host. Staging has none (the
 * fictional people show their initials). Never throws: photos are a nicety.
 */
export async function directoryPhotos(env: Env, emails: string[]): Promise<Record<string, string>> {
  if (isStaging(env)) return {};
  const kv = (env as any).DIRECTORY as KVNamespace | undefined;
  if (!kv || !emails.length) return {};
  try {
    const all = (await kv.get<Record<string, { url?: string }>>('directory:photos', 'json')) || {};
    const out: Record<string, string> = {};
    for (const e of emails) {
      const url = all[e]?.url || '';
      if (/^https:\/\/lh3\.googleusercontent\.com\//.test(url)) out[e] = url;
    }
    return out;
  } catch (e) {
    console.warn('photos read failed', String((e as Error)?.message || e));
    return {};
  }
}

// Where a value comes from: the directory (or worked out from it), the person, an admin ('approved' for a manager, 'admin'
// otherwise), or an imported org chart.
export type ProfileField = { value: string; source: 'directory' | 'you' | 'approved' | 'admin' | 'import' | ''; via?: string };
export type ManagerSuggestion = { id: number; suggested_manager: string; note: string | null; created_at: string };
export type VerticalSuggestion = { id: number; suggested_vertical: string; note: string | null; created_at: string };
export type Profile = {
  name: ProfileField;
  email: string;
  title: ProfileField;
  vertical: ProfileField; // automatic (src/lib/placement.ts): Education, Entertainment, Commercial, Special Events or Inside Team
  department: ProfileField; // the person's selection (DEPARTMENTS), pre-filled from what we know
  region: ProfileField;
  territory: string; // the states or area within the region (an admin sets it; the directory has none)
  manager_email: ProfileField;
  needs_region: boolean;
  missing: string[];
  confirmed_at: string | null;
  needs_confirm: boolean;
  manager_suggestion: ManagerSuggestion | null; // a pending suggestion of a different manager (an admin decides)
  vertical_suggestion: VerticalSuggestion | null; // a pending correction of their vertical (an admin decides)
};

const pick = (dir: string | undefined, mine: string | null | undefined): ProfileField =>
  dir ? { value: dir, source: 'directory' } : mine ? { value: mine, source: 'you' } : { value: '', source: '' };

/** A stored vertical/department a person, an admin or an import chose, as a field; null when it should be worked out. */
const stored = (
  value: string | null | undefined,
  source: string | null | undefined,
  legacy: 'you' | 'admin' | 'import',
): ProfileField | null =>
  decided(value, source)
    ? { value: value as string, source: (['you', 'admin', 'import'].includes(source || '') ? source : legacy) as any }
    : null;

/** The person's profile: the directory's values where it has them, their own otherwise; vertical and department as above. */
export async function profileOf(env: Env, me: Me): Promise<Profile> {
  const d = (await directoryPerson(env, me.email)) || {};
  let vertical = stored(me.vertical, me.vertical_source, 'import');
  let department = stored(me.department, me.department_source, 'you');
  if (!vertical || !department) {
    const inf = await inferredFor(env, me.email);
    if (!vertical) vertical = { value: inf.vertical?.value || 'Inside Team', source: 'directory', via: inf.vertical?.via || 'default' };
    if (!department)
      department = inf.department
        ? { value: inf.department.value, source: 'directory', via: inf.department.via }
        : me.department
          ? { value: me.department, source: 'directory' }
          : { value: '', source: '' };
  }
  const p = {
    name: pick(d.name, me.name),
    email: me.email,
    title: pick(d.title, me.title),
    vertical,
    department,
    region: pick(d.region, me.region),
    territory: me.territory || '',
    // A manager change a portal admin approved (manager_suggestions) wins over the directory.
    manager_email:
      me.manager_approved_at && me.manager_email ? { value: me.manager_email, source: 'approved' } : pick(d.manager, me.manager_email),
  } as Profile;
  p.needs_region = REGION_DEPARTMENTS.includes(p.department.value);
  p.missing = [
    !p.title.value && 'title',
    !p.department.value && 'department',
    p.needs_region && !p.region.value && 'region',
    !p.manager_email.value && 'manager_email',
  ].filter(Boolean) as string[];
  p.confirmed_at = me.profile_confirmed_at;
  p.needs_confirm = !me.profile_confirmed_at;
  [p.manager_suggestion, p.vertical_suggestion] = await Promise.all([pendingSuggestion(env, me.email), pendingVertical(env, me.email)]);
  return p;
}

/** The person's pending vertical correction, if any. Never throws. */
export async function pendingVertical(env: Env, email: string): Promise<VerticalSuggestion | null> {
  try {
    return (
      (await env.DB.prepare(
        `SELECT id, suggested_vertical, note, created_at FROM vertical_suggestions WHERE email = ? AND status = 'pending'
         ORDER BY id DESC LIMIT 1`,
      )
        .bind(email)
        .first<VerticalSuggestion>()) || null
    );
  } catch (e) {
    console.warn('vertical suggestion read failed', String((e as Error)?.message || e));
    return null;
  }
}

/** The person's pending manager suggestion, if any. Never throws (the profile still loads without it). */
export async function pendingSuggestion(env: Env, email: string): Promise<ManagerSuggestion | null> {
  try {
    return (
      (await env.DB.prepare(
        `SELECT id, suggested_manager, note, created_at FROM manager_suggestions WHERE email = ? AND status = 'pending'
         ORDER BY id DESC LIMIT 1`,
      )
        .bind(email)
        .first<ManagerSuggestion>()) || null
    );
  } catch (e) {
    console.warn('manager suggestion read failed', String((e as Error)?.message || e));
    return null;
  }
}

/** What a request keeps about who asked, as it was when they submitted it. */
export function snapshotOf(p: Profile) {
  return {
    requester_name: p.name.value || null,
    requester_title: p.title.value || null,
    requester_vertical: p.vertical.value || null,
    requester_department: p.department.value || null,
    requester_region: p.needs_region ? p.region.value || null : null,
    requester_manager: p.manager_email.value || null,
  };
}
