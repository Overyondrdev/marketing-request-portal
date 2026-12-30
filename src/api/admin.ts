// Admin: people and roles (admins), request-type settings and routing (leads and admins), audit log.

import { DEPARTMENTS, TYPES, TYPE_BY_ID, VERTICALS } from '../../public/js/shared/catalog.js';
import { PERSON_VERTICALS, canonical, inferAll } from '../../public/js/shared/departments.js';
import { knownPeople, profileRules } from '../lib/placement';
import { PROCESS_SETTINGS, ROLES, cleanUrl, verticalPeople } from '../../public/js/shared/workflow.js';
import { validTimezone } from '../../public/js/shared/final-review.js';
import { allowedDomain } from '../lib/access';
import { body, fail, isEmail, json, now, str } from '../lib/http';
import { notify } from '../lib/notify';
import { processConfig, typeSettings } from '../lib/requests';
import { audit, ensureUser, isAdmin, isLead, nameFromEmail, namesFor, owners, type Me } from '../lib/users';

const ROLE_NAMES: Record<string, string> = {
  requester: 'a requester',
  marketing: 'on the marketing team',
  lead: 'a marketing lead',
  admin: 'an admin',
};

export async function people(env: Env, me: Me) {
  if (!isLead(me)) fail(403, 'Only marketing leads and admins can manage people.');
  const own = owners(env);
  const [users, log] = await env.DB.batch([
    env.DB.prepare(
      `SELECT u.*, (SELECT COUNT(*) FROM requests r WHERE r.requester_email = u.email AND r.status <> 'draft') AS requests,
              (SELECT COUNT(*) FROM requests r WHERE r.assignee_email = u.email AND r.status IN ('approved','in_progress','on_hold','needs_info')) AS open_assigned
       FROM users u ORDER BY CASE u.role WHEN 'admin' THEN 0 WHEN 'lead' THEN 1 WHEN 'marketing' THEN 2 ELSE 3 END, COALESCE(u.name, u.email)`,
    ),
    env.DB.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 60'),
  ]);
  // What the directory says for anyone without a decided vertical or department (shown as "automatic").
  const [rules, known] = await Promise.all([profileRules(env), knownPeople(env)]);
  const inf = inferAll(rules, known);
  const list = (users.results as any[]).map((u) => ({
    ...u,
    vertical_auto: inf.vertical.get(u.email)?.value || null,
    department_auto: inf.department.get(u.email)?.value || null,
    owner: own.includes(u.email),
    role: own.includes(u.email) ? 'admin' : u.role,
    is_approver: own.includes(u.email) ? 1 : u.is_approver,
  }));
  for (const o of own)
    if (!list.some((u) => u.email === o))
      list.unshift({ email: o, name: nameFromEmail(o), role: 'admin', owner: true, is_approver: 1, active: 1 });
  return json({ people: list, audit: log.results, roles: ROLES, can_edit_roles: isAdmin(me) });
}

