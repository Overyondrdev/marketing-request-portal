// Import reporting lines (src/api/reporting-lines.ts): admins paste an org chart, see a preview, and only a confirmed
// apply writes. Names match the directory exactly or not at all. Fictional people only.
import { exports, env } from 'cloudflare:workers';
import { describe, expect, it, beforeAll } from 'vitest';
import { regionsFor, onlyUsStates } from '../public/js/shared/catalog.js';
import { parseRows } from '../src/api/reporting-lines';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const OWNER = 'alex.owner@overyondr.com',
  ADMIN = 'ada.admin@overyondr.com',
  LEAD = 'lou.lead@overyondr.com',
  BOSS = 'bea.boss@overyondr.com',
  RM = 'rae.regional@overyondr.com',
  AE1 = 'avery.east@overyondr.com',
  AE2 = 'blake.west@overyondr.com',
  PSM = 'pat.success@overyondr.com',
  TWIN1 = 'quinn.one@overyondr.com',
  TWIN2 = 'quinn.two@overyondr.com',
  OUTSIDER = 'olly.outside@overyondr.com',
  OLDMGR = 'otto.oldmanager@overyondr.com';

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
const user = (email: string) => env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<any>();

const CHART = [
  'Name\tManager\tVertical\tRegion\tTitle\tTerritory',
  'Bea Boss\t\tEducation\tCentral Test Region\tSales Manager\t',
  'Avery East\tBea Boss\tEducation\tCentral Test Region\tAccount Executive\tMI/IL',
  'blake.west@overyondr.com\tbea.boss@overyondr.com\teducation\tCentral Test Region\tAE\tNorth TX/OK',
  'Rae Regional\tBea Boss\tEducation\tCentral Test Region\tRegional Manager\t',
  'Pat Success\tRae Regional\tEducation\tCentral Test Region\tPSM\t',
  'Quinn Twin\tRae Regional\tEducation\t\t\t',
  'Nobody Atall\tBea Boss\tEducation\t\t\t',
  'Avery East\tRae Regional\t\t\t\t',
].join('\n');

beforeAll(async () => {
  await (env as any).DIRECTORY.put(
    'directory:v1',
    JSON.stringify({
      people: [
        { email: BOSS, name: 'Bea Boss', title: 'Sales Manager' },
        { email: RM, name: 'Rae Regional', title: 'Regional Manager' },
        { email: AE1, name: 'Avery East', title: 'Account Executive' },
        { email: AE2, name: 'Blake West', title: 'Account Executive', manager: OLDMGR },
        { email: PSM, name: 'Pat Success', title: 'Partner Success Manager' },
        { email: TWIN1, name: 'Quinn Twin', title: 'Analyst' },
        { email: TWIN2, name: 'Quinn Twin', title: 'Engineer' },
        { email: OLDMGR, name: 'Otto Oldmanager', title: 'Director' },
      ],
    }),
  );
  for (const e of [OWNER, ADMIN, LEAD, AE2, OUTSIDER, OLDMGR]) await call(e, 'GET', '/api/me');
  await call(OWNER, 'PUT', `/api/admin/people/${ADMIN}`, { role: 'admin' });
  await call(OWNER, 'PUT', `/api/admin/people/${LEAD}`, { role: 'lead' });
  await call(OWNER, 'PUT', `/api/admin/people/${OLDMGR}`, { is_approver: true });
});

describe('parsing', () => {
  it('reads a header row in any order, tabs or CSV with quotes', () => {
    const rows = parseRows('Manager,Email,Title\n"Boss, Bea",x@overyondr.com,"AE, East"\n');
    expect(rows).toEqual([
      {
        line: 2,
        person: 'x@overyondr.com',
        manager: 'Boss, Bea',
        vertical: '',
        region: '',
        title: 'AE, East',
        territory: '',
        department: '',
        org_department: '',
        level: '',
      },
    ]);
    expect(parseRows('A B\tC D')[0]).toMatchObject({ person: 'A B', manager: 'C D' });
  });
});

