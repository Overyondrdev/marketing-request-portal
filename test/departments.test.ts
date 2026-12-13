// Vertical and department (owner, 13 Dec 2026; public/js/shared/departments.js): the vertical is worked out
// automatically (Education, Entertainment, Commercial, Special Events or Inside Team) and isn't the person's choice;
// the department stays their selection from the unchanged list, pre-filled from what we know. Precedence: a person's
// own choice and an admin's beat an import, which beats the directory; the directory never replaces any of them.
// Routing is unchanged (Inside Team goes to the manager). Fictional people only.
import { env, exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { DEPARTMENTS } from '../public/js/shared/catalog.js';
import {
  DEFAULT_RULES,
  INSIDE_TEAM,
  canonical,
  cleanRules,
  fromTitle,
  inferAll,
  mayReplace,
  rulesOf,
} from '../public/js/shared/departments.js';
import { routeApprover } from '../public/js/shared/workflow.js';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const E = env as unknown as Env;
const OWNER = 'alex.owner@overyondr.com',
  HEAD = 'hana.head@overyondr.com', // "SVP, Education"
  AE = 'arlo.exec@overyondr.com', // "Account Executive, Education"
  PSM = 'pia.success@overyondr.com', // "Partner Success Manager", reports to HEAD
  OPS = 'oren.ops@overyondr.com', // "Logistics Lead"
  COM = 'cleo.vp@overyondr.com', // "VP, Commercial"
  NEW = 'nia.new@overyondr.com', // not in the directory, no title
  SHOW = 'seth.show@overyondr.com'; // "Head of Show Operations"

vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ data: [{ id: 't' }] }));