/** Add or update a person: role (admins), approver flag, manager and department (leads and admins). */
export async function savePerson(env: Env, ctx: ExecutionContext, me: Me, target: string, request: Request) {
  if (!isLead(me)) fail(403, 'Only marketing leads and admins can manage people.');
  const email = decodeURIComponent(target).trim().toLowerCase();
  if (!isEmail(email) || !allowedDomain(env, email)) fail(400, 'Use a Yondr email address.');
  const b = await body(request);
  const own = owners(env).includes(email);
  await ensureUser(env, email, me.email);
  const before = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<any>();
  const sets: string[] = [];
  const args: unknown[] = [];
  const changes: Record<string, unknown> = {};
  const set = (col: string, v: unknown) => {
    sets.push(`${col} = ?`);
    args.push(v);
    changes[col] = v;
  };

  if ('role' in b && b.role !== before.role) {
    if (!isAdmin(me)) fail(403, 'Only admins can change roles.');
    if (!ROLES.includes(b.role)) fail(400, 'Unknown role.');
    if (own) fail(400, 'Owners are set in the portal’s configuration and are always admins.');
    if (email === me.email) fail(400, 'You can’t change your own role. Ask another admin.');
    set('role', b.role);
  }
  if ('is_approver' in b) set('is_approver', b.is_approver ? 1 : 0);
  // "No approval needed" (owner, 14 Dec 2026): admins only; their requests skip approval (workflow.js skipsApproval).
  if ('no_approval' in b && (b.no_approval ? 1 : 0) !== (before.no_approval ? 1 : 0)) {
    if (!isAdmin(me)) fail(403, 'Only admins can change who needs no approval.');
    set('no_approval', b.no_approval ? 1 : 0);
  }
  // "Approvals go straight to work (no final review)" (owner, 14 Dec 2026): admins only.
  if ('skip_final_review' in b && (b.skip_final_review ? 1 : 0) !== (before.skip_final_review ? 1 : 0)) {
    if (!isAdmin(me)) fail(403, 'Only admins can change whose approvals skip final review.');
    set('skip_final_review', b.skip_final_review ? 1 : 0);
  }
  if ('name' in b) set('name', str(b.name, 80) || null);
  if ('title' in b) set('title', str(b.title, 80) || null);
  // Vertical and department (public/js/shared/departments.js): what a lead or admin sets here is theirs ('admin'),
  // audited, and never replaced by what the directory says. An empty vertical means "work it out again".
  const rules = 'department' in b || 'vertical' in b ? await profileRules(env) : null;
  if ('department' in b) {
    const raw = str(b.department, 80);
    const dept = raw ? canonical(rules!.departments, raw) : '';
    if (raw && !dept) fail(400, `Choose a department from the list: ${DEPARTMENTS.join(', ')}.`);
    const decidedNow = before.department_source !== 'directory' ? before.department || '' : '';
    if (dept !== decidedNow) {
      set('department', dept || null);
      set('department_source', dept ? 'admin' : null);
    }
  }
  if ('vertical' in b) {
    const raw = str(b.vertical, 40);
    const v = raw ? canonical(rules!.verticals, raw) : '';
    if (raw && !v) fail(400, `Choose one of: ${PERSON_VERTICALS.join(', ')}.`);
    const decidedNow = before.vertical_source !== 'directory' ? before.vertical || '' : '';
    if (v !== decidedNow) {
      set('vertical', v || null);
      set('vertical_source', v ? 'admin' : null);
    }
  }
  // "Their requests are approved by" (owner, 30 Dec 2026): admins only; wins over the manager and the vertical's approver.
  if ('approver_email' in b) {
    if (!isAdmin(me)) fail(403, 'Only admins can change who approves someone’s requests.');
    const a = b.approver_email ? String(b.approver_email).trim().toLowerCase() : null;
    if (a && (!isEmail(a) || !allowedDomain(env, a) || a === email))
      fail(400, 'Choose a different Yondr colleague to approve their requests.');
    if (a !== (before.approver_email || null)) {
      if (a) {
        await ensureUser(env, a, me.email);
        // They must be able to approve: mark them as an approver (audited with this change).
        await env.DB.prepare('UPDATE users SET is_approver = 1, updated_at = ? WHERE email = ? AND is_approver = 0').bind(now(), a).run();
      }
      set('approver_email', a);
    }
  }
  if ('region' in b) set('region', str(b.region, 60) || null);
  if ('territory' in b) set('territory', str(b.territory, 80) || null);
  if ('manager_email' in b) {
    const m = b.manager_email ? String(b.manager_email).trim().toLowerCase() : null;
    if (m && (!isEmail(m) || !allowedDomain(env, m) || m === email)) fail(400, 'Choose a different Yondr colleague as manager.');
    if (m) await ensureUser(env, m, me.email);
    set('manager_email', m);
    // A manager a lead or admin sets here is a decision, like an approved suggestion: it wins over the directory.
    if (m !== before.manager_email) set('manager_approved_at', m ? now() : null);
  }
  if ('active' in b && (b.active ? 1 : 0) !== before.active) {
    if (email === me.email) fail(400, 'You can’t deactivate yourself.');
    if (own && !b.active) fail(400, 'Owners are set in the portal’s configuration and can’t be deactivated.');
    if (!b.active && before.role !== 'requester' && !isAdmin(me)) fail(403, 'Only admins can deactivate someone with a marketing role.');
    set('active', b.active ? 1 : 0);
    // Deactivating removes their roles and approver flag (recorded in the audit log); their requests and open
    // items stay, for a lead to reassign. Reactivating gives them back plain access: set roles again if needed.
    if (!b.active) {
      if (before.role !== 'requester' && !('role' in changes)) set('role', 'requester');
      if (before.is_approver && !('is_approver' in changes)) set('is_approver', 0);
      if (before.no_approval && !('no_approval' in changes)) set('no_approval', 0);
      if (before.skip_final_review && !('skip_final_review' in changes)) set('skip_final_review', 0);
    }
  }
  if (sets.length) {
    await env.DB.prepare(`UPDATE users SET ${sets.join(', ')}, added_by = COALESCE(added_by, ?), updated_at = ? WHERE email = ?`)
      .bind(...args, me.email, now(), email)
      .run();
    await audit(env, me.email, 'person_updated', email, changes);
    if ('role' in changes)
      await notify(env, ctx, [email], {
        kind: 'role',
        actor: me.email,
        request: { id: 0, ref: '', title: 'Your access changed' },
        text: `${me.name || me.email} made you ${ROLE_NAMES[changes.role as string]} in the marketing request portal.`,
      }).catch(() => {});
  }
  return people(env, me);
}

