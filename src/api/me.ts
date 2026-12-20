// The signed-in person: who am I, my settings, the people directory (for approver/assignee/watcher pickers) and
// the catalog's live settings.

import { TYPES } from '../../public/js/shared/catalog.js';
import { atLeast, statusSql } from '../../public/js/shared/workflow.js';
import { allowedDomain } from '../lib/access';
import { body, fail, isEmail, json, now, str } from '../lib/http';
import { emailEnabled, muteFilter } from '../lib/notify';
import { effective, processConfig, typeSettings } from '../lib/requests';
import { emailPrefs, ensureUser, nameFromEmail, owners, type Me } from '../lib/users';
import { SUMMARY_HOURS, parseMutes } from '../../public/js/shared/alerts.js';
import { validTimezone } from '../../public/js/shared/final-review.js';
import { usualDays } from './requests';
import { profileOf } from '../lib/profile';
import { DEPARTMENTS } from '../../public/js/shared/catalog.js';
import { canonical } from '../../public/js/shared/departments.js';
import { profileRules } from '../lib/placement';

export async function whoami(env: Env, me: Me) {
  // The bell's count leaves out muted groups' plain updates (Settings → Email and alerts).
  const unreadFilter = muteFilter(me.email_prefs?.mutes, '');
  const counts = await env.DB.prepare(
    `SELECT
      (SELECT COUNT(*) FROM requests WHERE approver_email = ?1 AND ${statusSql('pending_approval')}) AS approvals,
      (SELECT COUNT(*) FROM requests WHERE requester_email <> ?1 AND ${statusSql('final_review')}) AS final_review,
      (SELECT COUNT(*) FROM notifications WHERE email = ?1 AND read_at IS NULL${unreadFilter.sql}) AS unread,
      (SELECT COUNT(*) FROM requests WHERE status = 'approved' AND assignee_email IS NULL) AS unassigned`,
  )
    .bind(me.email, ...unreadFilter.args)
    .first<any>();
  return json({
    me,
    counts: {
      approvals: me.active ? counts?.approvals || 0 : 0,
      // Final review: what is waiting for the window, for final reviewers (Approvals → In final review).
      final_review: me.final_reviewer ? counts?.final_review || 0 : 0,
      unread: counts?.unread || 0,
      unassigned: atLeast(me.role, 'marketing') ? counts?.unassigned || 0 : 0,
    },
    email_enabled: emailEnabled(env),
    // The process settings, without who the final reviewers are (leads and admins see that in Process).
    process: await processConfig(env).then(({ final_reviewers, ...p }) => ({ ...p, final_review_on: final_reviewers.length > 0 })),
    profile: await profileOf(env, me),
  });
}

