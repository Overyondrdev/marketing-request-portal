// Import reporting lines (People & routing → People → "Import reporting lines"; admins only).
// An admin pastes an org chart as rows (CSV, or tab-separated straight from a spreadsheet): who, their manager, and
// optionally vertical, department, region, title and territory. The portal matches each name or email to one person in the Yondr
// people directory (or the portal's own people), shows a preview (matches, unresolved names, every change), and
// applies it only after the admin confirms. A manager set this way counts as decided, like one set in People or an
// approved suggestion (users.manager_approved_at): it wins over the directory. Managers named here who can't approve
// yet are marked as approvers (otherwise their reports' requests couldn't go to them). People who haven't signed in
// yet get their row now (ensureUser), the same as "Add person"; signing in later keeps it.
//   POST /api/admin/reporting-lines/preview  { text }                           → the plan; changes nothing
//   POST /api/admin/reporting-lines/apply    { text, source?, confirm: true }   → applies the rows that are ready
// Names are never guessed: a name that matches no one, or more than one person, is listed as unresolved (with the
// closest names to choose from) and nothing is written for that row. Blank cells change nothing.

import { DEPARTMENTS } from '../../public/js/shared/catalog.js';
import { PERSON_VERTICALS, canonical, mayReplace } from '../../public/js/shared/departments.js';
import { profileRules } from '../lib/placement';
import { atLeast } from '../../public/js/shared/workflow.js';
import { allowedDomain } from '../lib/access';
import { body, fail, isEmail, json, now, str } from '../lib/http';
import { directoryPeople } from '../lib/profile';
import { audit, ensureUser, isAdmin, nameFromEmail, owners, type Me } from '../lib/users';

const MAX_ROWS = 500;
const FIELDS = ['person', 'manager', 'vertical', 'region', 'title', 'territory', 'department', 'org_department', 'level'] as const;
type Field = (typeof FIELDS)[number];
const HEADERS: Record<string, Field> = {
  name: 'person',
  email: 'person',
  person: 'person',
  employee: 'person',
  'name or email': 'person',
  'person email': 'person',
  manager: 'manager',
  'manager email': 'manager',
  'manager name': 'manager',
  'manager name or email': 'manager',
  'reports to': 'manager',
  approver: 'manager',
  vertical: 'vertical',
  department: 'department',
  // The org chart's own department and reporting level (Who's who; migration 0022), not the portal's Department list.
  'org department': 'org_department',
  'org chart department': 'org_department',
  level: 'level',
  'reporting level': 'level',
  dept: 'department',
  team: 'department',
  region: 'region',
  title: 'title',
  'job title': 'title',
  role: 'title',
  territory: 'territory',
  states: 'territory',
};

export type InputRow = { line: number } & Record<Field, string>;

/** One CSV/TSV line into cells (double quotes around a cell keep its commas; "" is a quote). */
function cells(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"' && !cur.trim()) q = true;
    else if (c === sep) {
      out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

const headerKey = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** The pasted text as rows. A first row of known column names sets the order; otherwise the columns are, in order,
 * person, manager, vertical, region, title, territory, department. */
export function parseRows(text: string): InputRow[] {
  const lines = String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l, i) => ({ l, n: i + 1 }))
    .filter((x) => x.l.trim());
  if (!lines.length) return [];
  const sep = lines[0].l.includes('\t') ? '\t' : ',';
  let order: (Field | null)[] = [...FIELDS];
  const first = cells(lines[0].l, sep).map(headerKey);
  if (first.some((h) => HEADERS[h])) {
    order = first.map((h) => HEADERS[h] || null);
    // "Name" and "Email" both mean the person: the email wins (it is exact), so a name column beside it is ignored.
    const emailAt = first.findIndex((h) => h === 'email' || h === 'person email');
    if (emailAt >= 0) order = order.map((f, i) => (f === 'person' && i !== emailAt ? null : f));
    if (!order.includes('person')) fail(400, 'Add a column with each person’s name or email.');
    lines.shift();
  }
  return lines.map(({ l, n }) => {
    const row = {
      line: n,
      person: '',
      manager: '',
      vertical: '',
      region: '',
      title: '',
      territory: '',
      department: '',
      org_department: '',
      level: '',
    } as InputRow;
    cells(l, sep).forEach((v, i) => {
      const f = order[i];
      if (f && !row[f]) row[f] = v;
    });
    return row;
  });
}

