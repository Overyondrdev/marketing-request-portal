// The marketing task framework in the Worker (owner, 28 Dec 2026): who owns an approved request, who does each of its
// steps and when, from the team's real workload. The rules are in public/js/shared/flows.js (the steps) and
// public/js/shared/schedule.js (the scheduling); this file reads and writes D1.
//
//   previewPlan  for the brief: the usual time for this brief and the earliest date the team can deliver now (no writes)
//   makePlan     on approval: the owner (when none is set), the steps with their people and dates (request_steps), and
//                whether the requested date can be met; the plan is made once per request
//   stepsForTasks  the planned steps as Yondr Tasks gets them (src/lib/tasks.ts payloadFor)
import { FLOWS, LEAD_ESCALATION_DAYS, TEAMS, standardDays, stepsFor } from '../../public/js/shared/flows.js';
import { loadFrom, plan, teamsFrom, workingDaysBetween } from '../../public/js/shared/schedule.js';
import { now, today } from './http';
import { processConfig } from './requests';

/** Requests whose planned steps count as booked work. */
const BOOKED = "('approved','in_progress','in_review','on_hold','needs_info')";

/** Planned hours of open requests, per person per day (other than `exceptId`). */
async function currentLoad(env: Env, exceptId: number | null = null) {
  const { results } = await env.DB.prepare(
    `SELECT s.assignee_email, s.start_date, s.due_date, s.hours FROM request_steps s JOIN requests r ON r.id = s.request_id
     WHERE r.status IN ${BOOKED} AND s.assignee_email IS NOT NULL AND s.after_delivery = 0 AND s.due_date >= ? AND s.request_id != ?`,
  )
    .bind(today(), exceptId ?? -1)
    .all<{ assignee_email: string; start_date: string; due_date: string; hours: number }>();
  return loadFrom(results);
}

/**
 * The teams, leads and daily hours (People & routing → Process → Marketing teams). A team is its lead, the people who
 * report to the lead (the company's reporting lines: users.manager_email, from the directory, an admin or an import)
 * and anyone added to the team by hand (owner, 28 Dec 2026: "you should have the hierarchy of the company already").
 */
export async function teamsConfig(env: Env) {
  const cfg = teamsFrom(await processConfig(env));
  const leads = Object.entries(cfg.leads).filter(([, e]) => !!e) as [string, string][];
  if (leads.length) {
    const { results } = await env.DB.prepare(
      `SELECT email, manager_email FROM users WHERE active != 0 AND manager_email IN (${leads.map(() => '?').join(',')})`,
    )
      .bind(...leads.map(([, e]) => e))
      .all<{ email: string; manager_email: string }>();
    for (const [team, lead] of leads) {
      const reports = results.filter((u) => u.manager_email === lead).map((u) => u.email);
      // Leads oversee and step in when they choose (owner, 28 Dec 2026): steps go to their reports and anyone added; the
      // lead only when the team has nobody else. The lead is on every project of the team in Yondr Tasks to take a step.
      const doers = [...new Set([...reports, ...((cfg.teams as any)[team] || [])])].filter((e) => e !== lead);
      (cfg.teams as any)[team] = doers.length ? doers : [lead];
    }
  }
  return cfg;
}

/** For the brief: the usual working days for this brief, and the earliest delivery date given the workload now. */
export async function previewPlan(env: Env, typeId: string, answers: Record<string, unknown> | null) {
  const flow = (FLOWS as any)[typeId] || (FLOWS as any).other;
  const steps = stepsFor(typeId, answers || undefined);
  const { teams, dailyHours } = await teamsConfig(env);
  const staffed = Object.values(teams).some((t: any) => t.length);
  const p = plan({ steps, start: today(), teams, load: await currentLoad(env), ownerTeam: flow.owner, dailyHours });
  return {
    usual_days: standardDays(steps),
    // Without anyone named in the teams the plan can't know anyone's workload: the usual time is all we can say.
    earliest: staffed ? p.end : null,
    owner_team: flow.owner,
    owner_team_name: TEAMS[flow.owner as keyof typeof TEAMS]?.name || 'Marketing',
    steps: steps.filter((s: any) => !s.after).map((s: any) => ({ team: s.team, title: s.title, days: s.days })),
  };
}

