// The team page (/team; owner, 31 Dec 2026): everyone at Yondr by vertical (Sales) or department (Inside Team), who
// they report to, and who approves their marketing requests. Read only, for anyone signed in.
//
// Each value comes from the same place the rest of the portal uses, so the page can't disagree with what happens:
// name, title and region from the people directory first (src/lib/profile.ts); vertical and department as decided or
// worked out (src/lib/placement.ts); the manager an admin approved, else the directory's; and the approver from
// routeApprover (public/js/shared/workflow.js), the rule a new request follows (without a brief, so a request made for
// another vertical can still go to that vertical's approver: the page says so).

import { VERTICALS } from '../../public/js/shared/catalog.js';
import { INSIDE_TEAM, PERSON_VERTICALS, decided, inferAll } from '../../public/js/shared/departments.js';
import { TEAMS } from '../../public/js/shared/flows.js';
import { routeApprover, secondApprover } from '../../public/js/shared/workflow.js';
import { teamsConfig } from '../lib/plan';
import { directoryPeople } from '../lib/profile';
import { knownPeople, profileRules } from '../lib/placement';
import { processConfig } from '../lib/requests';
import { json } from '../lib/http';
import { nameFromEmail, owners, type Me } from '../lib/users';

const RULE_TEXT: Record<string, string> = {
  person: 'Set for them by an admin',
  vertical: 'Their vertical’s approver',
  manager: 'Their manager',
  fallback: 'A portal owner (they approve for their vertical)',
  not_needed: 'No approval needed',
  none: 'No approver yet: no manager on file',
};

export type TeamPerson = {
  email: string;
  name: string;
  title: string;
  vertical: string;
  department: string;
  org_level: number | null; // the org chart's reporting level (0 = CEO and President), when imported
  region: string;
  territory: string;
  manager: string | null;
  approver: string | null;
  approval_rule: string;
  approval_text: string;
  second_approver: string | null;
  marketing: string | null; // e.g. "Brand Marketing lead" or "Growth Marketing"
  in_portal: boolean; // has used Marketing Requests
};

export async function getTeam(env: Env, _me: Me) {
  const [dir, known, rules, process, cfg, { results: users }] = await Promise.all([
    directoryPeople(env),
    knownPeople(env),
    profileRules(env),
    processConfig(env),
    teamsConfig(env),
    env.DB.prepare(
      `SELECT email, name, title, department, department_source, vertical, vertical_source, region, territory, manager_email,
              manager_approved_at, approver_email, no_approval, active, org_department, org_level, org_at FROM users`,
    ).all<any>(),
  ]);
  const byDir = new Map(dir.map((p) => [p.email, p as any]));
  const byUser = new Map(users.map((u) => [u.email, u]));
  const inferred = inferAll(rules, known);
  const ownerList = owners(env);

  const marketingOf = new Map<string, string>();
  for (const [k, lead] of Object.entries(cfg.leads)) if (lead) marketingOf.set(lead as string, `${(TEAMS as any)[k].name} lead`);
  for (const [k, members] of Object.entries(cfg.teams))
    for (const e of members as string[]) if (!marketingOf.has(e)) marketingOf.set(e, (TEAMS as any)[k].name);

  // Everyone active in the directory, and everyone active in the portal.
  const emails = new Set<string>([...dir.map((p) => p.email), ...users.filter((u) => u.active !== 0).map((u) => u.email)]);
  // Switched off in the portal takes someone off Who's who only if they aren't in the staff directory either: the company
  // org chart shows everyone who works here (owner, 2 Jan 2027: a manager switched off by mistake hid her whole team).
  for (const u of users) if (u.active === 0 && !byDir.has(u.email)) emails.delete(u.email);
  // Test sign-ins (plus addresses like name+admin@) aren't people at Yondr (owner, 2 Jan 2027: nobody unlinked but the CEO).
  for (const e of [...emails]) if (e.split('@')[0].includes('+')) emails.delete(e);

  const people: TeamPerson[] = [];
  for (const email of emails) {
    const d = byDir.get(email) || {};
    const u = byUser.get(email) || {};
    const vertical = decided(u.vertical, u.vertical_source) ? u.vertical : inferred.vertical.get(email)?.value || INSIDE_TEAM;
    // The org chart's department and title when it set them (migration 0022; owner, 1 Jan 2027), else as before.
    const department =
      u.org_department ||
      (decided(u.department, u.department_source) ? u.department : inferred.department.get(email)?.value || u.department || '');
    const manager = (u.manager_approved_at && u.manager_email ? u.manager_email : d.manager || u.manager_email || '') || null;
    const route = routeApprover({
      requester: email,
      manager,
      brief: null,
      profileVertical: vertical,
      process,
      fallback: ownerList.find((o) => o !== email) || null,
      noApproval: !!u.no_approval,
      personApprover: u.approver_email || null,
    });
    people.push({
      email,
      name: d.name || u.name || nameFromEmail(email),
      title: (u.org_at && u.title) || d.title || u.title || '',
      vertical: PERSON_VERTICALS.includes(vertical) ? vertical : INSIDE_TEAM,
      department,
      org_level: Number.isInteger(u.org_level) ? u.org_level : null,
      region: d.region || u.region || '',
      territory: u.territory || '',
      manager: manager && manager !== email ? manager : null,
      // A portal owner stepping in is shown as that rule, not by name (who the owners are is configuration).
      approver: route.rule === 'fallback' ? null : route.approver,
      approval_rule: route.rule,
      approval_text: RULE_TEXT[route.rule] || '',
      second_approver: secondApprover({ requester: email, approver: route.approver, profileVertical: vertical, process }),
      marketing: marketingOf.get(email) || null,
      in_portal: byUser.has(email),
    });
  }
  people.sort((a, b) => a.name.localeCompare(b.name));
  return json({
    people,
    verticals: VERTICALS,
    inside_team: INSIDE_TEAM,
    vertical_approvers: process.vertical_approvers || {},
    second_approvers: process.second_approvers || {},
  });
}