/** Names compared without case, accents, punctuation or extra spaces. */
export const norm = (s: string) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9@.' -]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

type Known = { email: string; name: string; title?: string };
type Match = { email: string; name: string } | null;
type Resolved = { match: Match; problem?: string; candidates?: Known[] };

function resolver(env: Env, people: Known[]) {
  const byEmail = new Map(people.map((p) => [p.email, p]));
  const byName = new Map<string, Known[]>();
  for (const p of people) {
    const k = norm(p.name);
    if (!k) continue;
    byName.set(k, [...(byName.get(k) || []).filter((x) => x.email !== p.email), p]);
  }
  return (cell: string, what: string): Resolved => {
    const v = cell.trim();
    if (!v) return { match: null };
    if (v.includes('@')) {
      const e = v.toLowerCase();
      if (!isEmail(e) || !allowedDomain(env, e)) return { match: null, problem: `${v} isn’t a Yondr email address.` };
      return { match: { email: e, name: byEmail.get(e)?.name || nameFromEmail(e) } };
    }
    const hits = byName.get(norm(v)) || [];
    if (hits.length === 1) return { match: { email: hits[0].email, name: hits[0].name } };
    if (hits.length > 1)
      return {
        match: null,
        problem: `More than one person is called ${v}. Use the ${what}’s email instead.`,
        candidates: hits.slice(0, 5),
      };
    // No exact match: offer the closest names (same last name, or same first name), but never pick one.
    const [first, ...rest] = norm(v).split(' ');
    const last = rest[rest.length - 1] || '';
    const near = people
      .filter((p) => {
        const parts = norm(p.name).split(' ');
        const pl = parts[parts.length - 1] || '';
        return (
          (last && pl && (pl === last || pl.split('-').includes(last) || last.split('-').includes(pl))) || (first && parts[0] === first)
        );
      })
      .slice(0, 5);
    return {
      match: null,
      problem: `No one called ${v} is in the Yondr directory. Use their email, or check the spelling.`,
      candidates: near,
    };
  };
}

type Change = { from: string | number | null; to: string | number | null };
export type PlanRow = {
  line: number;
  input: { person: string; manager: string };
  person: Match;
  manager: Match;
  status: 'ready' | 'unchanged' | 'unresolved';
  problems: string[];
  candidates: Known[];
  is_new: boolean;
  changes: Record<string, Change>;
  kept: string[]; // values the import leaves alone because a person or an admin chose them
};

