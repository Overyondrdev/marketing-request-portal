// Vertical corrections and the vertical/department rules (owner, 13 Dec 2026; public/js/shared/departments.js).
// A person's vertical is worked out automatically and isn't their choice: "Not right? Let us know" sends a suggestion
// that a portal admin approves or declines, like a manager suggestion (src/api/managers.ts; migration 0014).
//   POST   /api/me/vertical-suggestion          { vertical, note? }  the person suggests (replaces their pending one)
//   DELETE /api/me/vertical-suggestion          the person withdraws it
//   GET    /api/admin/vertical-suggestions      admins: pending first, then the last 30 decided
//   POST   /api/admin/vertical-suggestions/:id  admins: { decision: 'approve' | 'decline', note? }
// Approving sets users.vertical with vertical_source 'admin' (never replaced by what the directory says).
// The rules (People & routing → Vertical and department rules):
//   GET    /api/admin/profile-rules             leads and admins: the rules, the defaults, what they give today
//   PUT    /api/admin/profile-rules             admins: { rules, note? } (audited)
//   POST   /api/admin/profile-rules/sync        admins: { dry_run? } fill in from the directory now (audited)

import { PERSON_VERTICALS, DEFAULT_RULES, canonical, cleanRules } from '../../public/js/shared/departments.js';
import { DEPARTMENTS } from '../../public/js/shared/catalog.js';
import { body, fail, json, now, str } from '../lib/http';
import { notify } from '../lib/notify';
import { profileRules, syncPlacements } from '../lib/placement';
import { profileOf } from '../lib/profile';
import { audit, isAdmin, isLead, nameFromEmail, owners, type Me } from '../lib/users';

async function admins(env: Env): Promise<string[]> {
  const { results } = await env.DB.prepare(`SELECT email FROM users WHERE role = 'admin' AND active = 1`).all<{ email: string }>();
  return [...new Set([...owners(env), ...results.map((r) => r.email)])];
}

