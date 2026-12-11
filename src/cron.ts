// Scheduled reminders (wrangler.jsonc triggers): nudges so nothing waits silently. Each reminder is sent at most
// once a day per request (the reminders table), and only on weekdays.
//   - Approvals waiting 2+ business days → the approver (and, after 4, marketing leads)
//   - Blocking questions unanswered 2+ business days → the person asked
//   - Work ready for review 3+ business days → the requester
//   - Due in 2 business days and still in production → the assignee
//   - Past the assignee's own estimate and not delivered → the assignee, to update the estimate
//   - Overdue → the assignee (or leads if unassigned), daily
//   - Quiet: no update for the process setting stale_days (default 5) working days → whoever has it (the approver, the
//     assignee, or the leads if nobody is assigned), at most once a week per request

import { addBusinessDays, businessDaysBetween } from '../public/js/shared/catalog.js';
import { today } from './lib/http';
import { notify } from './lib/notify';
import { leads } from './lib/users';
import { quietly } from './lib/resilience';
import { processConfig, withStatus } from './lib/requests';
import { TRACKING_COLUMNS } from './api/requests';
import { quietDays } from '../public/js/shared/workflow.js';
import { sweepTasks } from './lib/tasks';

export async function reminders(env: Env, ctx: ExecutionContext) {
  // Yondr Tasks: retry projects that couldn't be created yet, and mark requests whose project is complete.
  await quietly('tasks sweep', () => sweepTasks(env));
  const day = today();
  const { results } = await env.DB.prepare(
    `SELECT id, ref, title, status, final_review, requester_email, approver_email, assignee_email, awaiting_email, due_date, estimated_date, submitted_at, updated_at,
       (SELECT MAX(created_at) FROM events e WHERE e.request_id = requests.id AND e.to_status = requests.status) AS status_since,
       ${TRACKING_COLUMNS}
     FROM requests WHERE status IN ('pending_approval','needs_info','approved','in_progress','in_review')`,
  )
    .all<any>()
    // Final review rows (stored as pending_approval) read as final_review, so no approval reminder goes to the manager.
    .then((x) => ({ results: x.results.map(withStatus) }));
  const leadList = await leads(env);
  const staleDays = (await processConfig(env)).stale_days;
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  let sent = 0;

  for (const r of results) {
    // One request's failure (a D1 hiccup) doesn't stop the others; tomorrow's run catches up.
    try {
      const since = (r.status_since || r.updated_at || r.submitted_at || '').slice(0, 10);
      const waited = since ? businessDaysBetween(since, day) : 0;
      const rq = { id: r.id, ref: r.ref, title: r.title };
      const once = async (kind: string) =>
        (await env.DB.prepare('INSERT OR IGNORE INTO reminders (request_id, kind, day) VALUES (?, ?, ?)').bind(r.id, kind, day).run()).meta
          .changes > 0;

      if (r.status === 'pending_approval' && waited >= 2 && (await once('approval'))) {
        await notify(env, ctx, [r.approver_email, ...(waited >= 4 ? leadList : [])], {
          kind: 'reminder',
          actor: 'system',
          request: rq,
          actionNeeded: true,
          subject: `Reminder: approval needed for ${r.title} (${r.ref})`,
          text: `This request has been waiting ${waited} business days for approval.`,
          cta: 'Review and approve',
        });
        sent++;
      }
      if (r.status === 'needs_info' && waited >= 2 && (await once('question'))) {
        await notify(env, ctx, [r.awaiting_email || r.requester_email], {
          kind: 'reminder',
          actor: 'system',
          request: rq,
          actionNeeded: true,
          subject: `Reminder: marketing is waiting on your answer (${r.ref})`,
          text: `Work on this request is paused until you answer a question (${waited} business days so far).`,
          cta: 'Answer the question',
        });
        sent++;
      }
      if (r.status === 'in_review' && waited >= 3 && (await once('review'))) {
        await notify(env, ctx, [r.requester_email], {
          kind: 'reminder',
          actor: 'system',
          request: rq,
          actionNeeded: true,
          subject: `Reminder: your marketing request is ready for review (${r.ref})`,
          text: `The work has been ready for your review for ${waited} business days. Accept it, or ask for changes.`,
          cta: 'Review the work',
        });
        sent++;
      }
      if (['approved', 'in_progress'].includes(r.status) && r.due_date) {
        if (r.due_date < day && (await once('overdue'))) {
          await notify(env, ctx, r.assignee_email ? [r.assignee_email] : leadList, {
            kind: 'overdue',
            actor: 'system',
            request: rq,
            actionNeeded: true,
            slack: true,
            text: `This request was due ${r.due_date} and isn’t delivered yet. Update the due date or let the requester know.`,
          });
          sent++;
        } else if (r.due_date >= day && r.due_date <= addBusinessDays(day, 2) && (await once('due_soon'))) {
          await notify(env, ctx, r.assignee_email ? [r.assignee_email] : leadList, {
            kind: 'due_soon',
            actor: 'system',
            request: rq,
            actionNeeded: true,
            text: `This request is due ${r.due_date}.`,
          });
          sent++;
        }
      }
      if (
        ['approved', 'in_progress'].includes(r.status) &&
        r.assignee_email &&
        r.estimated_date &&
        r.estimated_date < day &&
        (await once('past_estimate'))
      ) {
        await notify(env, ctx, [r.assignee_email], {
          kind: 'reminder',
          actor: 'system',
          request: rq,
          actionNeeded: true,
          text: `You estimated this would be ready by ${r.estimated_date}. Send it for review, or update the estimate so the requester knows.`,
          cta: 'Update the estimate',
        });
        sent++;
      }
      const quiet = quietDays(r, staleDays, day, businessDaysBetween);
      if (quiet) {
        const recent = await env.DB.prepare("SELECT 1 FROM reminders WHERE request_id = ? AND kind = 'quiet' AND day > ?")
          .bind(r.id, weekAgo)
          .first();
        if (!recent && (await once('quiet'))) {
          const to = r.status === 'pending_approval' ? [r.approver_email] : r.assignee_email ? [r.assignee_email] : leadList;
          await notify(env, ctx, to, {
            kind: 'quiet',
            actor: 'system',
            request: rq,
            actionNeeded: true,
            subject: `No update for ${quiet} working days: ${r.title} (${r.ref})`,
            text: `There’s been no update on this request for ${quiet} working days. A short note keeps the requester in the loop.`,
            cta: 'Post an update',
          });
          sent++;
        }
      }
    } catch (e) {
      console.error('reminder failed', r.ref, String((e as Error)?.message || e));
    }
  }
  // Keep the reminders table small.
  await quietly('reminders cleanup', () =>
    env.DB.prepare('DELETE FROM reminders WHERE day < ?')
      .bind(new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10))
      .run(),
  );
  console.log(`reminders: ${sent} sent for ${results.length} open requests`);
}