async function plan(env: Env, me: Me, text: string) {
  if (typeof text !== 'string' || !text.trim()) fail(400, 'Paste the reporting lines first.');
  if (text.length > 200_000) fail(413, 'That is too much to import at once. Split it into smaller parts.');
  const input = parseRows(text);
  if (!input.length) fail(400, 'Paste the reporting lines first.');
  if (input.length > MAX_ROWS) fail(413, `Import at most ${MAX_ROWS} rows at a time.`);

  const { results: users } = await env.DB.prepare('SELECT * FROM users').all<any>();
  const userBy = new Map(users.map((u) => [u.email, u]));
  const dir = await directoryPeople(env);
  const dirBy = new Map(dir.map((p) => [p.email, p]));
  // Everyone we can name: the directory first, then the portal's own people with a real name.
  const known: Known[] = dir.filter((p) => p.name).map((p) => ({ email: p.email, name: p.name!, title: p.title }));
  for (const u of users)
    if (!dirBy.has(u.email) && u.name && norm(u.name) !== norm(nameFromEmail(u.email))) known.push({ email: u.email, name: u.name });
  const resolve = resolver(env, known);
  const rules = await profileRules(env);
  const own = owners(env);
  const canApprove = (e: string) => {
    const u = userBy.get(e);
    return own.includes(e) || (!!u && u.active !== 0 && (!!u.is_approver || atLeast(u.role, 'lead')));
  };

  const seen = new Set<string>();
  const rows: PlanRow[] = [];
  const approvers = new Map<string, string>(); // managers who become approvers → name
  for (const r of input) {
    const problems: string[] = [];
    const candidates: Known[] = [];
    const p = resolve(r.person, 'person');
    const m = resolve(r.manager, 'manager');
    if (!r.person.trim()) problems.push('This row has no name or email.');
    for (const x of [p, m]) {
      if (x.problem) problems.push(x.problem);
      if (x.candidates) candidates.push(...x.candidates);
    }
    const email = p.match?.email;
    const mgr = m.match?.email;
    if (email && seen.has(email)) problems.push(`${p.match!.name} is listed more than once. Keep one row for them.`);
    if (email) seen.add(email);
    if (email && mgr && email === mgr) problems.push('Someone can’t be their own manager.');
    if (email && email === me.email && mgr && !me.owner) problems.push('Someone else needs to change your own manager.');
    if (mgr && userBy.get(mgr)?.active === 0) problems.push(`${m.match!.name} no longer uses the portal, so they can’t approve requests.`);
    const vertical = r.vertical.trim() ? canonical(rules.verticals, r.vertical) : '';
    if (r.vertical.trim() && !vertical) problems.push(`“${r.vertical}” isn’t one of: ${PERSON_VERTICALS.join(', ')}.`);
    const department = r.department.trim() ? canonical(rules.departments, r.department) : '';
    if (r.department.trim() && !department) problems.push(`“${r.department}” isn’t in the Department list (${DEPARTMENTS.join(', ')}).`);

    const cur = email ? userBy.get(email) : null;
    const changes: Record<string, Change> = {};
    const kept: string[] = [];
    const want = (col: string, v: string | null | undefined) => {
      if (!v) return; // blank cells change nothing
      const from = cur?.[col] ?? null;
      if (from !== v) changes[col] = { from, to: v };
    };
    if (email && !problems.length) {
      if (!cur)
        changes.name = { from: null, to: dirBy.get(email)?.name || (r.person.includes('@') ? nameFromEmail(email) : r.person.trim()) };
      if (mgr && !(cur?.manager_email === mgr && cur?.manager_approved_at))
        changes.manager_email = { from: cur?.manager_email ?? null, to: mgr };
      // Vertical and department from an org chart count as 'import': they replace the directory's, never what a
      // person or an admin chose (kept, and said so in the preview).
      for (const [col, v] of [
        ['vertical', vertical],
        ['department', department],
      ] as const) {
        if (!v) continue;
        if (mayReplace('import', cur?.[col], cur?.[`${col}_source`])) want(col, v);
        else if (cur?.[col] !== v)
          kept.push(
            `${col === 'vertical' ? 'Vertical' : 'Department'} stays ${cur?.[col]} (set by ${cur?.[`${col}_source`] === 'you' ? 'them' : 'an admin'}).`,
          );
      }
      want('region', str(r.region, 60));
      want('title', str(r.title, 80));
      want('org_department', str(r.org_department, 80));
      if (r.level.trim()) {
        const lv = Number(r.level.replace(/^level\s*/i, ''));
        if (Number.isInteger(lv) && lv >= 0 && lv <= 12) {
          if ((cur?.org_level ?? null) !== lv) changes.org_level = { from: cur?.org_level ?? null, to: lv };
        } else problems.push(`“${r.level}” isn’t a reporting level (0, 1, 2…).`);
      }
      // Anything from the org chart (title, department, level) is dated, so Who's who knows the chart set it.
      if (changes.title || changes.org_department || changes.org_level) changes.org_at = { from: cur?.org_at ?? null, to: now() };
      want('territory', str(r.territory, 80));
      if (mgr && !canApprove(mgr)) approvers.set(mgr, m.match!.name);
    }
    rows.push({
      line: r.line,
      input: { person: r.person, manager: r.manager },
      person: p.match,
      manager: m.match,
      status: problems.length ? 'unresolved' : Object.keys(changes).length ? 'ready' : 'unchanged',
      problems,
      candidates: [...new Map(candidates.map((c) => [c.email, c])).values()].slice(0, 5),
      is_new: !!email && !cur,
      changes,
      kept,
    });
  }
  const approverList = [...approvers].map(([email, name]) => ({ email, name, is_new: !userBy.has(email) }));
  return {
    rows,
    approvers: approverList,
    summary: {
      rows: rows.length,
      ready: rows.filter((r) => r.status === 'ready').length,
      unchanged: rows.filter((r) => r.status === 'unchanged').length,
      unresolved: rows.filter((r) => r.status === 'unresolved').length,
      new_people: rows.filter((r) => r.status === 'ready' && r.is_new).length,
      new_approvers: approverList.length,
    },
    userBy,
    dirBy,
  };
}

