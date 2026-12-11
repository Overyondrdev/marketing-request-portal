// Manager suggestions: a requester's direct manager approves their requests, so changing it is not an instant edit.
// Once a manager is known (the people directory, an approved change, or the one the person added while none was
// known), the person can only *suggest* a different one; a portal admin approves or declines it (migration 0007).
//   POST   /api/me/manager-suggestion          { manager_email, note? }  the person suggests (replaces their pending one)
//   DELETE /api/me/manager-suggestion          the person withdraws it
//   GET    /api/admin/manager-suggestions      admins: pending first, then the last 30 decided
//   POST   /api/admin/manager-suggestions/:id  admins: { decision: 'approve' | 'decline', note? }
// Approving sets users.manager_email and manager_approved_at (that manager then wins over the directory) and moves the
// person's drafts that were waiting on the old manager to the new one.

import { allowedDomain } from '../lib/access';
import { body, fail, isEmail, json, now, str } from '../lib/http';
import { notify } from '../lib/notify';
import { profileOf } from '../lib/profile';
import { approverProblem, audit, ensureUser, isAdmin, nameFromEmail, owners, type Me } from '../lib/users';

const nameOf = async (env: Env, email: string) =>
  ((await env.DB.prepare('SELECT name FROM users WHERE email = ?').bind(email).first<{ name: string | null }>())?.name ||
    nameFromEmail(email)) as string;

/** Who decides: the portal's admins (owners included). */
async function admins(env: Env): Promise<string[]> {
  const { results } = await env.DB.prepare(`SELECT email FROM users WHERE role = 'admin' AND active = 1`).all<{ email: string }>();
  return [...new Set([...owners(env), ...results.map((r) => r.email)])];
}

export async function suggestManager(env: Env, ctx: ExecutionContext, me: Me, request: Request) {
  const b = await body(request);
  const m = String(b.manager_email || '')
    .trim()
    .toLowerCase();
  if (!isEmail(m) || !allowedDomain(env, m)) fail(400, 'Choose a manager with a Yondr email address.');
  if (m === me.email) fail(400, 'Choose someone other than yourself.');
  const profile = await profileOf(env, me);
  const current = profile.manager_email.value || null;
  if (current === m) fail(400, 'That’s already your manager.');
  const note = str(b.note, 300) || null;
  await ensureUser(env, m, me.email);
  const ts = now();
  await env.DB.batch([
    env.DB.prepare(`UPDATE manager_suggestions SET status = 'withdrawn', decided_at = ? WHERE email = ? AND status = 'pending'`).bind(
      ts,
      me.email,
    ),
    env.DB.prepare(
      'INSERT INTO manager_suggestions (email, current_manager, suggested_manager, note, status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).bind(me.email, current, m, note, 'pending', ts),
  ]);
  const who = me.name || nameFromEmail(me.email);
  await notify(env, ctx, await admins(env), {
    kind: 'manager_suggested',
    actor: me.email,
    request: { id: 0, ref: '', title: 'Manager change' },
    link: '/admin#managers',
    actionNeeded: true,
    text: `${who} suggested ${await nameOf(env, m)} as their manager${current ? ` (now ${await nameOf(env, current)})` : ''}. Approve or decline it in People & routing.`,
    subject: `${who} suggested a different manager`,
    ...(note ? { quote: note } : {}),
    cta: 'Review it',
  });
  return json({ profile: await profileOf(env, me) }, 201);
}

export async function withdrawSuggestion(env: Env, me: Me) {
  await env.DB.prepare(`UPDATE manager_suggestions SET status = 'withdrawn', decided_at = ? WHERE email = ? AND status = 'pending'`)
    .bind(now(), me.email)
    .run();
  return json({ profile: await profileOf(env, me) });
}

export async function listSuggestions(env: Env, me: Me) {
  if (!isAdmin(me)) fail(403, 'Only admins can approve manager changes.');
  const [pending, decided] = await env.DB.batch([
    env.DB.prepare(`SELECT * FROM manager_suggestions WHERE status = 'pending' ORDER BY id`),
    env.DB.prepare(`SELECT * FROM manager_suggestions WHERE status IN ('approved','declined') ORDER BY decided_at DESC LIMIT 30`),
  ]);
  const rows = [...(pending.results as any[]), ...(decided.results as any[])];
  const emails = [...new Set(rows.flatMap((r) => [r.email, r.current_manager, r.suggested_manager, r.decided_by].filter(Boolean)))];
  const names: Record<string, string> = {};
  if (emails.length) {
    const { results } = await env.DB.prepare(`SELECT email, name FROM users WHERE email IN (${emails.map(() => '?').join(',')})`)
      .bind(...emails)
      .all<{ email: string; name: string | null }>();
    for (const e of emails) names[e] = results.find((r) => r.email === e)?.name || nameFromEmail(e);
  }
  return json({ pending: pending.results, decided: decided.results, names });
}

export async function decideSuggestion(env: Env, ctx: ExecutionContext, me: Me, id: number, request: Request) {
  if (!isAdmin(me)) fail(403, 'Only admins can approve manager changes.');
  const b = await body(request);
  if (b.decision !== 'approve' && b.decision !== 'decline') fail(400, 'Approve or decline it.');
  const s = await env.DB.prepare('SELECT * FROM manager_suggestions WHERE id = ?').bind(id).first<any>();
  if (!s) fail(404, 'That suggestion doesn’t exist.');
  if (s.status !== 'pending') fail(409, 'Someone already decided this one, or it was withdrawn.');
  if (s.email === me.email && !me.owner) fail(403, 'Someone else needs to approve your own manager change.');
  const note = str(b.note, 300) || null;
  const ts = now();
  const approve = b.decision === 'approve';
  const stmts = [
    env.DB.prepare('UPDATE manager_suggestions SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?').bind(
      approve ? 'approved' : 'declined',
      me.email,
      ts,
      note,
      id,
    ),
  ];
  if (approve) {
    stmts.push(
      env.DB.prepare('UPDATE users SET manager_email = ?, manager_approved_at = ?, updated_at = ? WHERE email = ?').bind(
        s.suggested_manager,
        ts,
        ts,
        s.email,
      ),
    );
    // Their drafts that would have gone to the old manager now go to the new one (if they may approve).
    if (s.current_manager && !(await approverProblem(env, s.suggested_manager)))
      stmts.push(
        env.DB.prepare(`UPDATE requests SET approver_email = ? WHERE requester_email = ? AND status = 'draft' AND approver_email = ?`).bind(
          s.suggested_manager,
          s.email,
          s.current_manager,
        ),
      );
  }
  await env.DB.batch(stmts);
  await audit(env, me.email, approve ? 'manager.approved' : 'manager.declined', s.email, {
    from: s.current_manager,
    to: s.suggested_manager,
  });
  const mgr = await nameOf(env, s.suggested_manager);
  await notify(env, ctx, [s.email], {
    kind: approve ? 'manager_approved' : 'manager_declined',
    actor: me.email,
    request: { id: 0, ref: '', title: 'Manager change' },
    link: '/profile',
    text: approve
      ? `${mgr} is now your manager. They approve your requests from now on.`
      : `Your suggestion of ${mgr} as your manager wasn’t approved.${note ? '' : ' Ask a marketing admin if you have questions.'}`,
    subject: approve ? 'Your manager change was approved' : 'Your manager change wasn’t approved',
    ...(note ? { quote: note } : {}),
    cta: 'Open your profile',
  });
  return listSuggestions(env, me);
}