export type Plan = { owner: string | null; end: string | null; tight: boolean; leads: Record<string, string | null> };

/**
 * On approval: plan the request once. `owner` is the default owner or assignee if there is one; otherwise the owning
 * team's member with the most free time becomes the owner. Returns null when the request was planned already.
 */
export async function makePlan(env: Env, r: any, owner: string | null): Promise<Plan | null> {
  const done = await env.DB.prepare('SELECT planned_at FROM requests WHERE id = ?').bind(r.id).first<{ planned_at: string | null }>();
  if (done?.planned_at) return null;
  const flow = (FLOWS as any)[r.type_id] || (FLOWS as any).other;
  let answers: Record<string, unknown> = {};
  try {
    answers = typeof r.brief === 'string' ? JSON.parse(r.brief || '{}') : r.brief || {};
  } catch {
    answers = {};
  }
  const steps = stepsFor(r.type_id, answers);
  const { teams, leads, dailyHours } = await teamsConfig(env);
  const p = plan({ steps, start: today(), teams, load: await currentLoad(env, r.id), owner, ownerTeam: flow.owner, dailyHours });
  const ts = now();
  // Claim the plan first (one plan per request, even if approval hooks run twice).
  const claim = await env.DB.prepare('UPDATE requests SET planned_at = ?, planned_end = ? WHERE id = ? AND planned_at IS NULL')
    .bind(ts, p.end, r.id)
    .run();
  if (!claim.meta || claim.meta.changes !== 1) return null;
  if (p.steps.length)
    await env.DB.batch(
      p.steps.map((s: any, i: number) =>
        env.DB.prepare(
          `INSERT OR IGNORE INTO request_steps (request_id, position, step_id, team, title, assignee_email, start_date, due_date, hours, after_delivery, planned_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(r.id, i, s.id, s.team, s.title, s.assignee || null, s.start || null, s.due || null, s.hours || 0, s.after ? 1 : 0, ts),
      ),
    );
  const tight = !!(p.end && r.due_date && p.end > r.due_date);
  return { owner: p.owner, end: p.end, tight, leads };
}

/** The planned steps as Yondr Tasks gets them: in order, with people, dates and the lead to tell when one runs late. */
export async function stepsForTasks(env: Env, requestId: number) {
  const { results } = await env.DB.prepare('SELECT * FROM request_steps WHERE request_id = ? ORDER BY position').bind(requestId).all<any>();
  if (!results.length) return [];
  const { leads } = await teamsConfig(env);
  const flowSteps = new Map<string, any>();
  const r = await env.DB.prepare('SELECT type_id FROM requests WHERE id = ?').bind(requestId).first<{ type_id: string }>();
  for (const s of ((FLOWS as any)[r?.type_id || 'other'] || (FLOWS as any).other).steps) flowSteps.set(s.id, s);
  return results.map((s) => ({
    key: s.step_id,
    team: s.team,
    title: s.title,
    detail: flowSteps.get(s.step_id)?.detail || '',
    assignee: s.assignee_email,
    start_date: s.start_date,
    due_date: s.due_date,
    after: !!s.after_delivery,
    escalate_to: ['P', 'G', 'B'].includes(s.team) ? (leads as any)[s.team] || null : null,
  }));
}

/** The plan as the request page shows it. */
export async function planFor(env: Env, requestId: number) {
  const { results } = await env.DB.prepare(
    'SELECT position, step_id, team, title, assignee_email, start_date, due_date, after_delivery FROM request_steps WHERE request_id = ? ORDER BY position',
  )
    .bind(requestId)
    .all<any>();
  return results;
}

/** How late a plan is against the requested date, in working days (0 when it fits). */
export function daysOver(end: string | null, due: string | null) {
  if (!end || !due || end <= due) return 0;
  return Math.max(0, workingDaysBetween(due, end) - 1);
}
export { LEAD_ESCALATION_DAYS };