export async function previewLines(env: Env, me: Me, request: Request) {
  if (!isAdmin(me)) fail(403, 'Only admins can import reporting lines.');
  const b = await body(request);
  const { rows, approvers, summary } = await plan(env, me, b.text);
  return json({ rows, approvers, summary });
}

export async function applyLines(env: Env, me: Me, request: Request) {
  if (!isAdmin(me)) fail(403, 'Only admins can import reporting lines.');
  const b = await body(request);
  if (b.confirm !== true) fail(400, 'Preview the import and confirm it first.');
  const source = str(b.source, 200) || 'Import reporting lines';
  const { rows, approvers, summary, userBy, dirBy } = await plan(env, me, b.text);
  const ts = now();
  const ready = rows.filter((r) => r.status === 'ready');
  for (const e of new Set([...ready.map((r) => r.person!.email), ...approvers.map((a) => a.email)])) await ensureUser(env, e, me.email);

  const stmts: D1PreparedStatement[] = [];
  for (const a of approvers) {
    const name = userBy.has(a.email) ? null : dirBy.get(a.email)?.name || null;
    stmts.push(
      env.DB.prepare(
        `UPDATE users SET is_approver = 1, name = COALESCE(?, name), added_by = COALESCE(added_by, ?), updated_at = ? WHERE email = ?`,
      ).bind(name, me.email, ts, a.email),
    );
  }
  for (const r of ready) {
    const email = r.person!.email;
    const sets: string[] = [];
    const args: unknown[] = [];
    for (const [col, c] of Object.entries(r.changes)) {
      sets.push(`${col} = ?`);
      args.push(c.to);
      if (col === 'vertical' || col === 'department') sets.push(`${col}_source = 'import'`);
    }
    if (r.changes.manager_email) {
      sets.push('manager_approved_at = ?');
      args.push(ts);
      // Their drafts that were waiting on the old manager now go to the new one (as an approved suggestion does).
      const before = userBy.get(email);
      const old = before?.manager_approved_at ? before.manager_email : dirBy.get(email)?.manager || before?.manager_email;
      if (old && old !== r.changes.manager_email.to)
        stmts.push(
          env.DB.prepare(
            `UPDATE requests SET approver_email = ? WHERE requester_email = ? AND status = 'draft' AND approver_email = ?`,
          ).bind(r.changes.manager_email.to, email, old),
        );
    }
    stmts.push(
      env.DB.prepare(`UPDATE users SET ${sets.join(', ')}, added_by = COALESCE(added_by, ?), updated_at = ? WHERE email = ?`).bind(
        ...args,
        me.email,
        ts,
        email,
      ),
    );
  }
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));

  for (const a of approvers) await audit(env, me.email, 'person_updated', a.email, { is_approver: 1, source, via: 'import' });
  for (const r of ready)
    await audit(env, me.email, 'person_updated', r.person!.email, {
      ...Object.fromEntries(Object.entries(r.changes).map(([k, c]) => [k, c.to])),
      source,
      via: 'import',
    });
  await audit(env, me.email, 'reporting_lines_imported', null, {
    source,
    updated: ready.length,
    new_people: summary.new_people,
    new_approvers: approvers.length,
    unresolved: summary.unresolved,
  });
  return json({ applied: ready.length, approvers: approvers.length, unresolved: rows.filter((r) => r.status === 'unresolved') });
}
