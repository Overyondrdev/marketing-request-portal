// Media releases on a request (README "Media releases"): which requests need them (catalog.js MEDIA_RELEASE_RULES), the
// state the request is in (workflow.js RELEASE_STATES), and what each viewer may see. The endpoints are in
// src/api/releases.ts; the gate on starting and delivering work is workflow.js can() (releaseBlocks).

import { TYPE_BY_ID, mediaReleaseNeeded } from '../../public/js/shared/catalog.js';
import {
  RELEASE_STATES,
  canCheckReleases,
  canEditReleases,
  canSeeReleases,
  releaseBlocks,
  releaseLegacy,
  releaseStateOf,
} from '../../public/js/shared/workflow.js';
import { now, parse } from './http';
import type { Req } from './requests';
import type { Me } from './users';
import { quietly } from './resilience';
import { releaseTasksHold } from './tasks';

export type ReleaseRow = Req & {
  release_state: string | null;
  release_required: number | null;
  release_templates: string | null;
  release_confirmed_at: string | null;
  release_confirmed_by: string | null;
  release_none: number | null;
  release_none_reason: string | null;
  release_review: string | null;
  release_review_by: string | null;
  release_review_at: string | null;
  release_review_note: string | null;
};

export const releaseCount = async (env: Env, requestId: number) =>
  (
    await env.DB.prepare('SELECT COUNT(*) AS n FROM media_releases WHERE request_id = ? AND deleted_at IS NULL')
      .bind(requestId)
      .first<{ n: number }>()
  )?.n || 0;

/** Is a release needed for this request's brief now? */
export function neededFor(r: Pick<Req, 'type_id' | 'brief'>) {
  return mediaReleaseNeeded(TYPE_BY_ID[r.type_id], parse(r.brief, {}));
}

/**
 * Work out the request's release state from its brief, files, confirmation and check, and store it if it changed.
 * `required`: set release_required (at submit). Otherwise it follows the brief for requests submitted under the rule,
 * and stays NULL for older ones (never blocking). When the request stops waiting, a held Yondr Tasks project is created.
 */
export async function refreshRelease(env: Env, requestId: number, opts: { required?: boolean } = {}) {
  const r = await env.DB.prepare('SELECT * FROM requests WHERE id = ?').bind(requestId).first<ReleaseRow>();
  if (!r) return null;
  const need = neededFor(r);
  const files = await releaseCount(env, r.id);
  const state = releaseStateOf({
    needed: need.needed,
    none: !!r.release_none,
    files,
    confirmed: !!r.release_confirmed_at,
    review: r.release_review,
  });
  let required = r.release_required;
  if (opts.required || required !== null) required = need.needed ? 1 : 0;
  if (state !== r.release_state || required !== r.release_required)
    await env.DB.prepare('UPDATE requests SET release_state = ?, release_required = ? WHERE id = ?').bind(state, required, r.id).run();
  const after = { ...r, release_state: state, release_required: required };
  if (!releaseBlocks(after)) await quietly('tasks hold', () => releaseTasksHold(env, r.id));
  return after;
}

/** Clear the check after the releases change (a new file, a removed one, "no people" switched): it needs a new look. */
export async function clearReview(env: Env, requestId: number) {
  await env.DB.prepare(
    'UPDATE requests SET release_review = NULL, release_review_by = NULL, release_review_at = NULL, release_review_note = NULL WHERE id = ?',
  )
    .bind(requestId)
    .run();
}

/** Who opened, downloaded, added, removed or checked a release. Never fails the action it records. */
export async function logAccess(env: Env, email: string, action: string, requestId: number, releaseId: string | null = null) {
  await quietly('release access', () =>
    env.DB.prepare('INSERT INTO release_access (release_id, request_id, email, action, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(releaseId, requestId, email, action, now())
      .run(),
  );
}

/** The request's media release as this viewer may see it (GET /api/requests/:ref → `release`). */
export async function releaseInfo(env: Env, me: Me, r: ReleaseRow) {
  const need = neededFor(r);
  const see = canSeeReleases(me, r);
  const files = see
    ? (
        await env.DB.prepare(
          'SELECT id, name, content_type, size, uploaded_by, created_at FROM media_releases WHERE request_id = ? AND deleted_at IS NULL ORDER BY created_at',
        )
          .bind(r.id)
          .all<any>()
      ).results
    : null;
  const count = files ? files.length : await releaseCount(env, r.id);
  const state = r.release_state as keyof typeof RELEASE_STATES | null;
  return {
    needed: need.needed,
    why: need.why,
    state,
    label: state ? RELEASE_STATES[state].label : null,
    required: r.release_required,
    blocks: releaseBlocks(r),
    legacy: releaseLegacy(r),
    templates: parse<string[]>(r.release_templates, []),
    confirmed_at: r.release_confirmed_at,
    none: !!r.release_none,
    none_reason: r.release_none_reason,
    review: r.release_review
      ? { decision: r.release_review, by: r.release_review_by, at: r.release_review_at, note: r.release_review_note }
      : null,
    count,
    files,
    can_see: see,
    can_edit: canEditReleases(me, r),
    can_check: canCheckReleases(me, r),
  };
}

/** The Operations contact for media release forms (People & routing → Media release forms), or null. */
export async function opsContact(env: Env): Promise<string | null> {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'release_ops_contact'").first<{ value: string }>();
  return row?.value || null;
}