async function call(who: string, method: string, path: string, body?: unknown) {
  const res = await worker.fetch(
    new Request('https://requests.example' + path, {
      method,
      headers: { 'x-dev-email': who, 'x-requested-with': 'mrp', 'content-type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  );
  return { status: res.status, ...((await res.json().catch(() => ({}))) as any) };
}
const user = (email: string) => E.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<any>();
const me = async (who: string) => (await call(who, 'GET', '/api/me')).profile;

describe('the rules (pure)', () => {
  it('keeps the department list exactly as it was', () => {
    expect(DEPARTMENTS).toEqual([
      'Sales',
      'Account Relations',
      'Partnerships',
      'Customer Success',
      'Operations',
      'Product',
      'Policy & Government Affairs',
      'People',
      'Finance',
      'Executive',
      'Marketing',
      'Other',
    ]);
    expect(Object.keys(DEFAULT_RULES.departments)).toEqual(DEPARTMENTS);
    expect(Object.keys(DEFAULT_RULES.verticals)).toEqual(['Education', 'Entertainment', 'Commercial', 'Special Events', INSIDE_TEAM]);
  });

  it('maps job titles to a vertical only when confident', () => {
    const v = DEFAULT_RULES.verticals;
    expect(fromTitle(v, 'Account Executive, Education')).toBe('Education');
    expect(fromTitle(v, 'School Success Manager')).toBe('Education');
    expect(fromTitle(v, 'Head of Show Operations')).toBe('Entertainment');
    expect(fromTitle(v, 'Senior Account Manager, Tours & Talent')).toBe('Entertainment');
    expect(fromTitle(v, 'Director, Private Events')).toBe('Special Events');
    expect(fromTitle(v, 'VP, Commercial')).toBe('Commercial');
    // Two verticals, or none: not confident.
    expect(fromTitle(v, 'Marketing Manager (Ent & Commercial)')).toBe('');
    expect(fromTitle(v, 'Partner Success Manager')).toBe('');
  });

  it('maps job titles to the current department names', () => {
    const d = DEFAULT_RULES.departments;
    expect(fromTitle(d, 'Account Executive, Education')).toBe('Sales');
    expect(fromTitle(d, 'Regional Manager, Partner Success')).toBe('Customer Success');
    expect(fromTitle(d, 'Regional Sales & Partner Success Manager')).toBe('Customer Success'); // the longer word wins
    expect(fromTitle(d, 'Manager, Sales Finance')).toBe('Finance');
    expect(fromTitle(d, 'Senior Product Marketing Manager')).toBe('Marketing');
    expect(fromTitle(d, 'SVP, Product & Innovation')).toBe('Product');
    expect(fromTitle(d, 'Director, External Affairs')).toBe('Policy & Government Affairs');
    expect(fromTitle(d, 'Chief Executive Officer')).toBe('Executive');
    expect(fromTitle(d, 'President')).toBe('Executive');
    expect(fromTitle(d, 'Vice President, Sales')).toBe('Sales'); // "=president" is the whole title only
    expect(fromTitle(d, 'Account Manager, Tours & Talent')).toBe('Account Relations');
    expect(fromTitle(d, 'Talent Acquisition Manager')).toBe('People');
    expect(fromTitle(d, 'Administrative Assistant')).toBe('');
    expect(canonical(d, 'partner success')).toBe('Customer Success');
    expect(canonical(d, 'Leadership')).toBe('Executive');
  });

  it('works out the rest from the reporting line, and defaults the vertical to Inside Team', () => {
    const r = inferAll(DEFAULT_RULES, [
      { email: 'a', title: 'SVP, Education' },
      { email: 'b', title: 'Partner Success Manager', manager: 'a' },
      { email: 'c', title: 'Coordinator', manager: 'b' },
      { email: 'ceo', title: 'Chief Executive Officer' },
      { email: 'd', title: 'Administrative Assistant', manager: 'ceo' },
      { email: 'e', title: 'Analyst', manager: 'f' },
      { email: 'f', title: 'Lead', manager: 'e' }, // a loop: never hangs
      { email: 'g', title: 'Coordinator', manager: 'a', vertical: 'Commercial', vertical_source: 'admin' },
      { email: 'h', title: 'Coordinator', manager: 'g' },
    ]);
    expect(r.vertical.get('a')).toEqual({ value: 'Education', via: 'title' });
    expect(r.vertical.get('b')).toEqual({ value: 'Education', via: 'manager', from: 'a' });
    expect(r.vertical.get('c')).toEqual({ value: 'Education', via: 'manager', from: 'a' });
    expect(r.department.get('c')).toEqual({ value: 'Customer Success', via: 'manager', from: 'b' });
    expect(r.vertical.get('d')).toEqual({ value: INSIDE_TEAM, via: 'default' });
    // Executive doesn't pass down.
    expect(r.department.get('d')).toBeUndefined();
    expect(r.vertical.get('e')?.value).toBe(INSIDE_TEAM);
    // An admin's choice isn't inferred, and it passes down.
    expect(r.vertical.has('g')).toBe(false);
    expect(r.vertical.get('h')).toEqual({ value: 'Commercial', via: 'manager', from: 'g' });
  });

  it('precedence: a person or admin beats an import, an import beats the directory', () => {
    expect(mayReplace('directory', null, null)).toBe(true);
    expect(mayReplace('directory', 'Sales', 'directory')).toBe(true);
    expect(mayReplace('directory', 'Sales', 'import')).toBe(false);
    expect(mayReplace('import', 'Sales', 'directory')).toBe(true);
    expect(mayReplace('import', 'Sales', 'admin')).toBe(false);
    expect(mayReplace('import', 'Sales', 'you')).toBe(false);
    expect(mayReplace('admin', 'Sales', 'import')).toBe(true);
    expect(mayReplace('you', 'Sales', 'admin')).toBe(true);
    expect(mayReplace('import', 'Sales', null)).toBe(false); // stored before sources: an admin's
  });

  it('validates edited rules: fixed names, no name used twice', () => {
    expect(() => cleanRules({ departments: { Pets: { titles: ['dog'] } } })).toThrow(/isn’t one of the departments/);
    expect(() => cleanRules({ departments: { Sales: { aliases: ['Ops'] }, Operations: { aliases: ['ops'] } } })).toThrow(/both/);
    const r = cleanRules({ departments: { Sales: { titles: ' Seller , SALES ,', aliases: [] } } });
    expect(r.departments.Sales.titles).toEqual(['seller', 'sales']);
    expect(r.departments.Finance).toEqual(DEFAULT_RULES.departments.Finance); // untouched names keep the defaults
    expect(rulesOf('not json')).toBe(DEFAULT_RULES);
  });

  it('routing is unchanged: Inside Team goes to the manager', () => {
    const process = { vertical_approvers: JSON.stringify({ Commercial: 'cv@overyondr.com' }) };
    expect(
      routeApprover({ requester: 'r@overyondr.com', manager: 'm@overyondr.com', profileVertical: INSIDE_TEAM, process }),
    ).toMatchObject({
      approver: 'm@overyondr.com',
      rule: 'manager',
    });
    expect(
      routeApprover({ requester: 'r@overyondr.com', manager: 'm@overyondr.com', profileVertical: 'Commercial', process }),
    ).toMatchObject({
      approver: 'cv@overyondr.com',
      rule: 'vertical',
    });
  });
});

describe('through the Worker', () => {
  beforeAll(async () => {
    await (env as any).DIRECTORY.put(
      'directory:v1',
      JSON.stringify({
        people: [
          { email: HEAD, name: 'Hana Head', title: 'SVP, Education' },
          { email: AE, name: 'Arlo Exec', title: 'Account Executive, Education' },
          { email: PSM, name: 'Pia Success', title: 'Partner Success Manager', manager: HEAD },
          { email: OPS, name: 'Oren Ops', title: 'Logistics Lead' },
          { email: COM, name: 'Cleo Vp', title: 'VP, Commercial' },
          { email: SHOW, name: 'Seth Show', title: 'Head of Show Operations' },
        ],
      }),
    );
    for (const e of [OWNER, HEAD, AE, PSM, OPS, COM, NEW, SHOW]) await call(e, 'GET', '/api/me');
  });

  it('pre-fills both from the directory, read-only vertical and an editable department', async () => {
    expect((await me(AE)).vertical).toEqual({ value: 'Education', source: 'directory', via: 'title' });
    expect((await me(AE)).department).toEqual({ value: 'Sales', source: 'directory', via: 'title' });
    expect((await me(PSM)).vertical).toMatchObject({ value: 'Education', via: 'manager' });
    expect((await me(PSM)).department).toMatchObject({ value: 'Customer Success', source: 'directory' });
    expect((await me(SHOW)).vertical.value).toBe('Entertainment');
    expect((await me(SHOW)).department.value).toBe('Operations');
    expect((await me(OPS)).vertical).toMatchObject({ value: INSIDE_TEAM, via: 'default' });
    const n = await me(NEW);
    expect(n.vertical.value).toBe(INSIDE_TEAM);
    expect(n.department).toEqual({ value: '', source: '' });
    expect(n.missing).toContain('department');
    // A person can't set their vertical.
    await call(AE, 'PATCH', '/api/me', { vertical: 'Commercial' });
    expect((await me(AE)).vertical.value).toBe('Education');
  });

  it('backfills only empty values, audited, and reports the counts', async () => {
    // Nobody but admins.
    expect((await call(AE, 'POST', '/api/admin/profile-rules/sync', {})).status).toBe(403);
    const dry = await call(OWNER, 'POST', '/api/admin/profile-rules/sync', { dry_run: true });
    expect(dry.changed).toBeGreaterThan(0);
    expect(await user(AE)).toMatchObject({ vertical: null, department: null });
    const r = await call(OWNER, 'POST', '/api/admin/profile-rules/sync', {});
    expect(r.changed).toBe(dry.changed);
    expect(r.totals.vertical).toMatchObject({ Education: 3, Entertainment: 1, Commercial: 1 });
    expect(r.totals.vertical[INSIDE_TEAM]).toBeGreaterThanOrEqual(2);
    expect(await user(AE)).toMatchObject({
      vertical: 'Education',
      vertical_source: 'directory',
      department: 'Sales',
      department_source: 'directory',
    });
    expect(await user(NEW)).toMatchObject({ vertical: INSIDE_TEAM, department: null });
    const log = await E.DB.prepare(`SELECT * FROM audit WHERE action = 'profiles_synced'`).all<any>();
    expect(log.results.length).toBe(1);
    const per = await E.DB.prepare(`SELECT * FROM audit WHERE action = 'person_updated' AND target = ?`).bind(AE).first<any>();
    expect(JSON.parse(per.detail)).toMatchObject({ vertical: 'Education', department: 'Sales', via: 'directory' });
    // A second run changes nothing.
    expect((await call(OWNER, 'POST', '/api/admin/profile-rules/sync', {})).changed).toBe(0);
  });

  it('manual > admin > import > directory, and the directory never replaces a choice', async () => {
    // The person chooses their department: theirs.
    await call(AE, 'PATCH', '/api/me', { department: 'Account Relations' });
    expect((await me(AE)).department).toEqual({ value: 'Account Relations', source: 'you' });
    // An import doesn't replace it (said so in the preview).
    const text = `Email\tDepartment\tVertical\n${AE}\tMarketing\tCommercial\n${OPS}\tFinance\tEntertainment`;
    const p = await call(OWNER, 'POST', '/api/admin/reporting-lines/preview', { text });
    const ae = p.rows.find((r: any) => r.person?.email === AE);
    expect(ae.changes.department).toBeUndefined();
    expect(ae.kept.join(' ')).toMatch(/Department stays Account Relations/);
    // The import replaces directory values (AE's vertical, OPS's both).
    expect(ae.changes.vertical).toEqual({ from: 'Education', to: 'Commercial' });
    await call(OWNER, 'POST', '/api/admin/reporting-lines/apply', { text, confirm: true });
    expect(await user(OPS)).toMatchObject({
      department: 'Finance',
      department_source: 'import',
      vertical: 'Entertainment',
      vertical_source: 'import',
    });
    expect((await me(AE)).vertical).toEqual({ value: 'Commercial', source: 'import' });
    // The directory doesn't replace the import.
    await call(OWNER, 'POST', '/api/admin/profile-rules/sync', {});
    expect(await user(OPS)).toMatchObject({ department: 'Finance', vertical: 'Entertainment' });
    // An admin overrides the import (audited), and a later import doesn't undo it.
    await call(OWNER, 'PUT', `/api/admin/people/${OPS}`, { department: 'Operations', vertical: INSIDE_TEAM });
    expect(await user(OPS)).toMatchObject({
      department: 'Operations',
      department_source: 'admin',
      vertical: INSIDE_TEAM,
      vertical_source: 'admin',
    });
    await call(OWNER, 'POST', '/api/admin/reporting-lines/apply', { text, confirm: true });
    expect(await user(OPS)).toMatchObject({ department: 'Operations', vertical: INSIDE_TEAM });
    // The person still changes their own department.
    await call(OPS, 'PATCH', '/api/me', { department: 'Product' });
    expect(await user(OPS)).toMatchObject({ department: 'Product', department_source: 'you' });
    // An admin clearing the vertical hands it back to the automatic rules.
    await call(OWNER, 'PUT', `/api/admin/people/${OPS}`, { vertical: '' });
    expect((await me(OPS)).vertical).toMatchObject({ value: INSIDE_TEAM, source: 'directory' });
    // Unknown names are refused.
    expect((await call(OWNER, 'PUT', `/api/admin/people/${OPS}`, { vertical: 'Pets' })).status).toBe(400);
    expect((await call(OWNER, 'PUT', `/api/admin/people/${OPS}`, { department: 'Pets' })).status).toBe(400);
  });

  it('a vertical correction waits for an admin, then sticks', async () => {
    const s = await call(HEAD, 'POST', '/api/me/vertical-suggestion', { vertical: 'Special Events', note: 'I moved' });
    expect(s.status).toBe(201);
    expect(s.profile.vertical.value).toBe('Education'); // unchanged until approved
    expect(s.profile.vertical_suggestion).toMatchObject({ suggested_vertical: 'Special Events' });
    expect((await call(HEAD, 'POST', '/api/me/vertical-suggestion', { vertical: 'Pets' })).status).toBe(400);
    expect((await call(AE, 'GET', '/api/admin/vertical-suggestions')).status).toBe(403);
    const list = await call(OWNER, 'GET', '/api/admin/vertical-suggestions');
    expect(list.pending).toHaveLength(1);
    // Admins were told.
    const inbox = await call(OWNER, 'GET', '/api/notifications');
    expect(inbox.items.some((n: any) => n.kind === 'vertical_suggested')).toBe(true);
    const d = await call(OWNER, 'POST', `/api/admin/vertical-suggestions/${list.pending[0].id}`, { decision: 'approve' });
    expect(d.pending).toHaveLength(0);
    expect((await me(HEAD)).vertical).toEqual({ value: 'Special Events', source: 'admin' });
    expect(await E.DB.prepare(`SELECT 1 FROM audit WHERE action = 'vertical.approved' AND target = ?`).bind(HEAD).first()).toBeTruthy();
    // The directory never replaces it; people who report to her follow it.
    await call(OWNER, 'POST', '/api/admin/profile-rules/sync', {});
    expect(await user(HEAD)).toMatchObject({ vertical: 'Special Events', vertical_source: 'admin' });
    expect(await user(PSM)).toMatchObject({ vertical: 'Special Events', vertical_source: 'directory' });
  });

  it('admins edit the rules (audited); leads only see them', async () => {
    const g = await call(OWNER, 'GET', '/api/admin/profile-rules');
    expect(g.can_edit).toBe(true);
    expect(g.departments).toEqual(DEPARTMENTS);
    expect((await call(AE, 'GET', '/api/admin/profile-rules')).status).toBe(403);
    expect((await call(AE, 'PUT', '/api/admin/profile-rules', { rules: g.rules })).status).toBe(403);
    expect((await call(OWNER, 'PUT', '/api/admin/profile-rules', { rules: { departments: { Pets: {} } } })).status).toBe(400);
    const rules = structuredClone(g.rules);
    rules.verticals.Commercial.titles.push('logistics');
    const s = await call(OWNER, 'PUT', '/api/admin/profile-rules', { rules, note: 'HR update' });
    expect(s.rules.verticals.Commercial.titles).toContain('logistics');
    expect(s.updated_by).toBe(OWNER);
    const a = await E.DB.prepare(`SELECT detail FROM audit WHERE action = 'profile_rules_updated'`).first<any>();
    expect(JSON.parse(a.detail)).toMatchObject({ note: 'HR update', changed: { Commercial: expect.any(Object) } });
  });
});