describe('import reporting lines', () => {
  it('is for admins only', async () => {
    expect((await call(LEAD, 'POST', '/api/admin/reporting-lines/preview', { text: CHART })).status).toBe(403);
    expect((await call(AE2, 'POST', '/api/admin/reporting-lines/apply', { text: CHART, confirm: true })).status).toBe(403);
  });

  it('previews matches, unresolved names and changes without writing anything', async () => {
    const p = await call(ADMIN, 'POST', '/api/admin/reporting-lines/preview', { text: CHART });
    expect(p.status).toBe(200);
    const by = (line: number) => p.rows.find((r: any) => r.line === line);
    expect(by(3)).toMatchObject({ status: 'ready', person: { email: AE1 }, manager: { email: BOSS }, is_new: true });
    expect(by(3).changes.territory).toEqual({ from: null, to: 'MI/IL' });
    expect(by(4).changes.manager_email).toEqual({ from: null, to: BOSS });
    expect(by(4).changes.vertical.to).toBe('Education'); // matched without case
    // Two people share a name: unresolved, with both offered, never picked.
    expect(by(7).status).toBe('unresolved');
    expect(
      by(7)
        .candidates.map((c: any) => c.email)
        .sort(),
    ).toEqual([TWIN1, TWIN2]);
    // Not in the directory at all.
    expect(by(8)).toMatchObject({ status: 'unresolved', person: null });
    // The same person twice: the second row is refused.
    expect(by(9).status).toBe('unresolved');
    expect(p.summary).toMatchObject({ rows: 8, ready: 5, unresolved: 3 });
    // Bea and Rae manage people here and can't approve yet.
    expect(p.approvers.map((a: any) => a.email).sort()).toEqual([BOSS, RM]);
    expect(await user(AE1)).toBeNull();
  });

  it('needs an explicit confirm', async () => {
    expect((await call(ADMIN, 'POST', '/api/admin/reporting-lines/apply', { text: CHART })).status).toBe(400);
  });

  it('applies the ready rows: decided managers, approvers, profile fields, the audit log and the drafts', async () => {
    // Blake has a draft waiting on the directory's manager; it moves to the new one.
    const draft = await call(AE2, 'POST', '/api/requests', { type_id: 'copywriting', title: 'Test draft' });
    expect(draft.status).toBe(201);
    const id = draft.request.id;
    expect((await env.DB.prepare('SELECT approver_email FROM requests WHERE id = ?').bind(id).first<any>())?.approver_email).toBe(OLDMGR);

    const r = await call(ADMIN, 'POST', '/api/admin/reporting-lines/apply', { text: CHART, source: 'Org chart: test team', confirm: true });
    expect(r.status).toBe(200);
    expect(r).toMatchObject({ applied: 5, approvers: 2 });
    expect(await user(AE1)).toMatchObject({
      manager_email: BOSS,
      vertical: 'Education',
      region: 'Central Test Region',
      territory: 'MI/IL',
      name: 'Avery East',
    });
    expect((await user(AE1)).manager_approved_at).toBeTruthy();
    expect(await user(PSM)).toMatchObject({ manager_email: RM, title: 'PSM' });
    expect(await user(BOSS)).toMatchObject({ is_approver: 1, manager_email: null });
    expect(await user(RM)).toMatchObject({ is_approver: 1, manager_email: BOSS });
    expect(await user(TWIN1)).toBeNull();
    expect(await user(OUTSIDER)).toMatchObject({ manager_email: null, vertical: null });
    expect((await env.DB.prepare('SELECT approver_email FROM requests WHERE id = ?').bind(id).first<any>())?.approver_email).toBe(BOSS);

    // The decided manager wins over the directory's, and the person's profile shows it.
    const me = await call(AE2, 'GET', '/api/me');
    expect(me.profile.manager_email).toEqual({ value: BOSS, source: 'approved' });
    expect(me.profile.territory).toBe('North TX/OK');

    const log = await env.DB.prepare(`SELECT * FROM audit WHERE detail LIKE '%Org chart: test team%' ORDER BY id`).all<any>();
    expect(log.results.filter((a) => a.action === 'person_updated')).toHaveLength(7); // 5 people + 2 new approvers
    expect(log.results.some((a) => a.action === 'reporting_lines_imported' && a.actor_email === ADMIN)).toBe(true);

    // Importing the same chart again changes nothing.
    const again = await call(ADMIN, 'POST', '/api/admin/reporting-lines/preview', { text: CHART });
    expect(again.summary).toMatchObject({ ready: 0, unchanged: 5, unresolved: 3 });
    expect(again.approvers).toEqual([]);
  });

  it('takes the org chart’s department and level, dates them, and Who’s who shows them with the chart’s title', async () => {
    const chart = [
      'Name\tManager\tTitle\tOrg department\tLevel',
      'Pat Success\tRae Regional\tSenior Partner Success Manager\tPartner Success\t4',
      'Avery East\tBea Boss\t\t\tLevel x',
    ].join('\n');
    const pre = await call(ADMIN, 'POST', '/api/admin/reporting-lines/preview', { text: chart });
    expect(pre.status).toBe(200);
    expect(pre.rows[0].changes).toMatchObject({
      org_department: { to: 'Partner Success' },
      org_level: { to: 4 },
      title: { to: 'Senior Partner Success Manager' },
    });
    expect(pre.rows[1].status).toBe('unresolved'); // "Level x" isn't a level
    const r = await call(ADMIN, 'POST', '/api/admin/reporting-lines/apply', { text: chart, confirm: true });
    expect(r.applied).toBe(1);
    expect(await user(PSM)).toMatchObject({ org_department: 'Partner Success', org_level: 4, title: 'Senior Partner Success Manager' });
    expect((await user(PSM)).org_at).toBeTruthy();
    const team = await call(ADMIN, 'GET', '/api/team');
    const pat = team.people.find((x: any) => x.email === PSM);
    // The chart wins over the directory's title ("Partner Success Manager") and the inferred department.
    expect(pat).toMatchObject({ title: 'Senior Partner Success Manager', department: 'Partner Success', org_level: 4 });
  });

  it('refuses a manager who no longer uses the portal', async () => {
    await call(OWNER, 'PUT', `/api/admin/people/${OUTSIDER}`, { active: false });
    const p = await call(ADMIN, 'POST', '/api/admin/reporting-lines/preview', { text: `${PSM},${OUTSIDER}` });
    expect(p.rows[0].status).toBe('unresolved');
  });

  it('lets People set vertical, region and territory too', async () => {
    expect((await call(ADMIN, 'PUT', `/api/admin/people/${PSM}`, { vertical: 'Pets' })).status).toBe(400);
    await call(ADMIN, 'PUT', `/api/admin/people/${PSM}`, { vertical: 'education', region: 'Western Test', territory: 'CA/HI' });
    expect(await user(PSM)).toMatchObject({ vertical: 'Education', region: 'Western Test', territory: 'CA/HI' });
  });
});

describe('region defaults from territories', () => {
  it('reads US states conservatively', () => {
    for (const t of ['MI/IL', 'KY/OH/IN', 'TX/AR', 'North TX/OK', 'So CA', 'Colorado/Utah', 'CA/HI', 'GA', 'North Carolina'])
      expect(onlyUsStates(t)).toBe(true);
    for (const t of ['', 'Georgia', 'in', 'or', 'UK', 'UK & Ireland', 'Western Europe', 'CA/London']) expect(onlyUsStates(t)).toBe(false);
    expect(regionsFor('South/Central US')).toEqual(['United States']);
    expect(regionsFor('Western US')).toEqual(['United States']);
    expect(regionsFor('', 'TX/AR')).toEqual(['United States']);
    expect(regionsFor('Some Region', 'So CA')).toEqual(['United States']);
    expect(regionsFor('Western Europe', 'CA')).toEqual(['Europe']); // the region says it; the territory doesn't override
    expect(regionsFor('Narnia')).toEqual([]);
  });
});
