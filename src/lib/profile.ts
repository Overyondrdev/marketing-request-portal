// A requester's profile: who they are and where they work, so every request says who asked and from where.
//
// Source of truth, field by field: the company people directory (the Yondr Team Contact List, synced by yondr-auth into
// the read-only KV `DIRECTORY`; handbook 05) wins whenever it has a value. Anything it doesn't have yet the person
// fills in or corrects on their profile (users.title, department, vertical, region, manager_email; migration 0006).
// Values are never invented: a field nobody has filled in stays empty and the person is asked once.
// Staging has no real directory: it uses the fictional TEST_DIRECTORY (src/lib/test-people.js).

import { REGION_DEPARTMENTS, VERTICALS, DEPARTMENTS } from '../../public/js/shared/catalog.js';
import { isStaging } from './staging';
import { TEST_DIRECTORY } from './test-people.js';
import type { Me } from './users';

type DirPerson = { name?: string; title?: string; team?: string; manager?: string; vertical?: string; region?: string; active?: boolean };
let cache: { at: number; people: Map<string, DirPerson> } | null = null;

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

export type ProfileField = { value: string; source: 'directory' | 'you' | '' };
export type Profile = {
  name: ProfileField;
  email: string;
  title: ProfileField;
  vertical: ProfileField;
  department: ProfileField;
  region: ProfileField;
  manager_email: ProfileField;
  needs_region: boolean;
  missing: string[];
  confirmed_at: string | null;
  needs_confirm: boolean;
};

const pick = (dir: string | undefined, mine: string | null | undefined): ProfileField =>
  dir ? { value: dir, source: 'directory' } : mine ? { value: mine, source: 'you' } : { value: '', source: '' };

/** The person's profile: the directory's values where it has them, their own otherwise. */
export async function profileOf(env: Env, me: Me): Promise<Profile> {
  const d = (await directoryPerson(env, me.email)) || {};
  // The directory's vertical counts only when it is one of Yondr's verticals; a department only when the portal knows it.
  const dirVertical = d.vertical && VERTICALS.find((v) => v.toLowerCase() === d.vertical!.toLowerCase());
  const dirDept = d.team && DEPARTMENTS.find((x) => x.toLowerCase() === d.team!.toLowerCase());
  const p = {
    name: pick(d.name, me.name),
    email: me.email,
    title: pick(d.title, me.title),
    vertical: pick(dirVertical || undefined, me.vertical),
    department: pick(dirDept || d.team || undefined, me.department),
    region: pick(d.region, me.region),
    manager_email: pick(d.manager, me.manager_email),
  } as Profile;
  p.needs_region = REGION_DEPARTMENTS.includes(p.department.value);
  p.missing = [
    !p.title.value && 'title',
    !p.vertical.value && !p.department.value && 'vertical',
    p.needs_region && !p.region.value && 'region',
    !p.manager_email.value && 'manager_email',
  ].filter(Boolean) as string[];
  p.confirmed_at = me.profile_confirmed_at;
  p.needs_confirm = !me.profile_confirmed_at;
  return p;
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
