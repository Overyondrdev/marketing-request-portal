// Roles from Yondr Ops (owner's decision, 4 Dec 2026: "ops should have control over the entire site and all portals and
// profiles"). Ops → People & roles shows everyone's role in every portal and lets OWNERS change them there; the portal
// changes its OWN roles with its OWN rules (workflow.js roles, enforced here). Ops never writes this database.
//
//   GET /api/ops/roles   the portal's roles and who holds them (marketing, leads, admins; owners from OWNER_EMAILS, locked)
//   PUT /api/ops/roles   { email, role }  role: 'marketing' | 'lead' | 'admin' | null (= Requester, everyone's role)
//
// Who: the signed-in person's own Yondr session (Ops forwards only the yondr_session cookie, over its service binding),
// and only an ADMIN here (owners from OWNER_EMAILS are always admins); leads, marketing and requesters get 403.
// CSRF: PUT needs X-Requested-With: mrp and Origin https://ops.overyondrdev.com (src/index.ts accepts it on this path only).
// Never locks out: owners from OWNER_EMAILS can't be changed, nobody changes their own role, the last admin stays, and a
// deactivated person is turned back on in the portal first. Every change is in the audit log with "via": "ops".

import { allowedDomain } from '../lib/access';
import { body, fail, isEmail, json, now } from '../lib/http';
import { notify } from '../lib/notify';
import { audit, ensureUser, isAdmin, owners, type Me } from '../lib/users';

export const OPS_ROLES_PATH = '/api/ops/roles';
export const OPS_ORIGIN = 'https://ops.overyondrdev.com';
export const ROLES = [
  { id: 'marketing', label: 'Marketing team', admin: false },
  { id: 'lead', label: 'Marketing lead', admin: true },
  { id: 'admin', label: 'Admin', admin: true },
];
const HINT =
  'Everyone is a Requester. Only admins change roles; owners set in the site’s settings are always admins and can’t be changed here. Approvers are set in the portal.';
const NAMES: Record<string, string> = { marketing: 'on the marketing team', lead: 'a marketing lead', admin: 'an admin' };

async function people(env: Env) {
  const own = owners(env);
  const { results } = await env.DB.prepare(
    "SELECT email, name, role, added_by, updated_at FROM users WHERE role IN ('marketing', 'lead', 'admin') AND active = 1 ORDER BY role, email",
  ).all<{ email: string; name: string | null; role: string; added_by: string | null; updated_at: string | null }>();
  return [
    ...own.map((e) => ({ email: e, name: null, role: 'admin', locked: 'secret', granted_by: null, granted_at: null })),
    ...results
      .filter((u) => !own.includes(u.email))
      .map((u) => ({ email: u.email, name: u.name, role: u.role, locked: null, granted_by: u.added_by, granted_at: u.updated_at })),
  ];
}

/** Why this change may not happen, as [status, message], or null. Pure (tests). */
export function opsRoleProblem(p: {
  actorEmail: string;
  targetEmail: string;
  secretOwner: boolean;
  inactive: boolean;
  current: string | null;
  next: string | null;
  admins: number;
}): [number, string] | null {
  if (p.secretOwner) return [409, 'This owner is set in the site’s settings (OWNER_EMAILS) and is always an admin.'];
  if (p.targetEmail === p.actorEmail) return [403, 'You can’t change your own role. Ask another admin.'];
  if (p.next !== null && !ROLES.some((r) => r.id === p.next))
    return [400, 'Choose Marketing team, Marketing lead, Admin or No role (Requester).'];
  if (p.inactive && p.next !== null) return [409, 'Their access to the portal is turned off. Turn it back on in People & routing first.'];
  if (p.current === 'admin' && p.next !== 'admin' && p.admins <= 1)
    return [409, 'This is the last admin. Make someone else an admin first.'];
  return null;
}

export async function opsRoles(env: Env, ctx: ExecutionContext, me: Me, request: Request) {
  if (!isAdmin(me)) fail(403, 'Only admins of the marketing request portal can manage its roles from Ops.');
  if (request.method === 'GET')
    return json({ portal: 'requests', roles: ROLES, none_label: 'Requester (no role)', hint: HINT, people: await people(env) });

  const b = await body(request);
  const email = String(b.email || '')
    .trim()
    .toLowerCase();
  if (!isEmail(email) || !allowedDomain(env, email)) fail(400, 'Use a Yondr email address.');
  const next: string | null = b.role === null || b.role === '' || b.role === undefined || b.role === 'requester' ? null : String(b.role);
  const own = owners(env);
  const row = await env.DB.prepare('SELECT role, active FROM users WHERE email = ?').bind(email).first<{ role: string; active: number }>();
  const current = row && row.role !== 'requester' ? row.role : null;
  const dbAdmins = (await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").first<{ n: number }>())!.n;
  const problem = opsRoleProblem({
    actorEmail: me.email,
    targetEmail: email,
    secretOwner: own.includes(email),
    inactive: !!row && row.active === 0,
    current,
    next,
    admins: own.length + dbAdmins,
  });
  if (problem) fail(problem[0], problem[1]);
  if (current === next) return json({ ok: true, changed: false, people: await people(env) });

  await ensureUser(env, email, me.email);
  const role = next || 'requester';
  await env.DB.prepare('UPDATE users SET role = ?, added_by = COALESCE(added_by, ?), updated_at = ? WHERE email = ?')
    .bind(role, me.email, now(), email)
    .run();
  await audit(env, me.email, 'person_updated', email, { role, from: current || 'requester', via: 'ops' });
  if (next)
    await notify(env, ctx, [email], {
      kind: 'role',
      actor: me.email,
      request: { id: 0, ref: '', title: 'Your access changed' },
      text: `${me.name || me.email} made you ${NAMES[next]} in the marketing request portal.`,
    }).catch(() => {});
  return json({ ok: true, changed: true, people: await people(env) });
}