export async function saveProfile(env: Env, me: Me, request: Request) {
  const b = await body(request);
  const sets: string[] = [];
  const args: unknown[] = [];
  const set = (c: string, v: unknown) => {
    sets.push(`${c} = ?`);
    args.push(v);
  };
  if ('name' in b) set('name', str(b.name, 80) || nameFromEmail(me.email));
  if ('title' in b) set('title', str(b.title, 80) || null);
  // Department: the person's selection from the list (or one of its other names). Saved as theirs only when it differs
  // from what they have, so confirming a pre-filled value from the directory makes it theirs, and an admin's value
  // stays the admin's until the person changes it. The vertical isn't theirs to set (src/lib/profile.ts): a `vertical`
  // sent by an older page is ignored; a correction is a suggestion (POST /api/me/vertical-suggestion).
  if ('department' in b) {
    const raw = str(b.department, 80);
    const dept = raw ? canonical((await profileRules(env)).departments, raw) : '';
    if (raw && !dept) fail(400, `Choose your department from the list: ${DEPARTMENTS.join(', ')}.`);
    const cur = (await profileOf(env, me)).department;
    if (dept !== cur.value || cur.source === 'directory') {
      set('department', dept || null);
      set('department_source', dept ? 'you' : null);
    }
  }
  if ('region' in b) set('region', str(b.region, 60) || null);
  if (b.profile_confirmed === true) set('profile_confirmed_at', now());
  if ('email_updates' in b) set('email_updates', b.email_updates ? 1 : 0);
  // Settings → Email and alerts (README "Emails"). Each field optional; unknown bell groups are dropped.
  if (b.email_prefs && typeof b.email_prefs === 'object') {
    const p = b.email_prefs;
    if ('mentions' in p) set('email_mentions', p.mentions ? 1 : 0);
    // 'asks' is ignored: being asked to act is always emailed (the platform's email rule).
    if ('summary' in p) {
      set('email_summary', p.summary ? 1 : 0);
      // Switching the summary on also switches the old "updates" flag back on (it gates the summary).
      if (p.summary && !('email_updates' in b)) set('email_updates', 1);
    }
    if ('summary_hour' in p) {
      const h = Number(p.summary_hour);
      if (!SUMMARY_HOURS.includes(h)) fail(400, 'Choose an hour between 8 am and 5 pm for the daily summary.');
      set('email_summary_hour', h);
    }
    if ('time_zone' in p) {
      const tz = p.time_zone ? String(p.time_zone) : '';
      if (tz && !validTimezone(tz)) fail(400, 'That time zone isn’t one we know.');
      set('time_zone', tz || null);
    }
    if ('mutes' in p) set('alert_mutes', JSON.stringify(parseMutes(Array.isArray(p.mutes) ? p.mutes : [])));
  }
  if ('tour_done' in b) set('tour_done_at', b.tour_done ? now() : null);
  if ('manager_email' in b) {
    const m = b.manager_email ? String(b.manager_email).trim().toLowerCase() : null;
    // The manager approves this person's requests: once one is known, a change is a suggestion an admin approves
    // (POST /api/me/manager-suggestion, src/api/managers.ts). Adding one while none is known stays instant.
    const known = (await profileOf(env, me)).manager_email.value;
    if (known && m !== known) fail(409, 'Suggest a different manager instead: a marketing admin approves the change.');
    if (m && (!isEmail(m) || !allowedDomain(env, m))) fail(400, 'Choose a manager with a Yondr email address.');
    if (m === me.email) fail(400, 'Choose someone other than yourself.');
    if (m) await ensureUser(env, m, me.email);
    set('manager_email', m);
  }
  if (sets.length)
    await env.DB.prepare(`UPDATE users SET ${sets.join(', ')}, updated_at = ? WHERE email = ?`)
      .bind(...args, now(), me.email)
      .run();
  const row = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(me.email).first<any>();
  const fresh = {
    ...me,
    ...row,
    role: me.role,
    owner: me.owner,
    is_approver: me.is_approver,
    no_approval: me.no_approval,
    email_updates: !!row.email_updates,
    email_prefs: emailPrefs(row),
  };
  return json({ me: fresh, profile: await profileOf(env, fresh) });
}

/** Everyone who has used the portal or was added, for pickers. Approvers and marketing are flagged. */
export async function directory(env: Env) {
  const { results } = await env.DB.prepare(
    'SELECT email, name, title, department, vertical, role, is_approver FROM users WHERE active = 1 ORDER BY COALESCE(name, email)',
  ).all<any>();
  const own = owners(env);
  return json({
    people: results.map((p) => ({
      ...p,
      name: p.name || nameFromEmail(p.email),
      is_approver: own.includes(p.email) || !!p.is_approver,
      role: own.includes(p.email) ? 'admin' : p.role,
    })),
  });
}

/** Admin overrides for each request type (enabled, approval). Assignees stay internal. */
export async function catalogSettings(env: Env) {
  const s = await typeSettings(env);
  const { results } = await env.DB.prepare(
    `SELECT type_id, submitted_at, completed_at FROM requests WHERE status = 'completed' AND submitted_at IS NOT NULL
      AND completed_at > ? ORDER BY completed_at DESC LIMIT 1000`,
  )
    .bind(new Date(Date.now() - 365 * 864e5).toISOString())
    .all<any>();
  return json({
    // The request types (id, name, category), e.g. for Yondr Tasks' Settings → Integrations (template per type).
    types: TYPES.map((t: any) => ({ id: t.id, name: t.name, category: t.category_id || t.category || null })),
    usual: usualDays(results),
    settings: Object.fromEntries(
      TYPES.map((t) => {
        const e = effective(t.id, s[t.id]);
        return [t.id, { enabled: e.enabled, requiresApproval: e.requiresApproval }];
      }),
    ),
  });
}