export async function types(env: Env, me: Me) {
  if (!isLead(me)) fail(403, 'Only marketing leads and admins can change request types.');
  const s = await typeSettings(env);
  return json({
    types: TYPES.map((t) => ({
      id: t.id,
      name: t.name,
      category: t.category,
      requiresApproval: t.requiresApproval,
      settings: s[t.id] || null,
    })),
  });
}

export async function saveType(env: Env, me: Me, typeId: string, request: Request) {
  if (!isLead(me)) fail(403, 'Only marketing leads and admins can change request types.');
  if (!TYPE_BY_ID[typeId]) fail(404, 'Unknown request type.');
  const b = await body(request);
  const cur = (await typeSettings(env))[typeId] || { enabled: 1, default_assignee: null, lead_days: null, requires_approval: null };
  const next = { ...cur };
  if ('enabled' in b) next.enabled = b.enabled ? 1 : 0;
  if ('default_assignee' in b) {
    const a = b.default_assignee ? String(b.default_assignee).trim().toLowerCase() : null;
    if (a) {
      const u = await env.DB.prepare('SELECT role, active FROM users WHERE email = ?').bind(a).first<{ role: string; active: number }>();
      if (!owners(env).includes(a) && (!u || u.role === 'requester' || u.active === 0)) fail(400, 'Choose someone on the marketing team.');
    }
    next.default_assignee = a;
  }
  if ('requires_approval' in b) next.requires_approval = b.requires_approval === null ? null : b.requires_approval ? 1 : 0;
  await env.DB.prepare(
    `INSERT INTO type_settings (type_id, enabled, default_assignee, requires_approval, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(type_id) DO UPDATE SET enabled = excluded.enabled, default_assignee = excluded.default_assignee,
       requires_approval = excluded.requires_approval, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  )
    .bind(typeId, next.enabled, next.default_assignee, next.requires_approval, me.email, now())
    .run();
  const { lead_days: _unused, ...logged } = next as any;
  await audit(env, me.email, 'type_updated', typeId, logged);
  return types(env, me);
}

// ------------------------------------------------------------------ process settings
/** The process settings (PROCESS_SETTINGS in workflow.js): leads and admins see them, admins change them. */
export async function getProcess(env: Env, me: Me) {
  if (!isLead(me)) fail(403, 'Only marketing leads and admins can see the process settings.');
  const values = await processConfig(env);
  const { results } = await env.DB.prepare('SELECT key, updated_by, updated_at FROM settings').all<{
    key: string;
    updated_by: string | null;
    updated_at: string | null;
  }>();
  const meta = Object.fromEntries(results.map((r) => [r.key, r]));
  const people = Object.entries(PROCESS_SETTINGS)
    .filter(([, d]: [string, any]) => d.type === 'people')
    .flatMap(([k]) => values[k] as string[])
    .concat(
      Object.entries(PROCESS_SETTINGS)
        .filter(([, d]: [string, any]) => d.type === 'vertical_people')
        .flatMap(([k]) => Object.values(values[k] as Record<string, string>)),
    );
  return json({
    names: await namesFor(env, [...people, ...results.map((r) => r.updated_by)]),
    settings: Object.entries(PROCESS_SETTINGS).map(([key, def]: [string, any]) => ({
      key,
      label: def.label,
      help: def.help,
      group: def.group || null,
      type: def.type || 'boolean',
      min: def.min,
      max: def.max,
      default: def.default,
      value: values[key],
      updated_by: meta[key]?.updated_by || null,
      updated_at: meta[key]?.updated_at || null,
    })),
    can_edit: isAdmin(me),
  });
}

export async function saveProcess(env: Env, me: Me, request: Request) {
  if (!isAdmin(me)) fail(403, 'Only admins can change how the process works.');
  // `note`: why (kept in the audit log), e.g. "Owner's request".
  const { note, ...b } = await body(request);
  const before = await processConfig(env);
  const changes: Record<string, boolean | number | string | string[] | Record<string, string>> = {};
  const newApprovers: string[] = [];
  for (const [key, v] of Object.entries(b)) {
    const def = (PROCESS_SETTINGS as Record<string, any>)[key];
    if (!def) fail(400, 'Unknown setting.');
    if (def.type === 'number' || def.type === 'hour') {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < def.min || v > def.max)
        fail(400, def.type === 'hour' ? 'Choose an hour of the day.' : `Choose a whole number from ${def.min} to ${def.max}.`);
    } else if (def.type === 'timezone') {
      if (!validTimezone(v)) fail(400, 'Choose a time zone from the list.');
    } else if (def.type === 'url') {
      const clean = cleanUrl(v);
      if (String(v ?? '').trim() && !clean) fail(400, 'Enter a full https:// address, or leave it empty.');
      if (clean !== before[key]) changes[key] = clean;
      continue;
    } else if (def.type === 'people') {
      // Final reviewers: Yondr people, chosen with the directory picker. Never hard-coded: they are data in D1.
      if (!Array.isArray(v) || v.length > def.max) fail(400, `Choose up to ${def.max} people.`);
      const list = [
        ...new Set(
          v.map((e: unknown) =>
            String(e || '')
              .trim()
              .toLowerCase(),
          ),
        ),
      ];
      for (const e of list) if (!isEmail(e) || !allowedDomain(env, e)) fail(400, 'Choose Yondr colleagues (an @overyondr.com address).');
      for (const e of list) await ensureUser(env, e, me.email);
      if (JSON.stringify(list) !== JSON.stringify(before[key])) changes[key] = list;
      continue;
    } else if (def.type === 'vertical_people') {
      // Approver by vertical: { Vertical: email or empty }, one Yondr person per vertical, chosen with the directory picker.
      // Team leads use the same shape with the three marketing teams as keys (def.keys).
      const keys: string[] = def.keys || VERTICALS;
      if (!v || typeof v !== 'object' || Array.isArray(v))
        fail(400, def.keys ? 'Choose one person per team.' : 'Choose one approver per vertical.');
      const next: Record<string, string> = {};
      for (const [k, e] of Object.entries(v as Record<string, unknown>)) {
        const vertical = keys.find((x: string) => x.toLowerCase() === k.toLowerCase());
        if (!vertical) fail(400, `Choose one of: ${keys.join(', ')}.`);
        const email = String(e || '')
          .trim()
          .toLowerCase();
        if (!email) continue;
        if (!isEmail(email) || !allowedDomain(env, email)) fail(400, 'Choose Yondr colleagues (an @overyondr.com address).');
        const u = await env.DB.prepare('SELECT active FROM users WHERE email = ?').bind(email).first<{ active: number }>();
        if (u && u.active === 0 && !owners(env).includes(email)) fail(400, 'That person no longer uses the portal. Choose someone else.');
        next[vertical] = email;
      }
      const clean = verticalPeople(next, keys);
      for (const e of new Set(Object.values(clean))) {
        await ensureUser(env, e, me.email);
        if (!def.keys) newApprovers.push(e);
      }
      if (JSON.stringify(clean) !== JSON.stringify(before[key])) changes[key] = clean;
      continue;
    } else if (typeof v !== 'boolean') fail(400, 'Settings are on or off.');
    if (v !== before[key]) changes[key] = v as boolean | number | string;
  }
  const stored = (v: unknown) =>
    Array.isArray(v) || (v && typeof v === 'object')
      ? JSON.stringify(v)
      : typeof v === 'number' || typeof v === 'string'
        ? String(v)
        : v
          ? '1'
          : '0';
  for (const [key, v] of Object.entries(changes))
    await env.DB.prepare(
      `INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    )
      .bind(key, stored(v), me.email, now())
      .run();
  if (Object.keys(changes).length)
    await audit(env, me.email, 'process_updated', null, { ...changes, ...(str(note, 200) ? { note: str(note, 200) } : {}) });
  // A vertical's approver (or second approver) must be able to approve: mark them as an approver (audited, like any
  // person change).
  if ('vertical_approvers' in changes || 'second_approvers' in changes)
    for (const e of newApprovers) {
      const u = await env.DB.prepare('SELECT is_approver FROM users WHERE email = ?').bind(e).first<{ is_approver: number }>();
      if (u && !u.is_approver) {
        await env.DB.prepare('UPDATE users SET is_approver = 1, updated_at = ? WHERE email = ?').bind(now(), e).run();
        await audit(env, me.email, 'person_updated', e, {
          is_approver: 1,
          reason: 'vertical_approvers' in changes ? 'Approver by vertical' : 'Second approver by vertical',
          ...(str(note, 200) ? { note: str(note, 200) } : {}),
        });
      }
    }
  return getProcess(env, me);
}