export async function suggestVertical(env: Env, ctx: ExecutionContext, me: Me, request: Request) {
  const b = await body(request);
  const v = canonical((await profileRules(env)).verticals, str(b.vertical, 40));
  if (!v) fail(400, `Choose one of: ${PERSON_VERTICALS.join(', ')}.`);
  const current = (await profileOf(env, me)).vertical.value || null;
  if (current === v) fail(400, 'That’s already your vertical.');
  const note = str(b.note, 300) || null;
  const ts = now();
  await env.DB.batch([
    env.DB.prepare(`UPDATE vertical_suggestions SET status = 'withdrawn', decided_at = ? WHERE email = ? AND status = 'pending'`).bind(
      ts,
      me.email,
    ),
    env.DB.prepare(
      'INSERT INTO vertical_suggestions (email, current_vertical, suggested_vertical, note, status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).bind(me.email, current, v, note, 'pending', ts),
  ]);
  const who = me.name || nameFromEmail(me.email);
  await notify(env, ctx, await admins(env), {
    kind: 'vertical_suggested',
    actor: me.email,
    request: { id: 0, ref: '', title: 'Vertical correction' },
    link: '/admin#managers',
    actionNeeded: true,
    text: `${who} says their vertical is ${v}${current ? ` (now ${current})` : ''}. Approve or decline it in People & routing.`,
    subject: `${who} suggested a different vertical`,
    ...(note ? { quote: note } : {}),
    cta: 'Review it',
  });
  return json({ profile: await profileOf(env, me) }, 201);
}

export async function withdrawVertical(env: Env, me: Me) {
  await env.DB.prepare(`UPDATE vertical_suggestions SET status = 'withdrawn', decided_at = ? WHERE email = ? AND status = 'pending'`)
    .bind(now(), me.email)
    .run();
  return json({ profile: await profileOf(env, me) });
}

export async function listVerticalSuggestions(env: Env, me: Me) {
  if (!isAdmin(me)) fail(403, 'Only admins can approve vertical changes.');
  const [pending, decided] = await env.DB.batch([
    env.DB.prepare(`SELECT * FROM vertical_suggestions WHERE status = 'pending' ORDER BY id`),
    env.DB.prepare(`SELECT * FROM vertical_suggestions WHERE status IN ('approved','declined') ORDER BY decided_at DESC LIMIT 30`),
  ]);
  const rows = [...(pending.results as any[]), ...(decided.results as any[])];
  const emails = [...new Set(rows.flatMap((r) => [r.email, r.decided_by].filter(Boolean)))];
  const names: Record<string, string> = {};
  if (emails.length) {
    const { results } = await env.DB.prepare(`SELECT email, name FROM users WHERE email IN (${emails.map(() => '?').join(',')})`)
      .bind(...emails)
      .all<{ email: string; name: string | null }>();
    for (const e of emails) names[e] = results.find((r) => r.email === e)?.name || nameFromEmail(e);
  }
  return json({ pending: pending.results, decided: decided.results, names });
}

export async function decideVertical(env: Env, ctx: ExecutionContext, me: Me, id: number, request: Request) {
  if (!isAdmin(me)) fail(403, 'Only admins can approve vertical changes.');
  const b = await body(request);
  if (b.decision !== 'approve' && b.decision !== 'decline') fail(400, 'Approve or decline it.');
  const s = await env.DB.prepare('SELECT * FROM vertical_suggestions WHERE id = ?').bind(id).first<any>();
  if (!s) fail(404, 'That suggestion doesn’t exist.');
  if (s.status !== 'pending') fail(409, 'Someone already decided this one, or it was withdrawn.');
  if (s.email === me.email && !me.owner) fail(403, 'Someone else needs to approve your own vertical change.');
  const note = str(b.note, 300) || null;
  const ts = now();
  const approve = b.decision === 'approve';
  const stmts = [
    env.DB.prepare('UPDATE vertical_suggestions SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?').bind(
      approve ? 'approved' : 'declined',
      me.email,
      ts,
      note,
      id,
    ),
  ];
  if (approve)
    stmts.push(
      env.DB.prepare(`UPDATE users SET vertical = ?, vertical_source = 'admin', updated_at = ? WHERE email = ?`).bind(
        s.suggested_vertical,
        ts,
        s.email,
      ),
    );
  await env.DB.batch(stmts);
  await audit(env, me.email, approve ? 'vertical.approved' : 'vertical.declined', s.email, {
    from: s.current_vertical,
    to: s.suggested_vertical,
  });
  await notify(env, ctx, [s.email], {
    kind: approve ? 'vertical_approved' : 'vertical_declined',
    actor: me.email,
    request: { id: 0, ref: '', title: 'Vertical correction' },
    link: '/profile',
    text: approve
      ? `Your vertical is now ${s.suggested_vertical}.`
      : `Your suggestion of ${s.suggested_vertical} as your vertical wasn’t approved.${note ? '' : ' Ask a marketing admin if you have questions.'}`,
    subject: approve ? 'Your vertical was updated' : 'Your vertical change wasn’t approved',
    ...(note ? { quote: note } : {}),
    cta: 'Open your profile',
  });
  return listVerticalSuggestions(env, me);
}

async function rulesMeta(env: Env) {
  return env.DB.prepare(`SELECT updated_by, updated_at FROM settings WHERE key = 'profile_rules'`).first<{
    updated_by: string;
    updated_at: string;
  }>();
}

export async function getProfileRules(env: Env, me: Me) {
  if (!isLead(me)) fail(403, 'Only marketing leads and admins can see these rules.');
  const [rules, meta, preview] = await Promise.all([profileRules(env), rulesMeta(env), syncPlacements(env, me.email, { dryRun: true })]);
  return json({
    rules,
    defaults: DEFAULT_RULES,
    verticals: PERSON_VERTICALS,
    departments: DEPARTMENTS,
    can_edit: isAdmin(me),
    updated_by: meta?.updated_by || null,
    updated_at: meta?.updated_at || null,
    preview,
  });
}

export async function saveProfileRules(env: Env, me: Me, request: Request) {
  if (!isAdmin(me)) fail(403, 'Only admins can change these rules.');
  const b = await body(request);
  let rules;
  try {
    rules = cleanRules(b.rules);
  } catch (e) {
    fail(400, (e as Error).message);
  }
  const before = await profileRules(env);
  const ts = now();
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('profile_rules', ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  )
    .bind(JSON.stringify(rules), me.email, ts)
    .run();
  // What changed, name by name (title words and other names), for the audit log.
  const changed: Record<string, unknown> = {};
  for (const group of ['verticals', 'departments'] as const)
    for (const [name, r] of Object.entries(rules![group])) {
      const was = (before as any)[group][name] || { titles: [], aliases: [] };
      if (JSON.stringify(was) !== JSON.stringify(r)) changed[name] = r;
    }
  await audit(env, me.email, 'profile_rules_updated', null, { changed, ...(str(b.note, 200) ? { note: str(b.note, 200) } : {}) });
  return getProfileRules(env, me);
}

export async function runProfileSync(env: Env, me: Me, request: Request) {
  if (!isAdmin(me)) fail(403, 'Only admins can fill in vertical and department from the directory.');
  const b = await body(request);
  const r = await syncPlacements(env, me.email, {
    dryRun: b.dry_run === true,
    reason: 'Filled in from the staff directory (People & routing)',
  });
  return json(r);
}
