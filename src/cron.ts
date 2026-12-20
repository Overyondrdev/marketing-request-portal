// Scheduled reminders (wrangler.jsonc triggers): nudges so nothing waits silently. Weekdays only.
//   - Asks still waiting (an approval, a blocking question, work ready for review): a reminder email after 2 business days
//     and after 5, never more; after that one bell note to whoever asked (for an approval, the requester and the marketing
//     leads). The platform's email rule, handbook 06 "Emails to people" (askReminder).
// The rest are bell only (README "Emails"), at most once a day per request (the reminders table):
//   - Due in 2 business days and still in production → the assignee
//   - Past the assignee's own estimate and not delivered → the assignee, to update the estimate
//   - Overdue → the assignee (or leads if unassigned), daily
//   - Quiet: no update for the process setting stale_days (default 5) working days → whoever has it (the approver, the
//     assignee, or the leads if nobody is assigned), at most once a week per request

import { addBusinessDays, businessDaysBetween } from '../public/js/shared/catalog.js';
import { notify } from './lib/notify';
import { leads } from './lib/users';
import { quietly } from './lib/resilience';
import { processConfig, withStatus } from './lib/requests';
import { TRACKING_COLUMNS } from './api/requests';
import { quietDays } from '../public/js/shared/workflow.js';
import { sweepTasks } from './lib/tasks';
import { OVERDUE_DAY, REMINDER_DAYS, inWorkHours } from '../public/js/shared/alerts.js';

interface Ask {
  base: string; // approval | question | review
  to: (string | null)[];
  asker: (string | null)[];
  subject: string;
  text: string;
  cta: string;
  overdue: string;
}

/**
 * One ask's reminders (handbook 06 "Emails to people"): reminder 1 after REMINDER_DAYS[0] working days, reminder 2 after
 * REMINDER_DAYS[1], then (OVERDUE_DAY) one bell note to whoever asked; nothing after that. Counted per wait (the reminders
 * table, rows since the request entered this status), so a new wait starts again. Emails only in working hours.
 */
async function askReminder(env: Env, ctx: ExecutionContext, r: any, rq: any, since: string, waited: number, at: Date, a: Ask) {
  const { results } = await env.DB.prepare(`SELECT kind FROM reminders WHERE request_id = ? AND kind LIKE ? AND day >= ?`)
    .bind(r.id, `ask-${a.base}-%`, since)
    .all<{ kind: string }>();
  const done = new Set(results.map((x) => x.kind));
  const step = !done.has(`ask-${a.base}-1`) ? 1 : !done.has(`ask-${a.base}-2`) ? 2 : !done.has(`ask-${a.base}-overdue`) ? 3 : 0;
  const due = step === 1 ? REMINDER_DAYS[0] : step === 2 ? REMINDER_DAYS[1] : OVERDUE_DAY;
  if (!step || waited < due) return 0;
  if (step < 3 && !inWorkHours(at)) return 0;
  const mark = `ask-${a.base}-${step === 3 ? 'overdue' : step}`;
  const day = at.toISOString().slice(0, 10);
  const claimed = await env.DB.prepare('INSERT OR IGNORE INTO reminders (request_id, kind, day) VALUES (?, ?, ?)')
    .bind(r.id, mark, day)
    .run();
  if (!claimed.meta.changes) return 0;
  if (step < 3)
    await notify(env, ctx, a.to, {
      kind: 'ask_reminder',
      actor: 'system',
      request: rq,
      actionNeeded: true,
      subject: step === 2 ? `Second reminder: ${a.subject.replace(/^Reminder: /, '')}` : a.subject,
      text: `${a.text}${step === 2 ? ' This is the last reminder.' : ''}`,
      cta: a.cta,
    });
  else
    await notify(env, ctx, a.asker, {
      kind: 'ask_overdue',
      actor: 'system',
      request: rq,
      text: a.overdue,
    });
  return 1;
}

export async function reminders(env: Env, ctx: ExecutionContext, at = new Date()) {
  // Yondr Tasks: retry projects that couldn't be created yet, and mark requests whose project is complete.
  await quietly('tasks sweep', () => sweepTasks(env));
  const day = at.toISOString().slice(0, 10);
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
  const weekAgo = new Date(at.getTime() - 7 * 864e5).toISOString().slice(0, 10);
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

      // Asks still waiting (the platform's email rule): a reminder email after 2 working days and after 5, never more;
      // the next working day the person who asked gets one bell note and the request shows how long it has waited.
      if (r.status === 'pending_approval')
        sent += await askReminder(env, ctx, r, rq, since, waited, at, {
          base: 'approval',
          to: [r.approver_email],
          asker: [r.requester_email, ...leadList],
          subject: `Reminder: approval needed for ${r.title} (${r.ref})`,
          text: `This request has been waiting ${waited} business days for your approval.`,
          cta: 'Review and approve',
          overdue: `Still waiting for approval after ${waited} business days and two reminders.`,
        });
      if (r.status === 'needs_info') {
        const q = await env.DB.prepare(
          "SELECT author_email FROM comments WHERE request_id = ? AND kind = 'question' AND blocking = 1 AND resolved_at IS NULL ORDER BY id DESC LIMIT 1",
        )
          .bind(r.id)
          .first<{ author_email: string }>();
        sent += await askReminder(env, ctx, r, rq, since, waited, at, {
          base: 'question',
          to: [r.awaiting_email || r.requester_email],
          asker: [q?.author_email || r.assignee_email || null],
          subject: `Reminder: marketing is waiting on your answer (${r.ref})`,
          text: `Work on this request is paused until you answer a question (${waited} business days so far).`,
          cta: 'Answer the question',
          overdue: `Your question is still unanswered after ${waited} business days and two reminders.`,
        });
      }
      if (r.status === 'in_review')
        sent += await askReminder(env, ctx, r, rq, since, waited, at, {
          base: 'review',
          to: [r.requester_email],
          asker: [r.assignee_email],
          subject: `Reminder: your marketing request is ready for review (${r.ref})`,
          text: `The work has been ready for your review for ${waited} business days. Accept it, or ask for changes.`,
          cta: 'Review the work',
          overdue: `The requester hasn’t reviewed the work after ${waited} business days and two reminders.`,
        });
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
  // Keep the reminders table small. An ask's reminders are kept for a year, so a long wait never starts its count again.
  await quietly('reminders cleanup', () =>
    env.DB.prepare("DELETE FROM reminders WHERE (day < ? AND kind NOT LIKE 'ask-%') OR day < ?")
      .bind(new Date(at.getTime() - 30 * 864e5).toISOString().slice(0, 10), new Date(at.getTime() - 400 * 864e5).toISOString().slice(0, 10))
      .run(),
  );
  console.log(`reminders: ${sent} sent for ${results.length} open requests`);
}
